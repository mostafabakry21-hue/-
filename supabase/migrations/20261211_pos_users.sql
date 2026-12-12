-- SQL Migration for KASHI POS (كاشي) - pos_users table & RLS policies
-- Run this script in Supabase SQL Editor: https://supabase.com/dashboard/project/quqgrxzljpvormjgrsc/sql

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.pos_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL,
  email text,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'cashier' CHECK (role IN ('admin', 'cashier', 'inventory')),
  full_name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Unique indexes (case-insensitive username & email, preserving internal spaces like 'mostafa 1234')
CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_users_username_lower
  ON public.pos_users (lower(username));

CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_users_email_lower
  ON public.pos_users (lower(email))
  WHERE email IS NOT NULL;

ALTER TABLE public.pos_users ENABLE ROW LEVEL SECURITY;

-- Drop old conflicting policies if re-running script
DROP POLICY IF EXISTS "pos_users_select_policy" ON public.pos_users;
DROP POLICY IF EXISTS "pos_users_insert_policy" ON public.pos_users;
DROP POLICY IF EXISTS "pos_users_update_policy" ON public.pos_users;
DROP POLICY IF EXISTS "pos_users_delete_policy" ON public.pos_users;

-- Allow POS client (anon & authenticated) to read, seed, and manage pos_users
CREATE POLICY "pos_users_select_policy"
  ON public.pos_users FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "pos_users_insert_policy"
  ON public.pos_users FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "pos_users_update_policy"
  ON public.pos_users FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (true);

CREATE POLICY "pos_users_delete_policy"
  ON public.pos_users FOR DELETE
  TO anon, authenticated
  USING (true);

-- Seed default Admin & Cashier accounts with salted SHA-256 digests (idempotent)
-- Admin username:   mostafa 1234
-- Cashier username: mostafa123
INSERT INTO public.pos_users (id, username, email, password_hash, role, full_name, is_active)
VALUES
  (
    '00000000-0000-4000-8000-00000000a001',
    'mostafa 1234',
    'mostafa.admin@kashi.local',
    'sha256:kashi_adm_01$b3beeabd4d9989aab71ff5b598276797a995831193fcdaaee79ee7c653c76169',
    'admin',
    'مصطفى (مدير النظام)',
    true
  ),
  (
    '00000000-0000-4000-8000-00000000c001',
    'mostafa123',
    'mostafa.cashier@kashi.local',
    'sha256:kashi_csh_01$e4dbb3d6f0a76294262433786b56362dcc811c539455202fd07a9ab1ea05f4d0',
    'cashier',
    'مصطفى (كاشير)',
    true
  )
ON CONFLICT DO NOTHING;
