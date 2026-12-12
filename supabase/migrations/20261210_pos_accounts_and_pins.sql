-- Migration: Add PIN hashes, usernames, emails, and secure PIN lookup/sync RPCs for KASHI POS
ALTER TABLE public.pos_profiles
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS pin_hash text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_pos_profiles_pin_hash
  ON public.pos_profiles (pin_hash)
  WHERE pin_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pos_profiles_username
  ON public.pos_profiles (username)
  WHERE username IS NOT NULL;

ALTER TABLE public.pos_profiles ENABLE ROW LEVEL SECURITY;

-- Allow authenticated staff to read profiles
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pos_profiles' AND policyname = 'Authenticated users can read pos_profiles'
  ) THEN
    CREATE POLICY "Authenticated users can read pos_profiles"
      ON public.pos_profiles FOR SELECT
      TO authenticated
      USING (true);
  END IF;
END $$;

-- Allow authenticated user to insert their own profile (admin only on first-run bootstrap, otherwise cashier)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pos_profiles' AND policyname = 'Users can bootstrap own pos_profile'
  ) THEN
    CREATE POLICY "Users can bootstrap own pos_profile"
      ON public.pos_profiles FOR INSERT
      TO authenticated
      WITH CHECK (
        id = auth.uid()
        AND (
          role = 'cashier'
          OR NOT EXISTS (
            SELECT 1 FROM public.pos_profiles existing
            WHERE existing.role = 'admin' AND existing.is_active = true
          )
        )
      );
  END IF;
END $$;

-- Allow users to update their own metadata (full_name, username, pin_hash) without changing role/is_active,
-- and allow active admins to manage all profiles.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pos_profiles' AND policyname = 'Admins can manage all pos_profiles'
  ) THEN
    CREATE POLICY "Admins can manage all pos_profiles"
      ON public.pos_profiles FOR ALL
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.pos_profiles p
          WHERE p.id = auth.uid() AND p.role = 'admin' AND p.is_active = true
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.pos_profiles p
          WHERE p.id = auth.uid() AND p.role = 'admin' AND p.is_active = true
        )
      );
  END IF;
END $$;

-- RPC to verify PIN hash on Supabase without exposing pin_hash values to clients
CREATE OR REPLACE FUNCTION public.lookup_profile_by_pin_hash(p_pin_hash text)
RETURNS TABLE (
  id uuid,
  full_name text,
  username text,
  email text,
  role text,
  is_active boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.full_name, p.username, p.email, p.role, p.is_active
  FROM public.pos_profiles p
  WHERE p.pin_hash = p_pin_hash
    AND p.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.lookup_profile_by_pin_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lookup_profile_by_pin_hash(text) TO anon, authenticated;

-- RPC for an authenticated user (or active admin for staff) to update pin_hash securely
CREATE OR REPLACE FUNCTION public.upsert_own_pos_profile(
  p_full_name text,
  p_username text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_pin_hash text DEFAULT NULL,
  p_preferred_role text DEFAULT 'cashier'
)
RETURNS public.pos_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_has_admin boolean;
  v_final_role text;
  v_row public.pos_profiles;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.pos_profiles WHERE role = 'admin' AND is_active = true
  ) INTO v_has_admin;

  SELECT * INTO v_row FROM public.pos_profiles WHERE id = v_uid;

  IF v_row.id IS NULL THEN
    IF p_preferred_role = 'admin' AND NOT v_has_admin THEN
      v_final_role := 'admin';
    ELSIF p_preferred_role IN ('cashier', 'inventory') THEN
      v_final_role := p_preferred_role;
    ELSE
      v_final_role := 'cashier';
    END IF;

    INSERT INTO public.pos_profiles (id, full_name, username, email, role, is_active, pin_hash, updated_at)
    VALUES (
      v_uid,
      COALESCE(NULLIF(trim(p_full_name), ''), 'مستخدم'),
      NULLIF(trim(p_username), ''),
      NULLIF(lower(trim(p_email)), ''),
      v_final_role,
      true,
      p_pin_hash,
      now()
    )
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.pos_profiles
    SET
      full_name = COALESCE(NULLIF(trim(p_full_name), ''), full_name),
      username = COALESCE(NULLIF(trim(p_username), ''), username),
      email = COALESCE(NULLIF(lower(trim(p_email)), ''), email),
      pin_hash = COALESCE(p_pin_hash, pin_hash),
      updated_at = now()
    WHERE id = v_uid
    RETURNING * INTO v_row;
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_own_pos_profile(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_own_pos_profile(text, text, text, text, text) TO authenticated;
