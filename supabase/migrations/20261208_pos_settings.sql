CREATE TABLE IF NOT EXISTS public.pos_settings (
  id text PRIMARY KEY DEFAULT 'default',
  store_name text NOT NULL DEFAULT 'نقطة',
  currency text NOT NULL DEFAULT 'ر.س',
  updated_by uuid REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.pos_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can read pos_settings"
  ON public.pos_settings FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "Active admins can upsert pos_settings"
  ON public.pos_settings FOR ALL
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
