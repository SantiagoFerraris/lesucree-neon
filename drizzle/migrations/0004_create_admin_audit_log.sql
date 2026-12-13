CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  actor uuid,
  table_name text NOT NULL,
  operation text NOT NULL,
  row_id text,
  old_data jsonb,
  new_data jsonb
);

REVOKE ALL ON public.admin_audit_log FROM anon, authenticated;
GRANT SELECT ON public.admin_audit_log TO authenticated;

ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can read audit log"
ON public.admin_audit_log
FOR SELECT
TO authenticated
USING (public.is_admin());

CREATE INDEX admin_audit_log_created_at_idx
ON public.admin_audit_log (created_at DESC);

CREATE INDEX admin_audit_log_table_row_idx
ON public.admin_audit_log (table_name, row_id);

CREATE OR REPLACE FUNCTION public.log_admin_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_old jsonb;
  v_new jsonb;
  v_old_data jsonb;
  v_new_data jsonb;
  v_row_id text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new_data := to_jsonb(NEW);
  ELSIF TG_OP = 'DELETE' THEN
    v_old_data := to_jsonb(OLD);
  ELSIF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);

    SELECT
      COALESCE(jsonb_object_agg(n.key, n.value), '{}'::jsonb),
      COALESCE(jsonb_object_agg(n.key, v_old -> n.key), '{}'::jsonb)
    INTO v_new_data, v_old_data
    FROM jsonb_each(v_new) AS n(key, value)
    WHERE n.key NOT IN ('updated_at', 'last_price_sync')
      AND n.value IS DISTINCT FROM (v_old -> n.key);

    IF v_new_data = '{}'::jsonb THEN
      RETURN COALESCE(NEW, OLD);
    END IF;
  END IF;

  v_row_id := coalesce(
    to_jsonb(NEW) ->> 'id',
    to_jsonb(OLD) ->> 'id',
    to_jsonb(NEW) ->> 'key',
    to_jsonb(OLD) ->> 'key'
  );

  INSERT INTO public.admin_audit_log (
    actor,
    table_name,
    operation,
    row_id,
    old_data,
    new_data
  ) VALUES (
    auth.uid(),
    TG_TABLE_NAME,
    TG_OP,
    v_row_id,
    v_old_data,
    v_new_data
  );

  DELETE FROM public.admin_audit_log
  WHERE created_at < now() - interval '365 days';

  RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE TRIGGER admin_audit_log_products
AFTER INSERT OR UPDATE OR DELETE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_product_variants
AFTER INSERT OR UPDATE OR DELETE ON public.product_variants
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_categories
AFTER INSERT OR UPDATE OR DELETE ON public.categories
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_coupons
AFTER INSERT OR UPDATE OR DELETE ON public.coupons
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_promotions
AFTER INSERT OR UPDATE OR DELETE ON public.promotions
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_promotion_products
AFTER INSERT OR UPDATE OR DELETE ON public.promotion_products
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_coupon_products
AFTER INSERT OR UPDATE OR DELETE ON public.coupon_products
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_site_settings
AFTER INSERT OR UPDATE OR DELETE ON public.site_settings
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_blocked_dates
AFTER INSERT OR UPDATE OR DELETE ON public.blocked_dates
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_user_roles
AFTER INSERT OR UPDATE OR DELETE ON public.user_roles
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_faqs
AFTER INSERT OR UPDATE OR DELETE ON public.faqs
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

CREATE TRIGGER admin_audit_log_legal_pages
AFTER INSERT OR UPDATE OR DELETE ON public.legal_pages
FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();