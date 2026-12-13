-- Funciones SQL del spike. create_order_prefetch / create_order_place vienen TAL CUAL de
-- lesucree-sql/create_order_fast_path.sql (2 viajes a la base por pedido); sin SECURITY DEFINER,
-- GRANT/REVOKE ni schema "public." porque acá no hay roles anon/authenticated.
-- redeem_coupon y cleanup_old_rate_limits: de las migraciones 20261113000600 y 20260328001026.

CREATE FUNCTION redeem_coupon(_coupon_id uuid, _customer_id text, _order_id uuid)
RETURNS boolean LANGUAGE plpgsql AS $function$
DECLARE
  v_coupon coupons%ROWTYPE;
  v_uses bigint;
BEGIN
  SELECT * INTO v_coupon FROM coupons WHERE id = _coupon_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT count(*) INTO v_uses FROM coupon_usage WHERE coupon_id = _coupon_id;
  IF v_coupon.max_uses IS NOT NULL AND v_uses >= v_coupon.max_uses THEN RETURN false; END IF;
  IF v_coupon.single_use AND EXISTS (
    SELECT 1 FROM coupon_usage WHERE coupon_id = _coupon_id AND customer_id IS NOT DISTINCT FROM _customer_id
  ) THEN RETURN false; END IF;
  INSERT INTO coupon_usage (coupon_id, customer_id, order_id) VALUES (_coupon_id, _customer_id, _order_id);
  RETURN true;
END;
$function$;

CREATE FUNCTION cleanup_old_rate_limits() RETURNS void LANGUAGE sql AS $$
  DELETE FROM rate_limits WHERE created_at < now() - interval '1 hour';
$$;

-- Fast path for create-order: 2 database round trips instead of ~6 sequential/parallel ones.
-- Pricing, coupon and validation logic stays in the edge function; these functions only
-- read/write data. The edge function falls back to its previous queries if they are missing.

CREATE FUNCTION create_order_prefetch(
  p_date date,
  p_rate_id text,
  p_ip text,
  p_product_ids uuid[],
  p_variant_ids uuid[],
  p_coupon text,
  p_customer_key text
) RETURNS jsonb
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_blocked jsonb;
  v_settings jsonb;
  v_max_raw text;
  v_max int;
  v_day_count int := 0;
  v_ten timestamptz := now() - interval '10 minutes';
  v_id_count int;
  v_ip_count int;
  v_coupon coupons%ROWTYPE;
  v_has_coupon boolean := false;
  v_zumbita jsonb := NULL;
  v_used int := 0;
  v_prev int := 0;
  v_allowed jsonb := '[]'::jsonb;
BEGIN
  SELECT jsonb_build_object('reason', reason) INTO v_blocked
    FROM blocked_dates WHERE date = p_date LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', key, 'value', value)), '[]'::jsonb) INTO v_settings
    FROM site_settings
    WHERE key IN ('max_orders_per_day', 'min_deposit_percentage', 'max_deposit_percentage');

  SELECT btrim(COALESCE(value, '')) INTO v_max_raw FROM site_settings WHERE key = 'max_orders_per_day' LIMIT 1;
  IF v_max_raw ~ '^\d+$' THEN v_max := v_max_raw::int; END IF;

  SELECT count(*) INTO v_day_count FROM orders WHERE desired_date = p_date AND status <> 'cancelled';
  SELECT count(*) INTO v_id_count FROM rate_limits
    WHERE identifier = p_rate_id AND action_type = 'order' AND created_at >= v_ten;
  SELECT count(*) INTO v_ip_count FROM rate_limits
    WHERE identifier = p_ip AND action_type = 'order_ip' AND created_at >= v_ten;

  -- Same semantics as before: attempts are recorded only once date checks pass.
  IF v_blocked IS NULL AND (v_max IS NULL OR v_day_count < v_max) AND v_id_count < 5 THEN
    INSERT INTO rate_limits (identifier, action_type) VALUES (p_rate_id, 'order');
    IF v_ip_count < 10 THEN
      INSERT INTO rate_limits (identifier, action_type) VALUES (p_ip, 'order_ip');
    END IF;
  END IF;

  IF p_coupon IS NOT NULL THEN
    SELECT * INTO v_coupon FROM coupons WHERE code ILIKE p_coupon LIMIT 1;
    v_has_coupon := FOUND;
    IF v_has_coupon THEN
      IF v_coupon.zumbita_request_id IS NOT NULL THEN
        SELECT jsonb_build_object('email', email, 'whatsapp', whatsapp) INTO v_zumbita
          FROM zumbita_discount_requests WHERE id = v_coupon.zumbita_request_id LIMIT 1;
      END IF;
      SELECT count(*) INTO v_used FROM coupon_usage WHERE coupon_id = v_coupon.id;
      IF p_customer_key IS NOT NULL THEN
        SELECT count(*) INTO v_prev FROM coupon_usage
          WHERE coupon_id = v_coupon.id AND customer_id = p_customer_key;
      END IF;
      SELECT COALESCE(jsonb_agg(product_id), '[]'::jsonb) INTO v_allowed
        FROM coupon_products WHERE coupon_id = v_coupon.id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'v', 1,
    'blocked', v_blocked,
    'settings', v_settings,
    'day_count', v_day_count,
    'id_count', v_id_count,
    'ip_count', v_ip_count,
    'products', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'price', price, 'active', active))
                          FROM products WHERE id = ANY(p_product_ids)), '[]'::jsonb),
    'variants', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'product_id', product_id, 'label', label, 'price', price))
                          FROM product_variants WHERE id = ANY(p_variant_ids)), '[]'::jsonb),
    'promos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                          'product_id', pp.product_id,
                          'promotions', jsonb_build_object('id', pr.id, 'is_active', pr.is_active,
                            'start_date', pr.start_date, 'end_date', pr.end_date,
                            'discount_type', pr.discount_type, 'discount_value', pr.discount_value)))
                        FROM promotion_products pp
                        JOIN promotions pr ON pr.id = pp.promotion_id
                        WHERE pp.product_id = ANY(p_product_ids)), '[]'::jsonb),
    'coupon', CASE WHEN v_has_coupon THEN to_jsonb(v_coupon) ELSE NULL END,
    'zumbita', v_zumbita,
    'coupon_used', v_used,
    'coupon_prev', v_prev,
    'coupon_allowed', v_allowed
  );
END;
$fn$;

CREATE FUNCTION create_order_place(
  p_order jsonb,
  p_coupon_id uuid,
  p_customer_id text
) RETURNS jsonb
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_id uuid := (p_order->>'id')::uuid;
BEGIN
  INSERT INTO orders (
    id, customer_name, customer_phone, customer_email, desired_date, preferred_time, notes,
    gift_message, items, subtotal, coupon_id, discount_amount, total, deposit_percentage,
    deposit_amount, is_deposit_confirmed
  )
  SELECT id, customer_name, customer_phone, customer_email, desired_date, preferred_time, notes,
    gift_message, items, subtotal, coupon_id, discount_amount, total, deposit_percentage,
    deposit_amount, is_deposit_confirmed
  FROM jsonb_populate_record(NULL::orders, p_order);

  IF p_coupon_id IS NOT NULL THEN
    IF redeem_coupon(p_coupon_id, p_customer_id, v_id) IS NOT TRUE THEN
      DELETE FROM orders WHERE id = v_id;
      RETURN jsonb_build_object('ok', false, 'error', 'coupon_limit');
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$fn$;

