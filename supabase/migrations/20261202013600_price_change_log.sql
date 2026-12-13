CREATE TABLE IF NOT EXISTS public.price_change_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  kind text CHECK (kind IN ('product','variant')),
  product_id uuid,
  variant_id uuid NULL,
  product_name text,
  variant_label text NULL,
  old_price numeric,
  new_price numeric,
  source text CHECK (source IN ('sheet','revert')),
  reverted_at timestamptz NULL,
  actor uuid,
  created_at timestamptz DEFAULT now()
);
REVOKE ALL ON public.price_change_log FROM anon, authenticated;
GRANT SELECT ON public.price_change_log TO authenticated;
GRANT ALL ON public.price_change_log TO service_role;
ALTER TABLE public.price_change_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins can view price change log" ON public.price_change_log;
CREATE POLICY "Admins can view price change log" ON public.price_change_log
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));
CREATE INDEX IF NOT EXISTS price_change_log_batch_idx ON public.price_change_log (batch_id);
CREATE INDEX IF NOT EXISTS price_change_log_product_created_idx ON public.price_change_log (product_id, created_at DESC);
