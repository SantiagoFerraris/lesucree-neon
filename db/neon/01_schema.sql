SET check_function_bodies = false;
-- Esquema completo de Le Sucrée para Neon. GENERADO por db/neon/tools/regen-schema.mjs (no editar a mano).
-- Sale de repetir supabase/migrations + drizzle/migrations. Incluye RLS, GRANTs, funciones y triggers originales.
-- order_payments, vistas de deuda y obtener_deuda_pedido NO están en las migraciones del repo: se reconstruyeron desde
-- src/integrations/supabase/types.ts (SUPUESTO; verificar contra la base viva con scripts/compare-schema.mjs).
--
-- PostgreSQL database dump
--

-- Dumped from database version 17.5
-- Dumped by pg_dump version 17.5

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

--
-- Name: app_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.app_role AS ENUM (
    'admin',
    'user'
);

--
-- Name: assign_product_slug(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assign_product_slug() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  base_slug text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.slug IS NOT NULL THEN
    NEW.slug := OLD.slug;
    RETURN NEW;
  END IF;
  base_slug := trim(both '-' from regexp_replace(lower(translate(NEW.name, 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')), '[^a-z0-9]+', '-', 'g'));
  IF base_slug = '' OR base_slug IS NULL THEN base_slug := 'producto'; END IF;
  NEW.slug := base_slug || '-' || NEW.id::text;
  RETURN NEW;
END;
$$;

--
-- Name: cleanup_old_client_errors(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_client_errors() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  DELETE FROM public.client_errors WHERE created_at < now() - interval '30 days';
  RETURN NULL;
END $$;

--
-- Name: cleanup_old_rate_limits(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_rate_limits() RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  DELETE FROM public.rate_limits WHERE created_at < now() - interval '1 hour';
$$;

--
-- Name: consume_client_error_limit(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.consume_client_error_limit(ip_identifier text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF ip_identifier IS NULL OR length(ip_identifier) = 0 OR length(ip_identifier) > 128 THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('client_error:' || ip_identifier, 0));
  IF (SELECT count(*) FROM public.rate_limits WHERE identifier = ip_identifier AND action_type = 'client_error' AND created_at > now() - interval '1 minute') >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO public.rate_limits (identifier, action_type) VALUES (ip_identifier, 'client_error');
  RETURN true;
END;
$$;

--
-- Name: enforce_personal_coupon_code(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_personal_coupon_code() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $_$
BEGIN
  IF NEW.zumbita_request_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.code IS DISTINCT FROM OLD.code OR OLD.zumbita_request_id IS NULL)
     AND upper(NEW.code) !~ '-[A-HJ-NP-Z2-9]{10,}$' THEN
    RAISE EXCEPTION 'El código personal debe terminar con 10 caracteres aleatorios.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $_$;

--
-- Name: get_admin_users(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_admin_users() RETURNS TABLE(user_id uuid, email text, created_at timestamp with time zone)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  RETURN QUERY
  SELECT ur.user_id, u.email::text, u.created_at
  FROM public.user_roles ur
  JOIN auth.users u ON u.id = ur.user_id
  WHERE ur.role = 'admin'
  ORDER BY u.created_at ASC;
END;
$$;

--
-- Name: guard_customer_alias(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_customer_alias() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$ BEGIN PERFORM pg_advisory_xact_lock(61020261203); IF NEW.alias_key=NEW.canonical_key OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=NEW.canonical_key AND id<>NEW.id) OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE canonical_key=NEW.alias_key AND id<>NEW.id) THEN RAISE EXCEPTION 'La fusión formaría una cadena o un ciclo.'; END IF; RETURN NEW; END; $$;

--
-- Name: has_role(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_role(_user_id uuid, _role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role::app_role
  )
$$;

--
-- Name: has_role(uuid, public.app_role); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role
  )
$$;

--
-- Name: is_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
        SELECT 1 FROM public.user_roles
            WHERE user_id = auth.uid() AND role = 'admin'
              );
              $$;

--
-- Name: is_date_full(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_date_full(_date date) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
  SELECT CASE
    WHEN COALESCE(NULLIF(trim((SELECT value FROM public.site_settings WHERE key = 'max_orders_per_day')), ''), '') !~ '^\d+$' THEN false
    ELSE (SELECT count(*) FROM public.orders WHERE desired_date = _date AND status <> 'cancelled')
         >= (SELECT trim(value)::int FROM public.site_settings WHERE key = 'max_orders_per_day')
  END
$_$;

--
-- Name: log_admin_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.log_admin_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
$$;

--
-- Name: merge_customer_profiles(text, text[], text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.merge_customer_profiles(main_key text, source_keys text[], main_name text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$ DECLARE source_key text; BEGIN
IF NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Solo administradores.'; END IF; PERFORM pg_advisory_xact_lock(61020261203);
IF main_key IS NULL OR btrim(main_key)='' OR coalesce(cardinality(source_keys),0)=0 OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=main_key) THEN RAISE EXCEPTION 'Selección inválida o desactualizada.'; END IF;
INSERT INTO public.customer_profiles(canonical_key,display_name) VALUES(main_key,main_name) ON CONFLICT(canonical_key) DO NOTHING;
FOREACH source_key IN ARRAY source_keys LOOP
IF source_key IS NULL OR btrim(source_key)='' OR source_key=main_key OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=source_key AND canonical_key<>main_key) THEN RAISE EXCEPTION 'Selección inválida o desactualizada.'; END IF;
UPDATE public.customer_aliases SET canonical_key=main_key WHERE canonical_key=source_key;
INSERT INTO public.customer_aliases(alias_key,canonical_key,kind) VALUES(source_key,main_key,'merge') ON CONFLICT(alias_key) DO NOTHING;
END LOOP; END; $$;

--
-- Name: obtener_deuda_pedido(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.obtener_deuda_pedido(pedido_id_param uuid) RETURNS TABLE(total_pagado numeric, deuda_restante numeric, cantidad_pagos bigint, completamente_pagado boolean)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT v.total_pagado, v.deuda_restante, v.cantidad_pagos, v.deuda_restante <= 0 FROM public.vista_deuda_pedidos v WHERE v.id = pedido_id_param
$$;

--
-- Name: redeem_coupon(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.redeem_coupon(_coupon_id uuid, _customer_id text, _order_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_coupon public.coupons%ROWTYPE;
  v_uses bigint;
BEGIN
  SELECT * INTO v_coupon FROM public.coupons WHERE id = _coupon_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT count(*) INTO v_uses FROM public.coupon_usage WHERE coupon_id = _coupon_id;
  IF v_coupon.max_uses IS NOT NULL AND v_uses >= v_coupon.max_uses THEN
    RETURN false;
  END IF;

  IF v_coupon.single_use AND EXISTS (
    SELECT 1 FROM public.coupon_usage
    WHERE coupon_id = _coupon_id AND customer_id IS NOT DISTINCT FROM _customer_id
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO public.coupon_usage (coupon_id, customer_id, order_id)
  VALUES (_coupon_id, _customer_id, _order_id);
  RETURN true;
END;
$$;

--
-- Name: save_customer_profile(text, text, boolean, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_customer_profile(profile_key text, profile_name text DEFAULT NULL::text, internal_flag boolean DEFAULT NULL::boolean, wholesale_flag boolean DEFAULT NULL::boolean, mobile_phone text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$ DECLARE phone_key text; other_key text; BEGIN
IF NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Solo administradores.'; END IF; PERFORM pg_advisory_xact_lock(61020261203);
IF profile_key IS NULL OR btrim(profile_key)='' OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=profile_key) THEN RAISE EXCEPTION 'Cliente desactualizado. Actualizá la página.'; END IF;
IF mobile_phone IS NOT NULL THEN
IF mobile_phone !~ '^549[0-9]{10}$' THEN RAISE EXCEPTION 'Ingresá el número con característica, sin 0 ni 15 (ej: 341 3598778)'; END IF;
phone_key:='phone:'||mobile_phone; SELECT canonical_key INTO other_key FROM public.customer_aliases WHERE alias_key=phone_key;
IF other_key IS NOT NULL AND other_key<>profile_key THEN RAISE EXCEPTION 'Este teléfono pertenece a otro cliente. Revisá la fusión.'; END IF;
IF EXISTS(SELECT 1 FROM public.customer_profiles p WHERE phone=mobile_phone AND canonical_key<>profile_key AND NOT EXISTS(SELECT 1 FROM public.customer_aliases a WHERE a.alias_key=p.canonical_key AND a.canonical_key=profile_key)) THEN RAISE EXCEPTION 'Este teléfono pertenece a otro cliente. Revisá la fusión.'; END IF;
IF EXISTS(SELECT 1 FROM public.orders o CROSS JOIN LATERAL(SELECT regexp_replace(coalesce(o.customer_phone,''),'[^0-9]','','g') AS digits) d LEFT JOIN public.customer_aliases a ON a.alias_key='phone:'||d.digits WHERE CASE WHEN d.digits ~ '^549[0-9]{10}$' THEN d.digits WHEN d.digits ~ '^[23][0-9]{9}$' THEN '549'||d.digits WHEN d.digits ~ '^54[0-9]{10}$' AND d.digits NOT LIKE '549%' THEN '549'||substring(d.digits FROM 3) ELSE NULL END=mobile_phone AND coalesce(a.canonical_key,'phone:'||d.digits)<>profile_key) THEN RAISE EXCEPTION 'Este teléfono pertenece a otro cliente. Revisá la fusión.'; END IF;
END IF;
INSERT INTO public.customer_profiles(canonical_key,display_name,is_internal,customer_type,phone) VALUES(profile_key,profile_name,coalesce(internal_flag,false),CASE WHEN wholesale_flag IS TRUE THEN 'wholesale' ELSE 'retail' END,mobile_phone) ON CONFLICT(canonical_key) DO UPDATE SET display_name=coalesce(EXCLUDED.display_name,customer_profiles.display_name),is_internal=coalesce(internal_flag,customer_profiles.is_internal),customer_type=CASE WHEN wholesale_flag IS NULL THEN customer_profiles.customer_type WHEN wholesale_flag THEN 'wholesale' ELSE 'retail' END,phone=coalesce(mobile_phone,customer_profiles.phone);
IF mobile_phone IS NOT NULL AND phone_key<>profile_key THEN INSERT INTO public.customer_aliases(alias_key,canonical_key,kind) VALUES(phone_key,profile_key,'phone') ON CONFLICT(alias_key) DO NOTHING; END IF;
END; $_$;

--
-- Name: undo_customer_merge(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.undo_customer_merge(profile_key text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$ BEGIN IF NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Solo administradores.'; END IF; PERFORM pg_advisory_xact_lock(61020261203); DELETE FROM public.customer_aliases WHERE canonical_key=profile_key AND kind='merge'; END; $$;

--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

--
-- Name: validate_business_insight(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_business_insight() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.category NOT IN ('revenue', 'products', 'customers', 'operations', 'growth', 'risk') THEN
    RAISE EXCEPTION 'Invalid category: %', NEW.category;
  END IF;
  IF NEW.priority NOT IN ('critical', 'high', 'medium', 'low') THEN
    RAISE EXCEPTION 'Invalid priority: %', NEW.priority;
  END IF;
  IF NEW.insight_type NOT IN ('alert', 'suggestion', 'trend', 'opportunity', 'warning') THEN
    RAISE EXCEPTION 'Invalid insight_type: %', NEW.insight_type;
  END IF;
  RETURN NEW;
END;
$$;

--
-- Name: validate_payment_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_payment_status() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.payment_status NOT IN ('pendiente', 'seña_recibida', 'pagado_completo') THEN
    RAISE EXCEPTION 'Invalid payment_status: %', NEW.payment_status;
  END IF;
  RETURN NEW;
END;
$$;

--
-- Name: admin_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    actor uuid,
    table_name text NOT NULL,
    operation text NOT NULL,
    row_id text,
    old_data jsonb,
    new_data jsonb
);

--
-- Name: advisor_run_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.advisor_run_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ran_at timestamp with time zone DEFAULT now(),
    insights_generated integer DEFAULT 0,
    duration_ms integer,
    error text
);

--
-- Name: assistant_actions_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assistant_actions_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    action_type text NOT NULL,
    description text NOT NULL,
    related_entity_type text,
    related_entity_id uuid,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now()
);

--
-- Name: blocked_dates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.blocked_dates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    date date NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: business_insights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.business_insights (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    category text NOT NULL,
    priority text NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    action_label text,
    action_route text,
    data_snapshot jsonb,
    is_dismissed boolean DEFAULT false,
    is_read boolean DEFAULT false,
    expires_at timestamp with time zone,
    insight_type text NOT NULL,
    was_acted_on boolean DEFAULT false,
    dismissed_at timestamp with time zone,
    read_at timestamp with time zone
);

--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    value text NOT NULL,
    label text NOT NULL,
    sort_order integer DEFAULT 0,
    visible boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now()
);

--
-- Name: client_errors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.client_errors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message text NOT NULL,
    stack text,
    path text NOT NULL,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: contact_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    email text,
    message text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    read boolean DEFAULT false,
    notified_at timestamp with time zone,
    order_id uuid,
    is_auto boolean DEFAULT false,
    sent boolean DEFAULT false,
    message_type text,
    phone text,
    CONSTRAINT contact_email_length CHECK ((char_length(email) <= 320)),
    CONSTRAINT contact_message_length CHECK ((char_length(message) <= 1000)),
    CONSTRAINT contact_name_length CHECK ((char_length(name) <= 200))
);

--
-- Name: coupon_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupon_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    coupon_id uuid NOT NULL,
    product_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: coupon_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupon_usage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    coupon_id uuid NOT NULL,
    customer_id text,
    order_id uuid,
    used_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: coupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    discount_type text DEFAULT 'percentage'::text NOT NULL,
    discount_value numeric NOT NULL,
    expiration_date timestamp with time zone,
    max_uses integer,
    minimum_purchase_amount numeric DEFAULT 0 NOT NULL,
    single_use boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    zumbita_request_id uuid,
    CONSTRAINT coupons_discount_type_check CHECK ((discount_type = ANY (ARRAY['percentage'::text, 'fixed'::text])))
);

--
-- Name: customer_aliases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_aliases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    alias_key text NOT NULL,
    canonical_key text NOT NULL,
    kind text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT customer_aliases_kind_check CHECK ((kind = ANY (ARRAY['merge'::text, 'phone'::text])))
);

--
-- Name: customer_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    canonical_key text NOT NULL,
    display_name text,
    phone text,
    customer_type text DEFAULT 'retail'::text NOT NULL,
    is_internal boolean DEFAULT false NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT customer_profiles_customer_type_check CHECK ((customer_type = ANY (ARRAY['retail'::text, 'wholesale'::text])))
);

--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_name text NOT NULL,
    customer_phone text NOT NULL,
    customer_email text,
    desired_date date NOT NULL,
    preferred_time text NOT NULL,
    notes text,
    items jsonb NOT NULL,
    total numeric NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    notified_at timestamp with time zone,
    payment_status text DEFAULT 'pendiente'::text,
    coupon_id uuid,
    discount_amount numeric DEFAULT 0 NOT NULL,
    subtotal numeric,
    deposit_amount numeric,
    deposit_percentage numeric DEFAULT 50,
    last_payment_date timestamp with time zone,
    is_deposit_confirmed boolean DEFAULT false,
    remaining_balance numeric GENERATED ALWAYS AS ((total - COALESCE(deposit_amount, (0)::numeric))) STORED,
    fulfillment_status text DEFAULT 'pendiente'::text NOT NULL,
    gift_message text,
    balance_paid_at timestamp with time zone,
    CONSTRAINT orders_customer_email_length CHECK ((char_length(customer_email) <= 320)),
    CONSTRAINT orders_customer_name_length CHECK ((char_length(customer_name) <= 200)),
    CONSTRAINT orders_customer_phone_length CHECK ((char_length(customer_phone) <= 30)),
    CONSTRAINT orders_fulfillment_status_check CHECK ((fulfillment_status = ANY (ARRAY['pendiente'::text, 'confirmado'::text, 'en_preparacion'::text, 'listo'::text, 'retirado'::text, 'cancelado'::text]))),
    CONSTRAINT orders_notes_length CHECK ((char_length(notes) <= 2000)),
    CONSTRAINT orders_total_positive CHECK ((total >= (0)::numeric))
);

--
-- Name: customer_summary; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.customer_summary WITH (security_invoker='true') AS
 SELECT customer_name,
    customer_email,
    customer_phone,
    count(*) AS total_orders,
    sum(
        CASE
            WHEN (status = 'completed'::text) THEN total
            ELSE (0)::numeric
        END) AS total_spent,
    max(created_at) AS last_order_date,
    min(created_at) AS first_order_date
   FROM public.orders
  GROUP BY customer_name, customer_email, customer_phone;

--
-- Name: daily_revenue; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.daily_revenue WITH (security_invoker='true') AS
 SELECT date(created_at) AS order_date,
    count(*) AS order_count,
    sum(total) AS revenue,
    avg(total) AS avg_order_value,
    count(
        CASE
            WHEN (status = 'completed'::text) THEN 1
            ELSE NULL::integer
        END) AS completed_orders,
    count(
        CASE
            WHEN (status = 'cancelled'::text) THEN 1
            ELSE NULL::integer
        END) AS cancelled_orders,
    count(
        CASE
            WHEN (status = 'pending'::text) THEN 1
            ELSE NULL::integer
        END) AS pending_orders
   FROM public.orders
  GROUP BY (date(created_at))
  ORDER BY (date(created_at)) DESC;

--
-- Name: faqs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.faqs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: instagram_posts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    image_url text NOT NULL,
    post_url text NOT NULL,
    alt_text text,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: legal_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.legal_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    content text NOT NULL,
    last_updated date DEFAULT CURRENT_DATE,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: order_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_payments (
    id bigint NOT NULL,
    order_id uuid NOT NULL,
    monto numeric NOT NULL,
    tipo text NOT NULL,
    estado text DEFAULT 'confirmado'::text NOT NULL,
    fecha_pago date DEFAULT CURRENT_DATE NOT NULL,
    hora_pago time without time zone DEFAULT CURRENT_TIME NOT NULL,
    fecha_creacion timestamp with time zone DEFAULT now() NOT NULL,
    notas text
);

ALTER TABLE ONLY public.order_payments FORCE ROW LEVEL SECURITY;

--
-- Name: order_payments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.order_payments ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.order_payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: price_change_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_change_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    batch_id uuid NOT NULL,
    kind text,
    product_id uuid,
    variant_id uuid,
    product_name text,
    variant_label text,
    old_price numeric,
    new_price numeric,
    source text,
    reverted_at timestamp with time zone,
    actor uuid,
    created_at timestamp with time zone DEFAULT now(),
    old_label text,
    new_label text,
    note text,
    CONSTRAINT price_change_log_kind_check CHECK ((kind = ANY (ARRAY['product'::text, 'variant'::text]))),
    CONSTRAINT price_change_log_source_check CHECK ((source = ANY (ARRAY['sheet'::text, 'revert'::text])))
);

--
-- Name: product_performance; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.product_performance WITH (security_invoker='true') AS
 SELECT (item.value ->> 'productName'::text) AS product_name,
    (item.value ->> 'productId'::text) AS product_id,
    count(*) AS times_ordered,
    sum(((item.value ->> 'quantity'::text))::integer) AS total_units_sold,
    sum((((item.value ->> 'unitPrice'::text))::numeric * (((item.value ->> 'quantity'::text))::integer)::numeric)) AS total_revenue
   FROM public.orders,
    LATERAL jsonb_array_elements(orders.items) item(value)
  WHERE (orders.status <> 'cancelled'::text)
  GROUP BY (item.value ->> 'productName'::text), (item.value ->> 'productId'::text);

--
-- Name: product_variants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_variants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    label text NOT NULL,
    price numeric NOT NULL,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);

--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text,
    price numeric NOT NULL,
    category text NOT NULL,
    image_url text,
    featured boolean DEFAULT false,
    active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    last_price_sync timestamp with time zone,
    status text DEFAULT 'activo'::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    visible_from timestamp with time zone,
    visible_until timestamp with time zone,
    urgency_message text,
    global_sort_order integer,
    slug text,
    is_customizable boolean DEFAULT false,
    CONSTRAINT products_status_check CHECK ((status = ANY (ARRAY['activo'::text, 'agotado'::text, 'temporada'::text, 'proximamente'::text, 'oculto'::text])))
);

--
-- Name: promotion_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.promotion_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    promotion_id uuid NOT NULL,
    product_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: promotions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.promotions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text,
    day_of_week integer,
    discount_type text DEFAULT 'percentage'::text NOT NULL,
    discount_value numeric,
    product_ids uuid[] DEFAULT '{}'::uuid[],
    description text,
    status text DEFAULT 'draft'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    title text,
    internal_notes text,
    start_date timestamp with time zone,
    end_date timestamp with time zone,
    is_active boolean DEFAULT false NOT NULL,
    banner_text text,
    show_discount_badge boolean DEFAULT true NOT NULL,
    custom_badge_text text,
    CONSTRAINT promotions_day_of_week_check CHECK (((day_of_week >= 0) AND (day_of_week <= 6)))
);

--
-- Name: rate_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rate_limits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identifier text NOT NULL,
    action_type text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: site_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key text NOT NULL,
    value text,
    updated_at timestamp with time zone DEFAULT now()
);

--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    role public.app_role NOT NULL
);

--
-- Name: vista_deuda_pedidos; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vista_deuda_pedidos AS
SELECT
    NULL::uuid AS id,
    NULL::timestamp with time zone AS created_at,
    NULL::text AS customer_name,
    NULL::text AS customer_email,
    NULL::text AS customer_phone,
    NULL::date AS desired_date,
    NULL::text AS status,
    NULL::text AS payment_status,
    NULL::numeric AS total,
    NULL::numeric AS total_pagado,
    NULL::numeric AS deuda_restante,
    NULL::bigint AS cantidad_pagos,
    NULL::numeric AS porcentaje_pagado,
    NULL::text AS estado_deuda;

--
-- Name: vista_estadisticas_cobranza; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vista_estadisticas_cobranza WITH (security_invoker='true') AS
 SELECT count(*) AS total_pedidos,
    count(*) FILTER (WHERE (estado_deuda = 'pagado'::text)) AS pedidos_pagos,
    count(*) FILTER (WHERE (estado_deuda = 'parcial'::text)) AS pedidos_parciales,
    count(*) FILTER (WHERE (estado_deuda = 'sin_pagar'::text)) AS pedidos_sin_pagar,
    COALESCE(sum(total_pagado), (0)::numeric) AS total_recaudado,
    COALESCE(sum(deuda_restante), (0)::numeric) AS total_pendiente,
        CASE
            WHEN (COALESCE(sum(total), (0)::numeric) > (0)::numeric) THEN round(((sum(total_pagado) / sum(total)) * (100)::numeric), 2)
            ELSE (0)::numeric
        END AS tasa_cobranza
   FROM public.vista_deuda_pedidos;

--
-- Name: zumbita_discount_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.zumbita_discount_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_name text NOT NULL,
    email text,
    whatsapp text,
    message text,
    is_zumbita_student boolean DEFAULT false NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    verified_alumna boolean DEFAULT false NOT NULL,
    CONSTRAINT zumbita_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'disabled'::text])))
);

--
-- Name: admin_audit_log admin_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_audit_log
    ADD CONSTRAINT admin_audit_log_pkey PRIMARY KEY (id);

--
-- Name: advisor_run_log advisor_run_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.advisor_run_log
    ADD CONSTRAINT advisor_run_log_pkey PRIMARY KEY (id);

--
-- Name: assistant_actions_log assistant_actions_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_actions_log
    ADD CONSTRAINT assistant_actions_log_pkey PRIMARY KEY (id);

--
-- Name: blocked_dates blocked_dates_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.blocked_dates
    ADD CONSTRAINT blocked_dates_date_key UNIQUE (date);

--
-- Name: blocked_dates blocked_dates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.blocked_dates
    ADD CONSTRAINT blocked_dates_pkey PRIMARY KEY (id);

--
-- Name: business_insights business_insights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_insights
    ADD CONSTRAINT business_insights_pkey PRIMARY KEY (id);

--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);

--
-- Name: categories categories_value_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_value_key UNIQUE (value);

--
-- Name: client_errors client_errors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_errors
    ADD CONSTRAINT client_errors_pkey PRIMARY KEY (id);

--
-- Name: contact_messages contact_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_messages
    ADD CONSTRAINT contact_messages_pkey PRIMARY KEY (id);

--
-- Name: coupon_products coupon_products_coupon_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_products
    ADD CONSTRAINT coupon_products_coupon_id_product_id_key UNIQUE (coupon_id, product_id);

--
-- Name: coupon_products coupon_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_products
    ADD CONSTRAINT coupon_products_pkey PRIMARY KEY (id);

--
-- Name: coupon_usage coupon_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_usage
    ADD CONSTRAINT coupon_usage_pkey PRIMARY KEY (id);

--
-- Name: coupons coupons_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_code_key UNIQUE (code);

--
-- Name: coupons coupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_pkey PRIMARY KEY (id);

--
-- Name: customer_aliases customer_aliases_alias_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_aliases
    ADD CONSTRAINT customer_aliases_alias_key_key UNIQUE (alias_key);

--
-- Name: customer_aliases customer_aliases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_aliases
    ADD CONSTRAINT customer_aliases_pkey PRIMARY KEY (id);

--
-- Name: customer_profiles customer_profiles_canonical_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles
    ADD CONSTRAINT customer_profiles_canonical_key_key UNIQUE (canonical_key);

--
-- Name: customer_profiles customer_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles
    ADD CONSTRAINT customer_profiles_pkey PRIMARY KEY (id);

--
-- Name: faqs faqs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.faqs
    ADD CONSTRAINT faqs_pkey PRIMARY KEY (id);

--
-- Name: instagram_posts instagram_posts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_posts
    ADD CONSTRAINT instagram_posts_pkey PRIMARY KEY (id);

--
-- Name: legal_pages legal_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legal_pages
    ADD CONSTRAINT legal_pages_pkey PRIMARY KEY (id);

--
-- Name: legal_pages legal_pages_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legal_pages
    ADD CONSTRAINT legal_pages_slug_key UNIQUE (slug);

--
-- Name: order_payments order_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_payments
    ADD CONSTRAINT order_payments_pkey PRIMARY KEY (id);

--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);

--
-- Name: price_change_log price_change_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_change_log
    ADD CONSTRAINT price_change_log_pkey PRIMARY KEY (id);

--
-- Name: product_variants product_variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT product_variants_pkey PRIMARY KEY (id);

--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);

--
-- Name: products products_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_slug_unique UNIQUE (slug);

--
-- Name: promotion_products promotion_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.promotion_products
    ADD CONSTRAINT promotion_products_pkey PRIMARY KEY (id);

--
-- Name: promotion_products promotion_products_promotion_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.promotion_products
    ADD CONSTRAINT promotion_products_promotion_id_product_id_key UNIQUE (promotion_id, product_id);

--
-- Name: promotions promotions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.promotions
    ADD CONSTRAINT promotions_pkey PRIMARY KEY (id);

--
-- Name: rate_limits rate_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rate_limits
    ADD CONSTRAINT rate_limits_pkey PRIMARY KEY (id);

--
-- Name: site_settings site_settings_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_settings
    ADD CONSTRAINT site_settings_key_key UNIQUE (key);

--
-- Name: site_settings site_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_settings
    ADD CONSTRAINT site_settings_pkey PRIMARY KEY (id);

--
-- Name: product_variants unique_variant_per_product; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT unique_variant_per_product UNIQUE (product_id, label);

--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);

--
-- Name: user_roles user_roles_user_id_role_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_role_key UNIQUE (user_id, role);

--
-- Name: zumbita_discount_requests zumbita_discount_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.zumbita_discount_requests
    ADD CONSTRAINT zumbita_discount_requests_pkey PRIMARY KEY (id);

--
-- Name: admin_audit_log_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_created_at_idx ON public.admin_audit_log USING btree (created_at DESC);

--
-- Name: admin_audit_log_table_row_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_table_row_idx ON public.admin_audit_log USING btree (table_name, row_id);

--
-- Name: client_errors_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX client_errors_created_at_idx ON public.client_errors USING btree (created_at DESC);

--
-- Name: customer_aliases_canonical_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_aliases_canonical_idx ON public.customer_aliases USING btree (canonical_key);

--
-- Name: idx_contact_messages_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contact_messages_created_at ON public.contact_messages USING btree (created_at DESC);

--
-- Name: idx_coupon_products_coupon; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupon_products_coupon ON public.coupon_products USING btree (coupon_id);

--
-- Name: idx_coupon_products_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupon_products_product ON public.coupon_products USING btree (product_id);

--
-- Name: idx_coupon_usage_coupon; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupon_usage_coupon ON public.coupon_usage USING btree (coupon_id);

--
-- Name: idx_coupon_usage_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupon_usage_customer ON public.coupon_usage USING btree (customer_id);

--
-- Name: idx_coupon_usage_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupon_usage_order ON public.coupon_usage USING btree (order_id);

--
-- Name: idx_coupons_code; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupons_code ON public.coupons USING btree (code);

--
-- Name: idx_coupons_expiration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupons_expiration ON public.coupons USING btree (expiration_date);

--
-- Name: idx_coupons_is_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupons_is_active ON public.coupons USING btree (is_active);

--
-- Name: idx_coupons_zumbita_request; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_coupons_zumbita_request ON public.coupons USING btree (zumbita_request_id);

--
-- Name: idx_insights_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_insights_active ON public.business_insights USING btree (is_dismissed, created_at DESC) WHERE (is_dismissed = false);

--
-- Name: idx_orders_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_created_at ON public.orders USING btree (created_at DESC);

--
-- Name: idx_orders_customer_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_customer_email ON public.orders USING btree (customer_email);

--
-- Name: idx_orders_desired_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_desired_date ON public.orders USING btree (desired_date);

--
-- Name: idx_orders_payment_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_payment_status ON public.orders USING btree (payment_status);

--
-- Name: idx_orders_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_status ON public.orders USING btree (status);

--
-- Name: idx_product_variants_product_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_product_variants_product_id ON public.product_variants USING btree (product_id);

--
-- Name: idx_products_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_active ON public.products USING btree (active);

--
-- Name: idx_products_category_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_category_active ON public.products USING btree (category, active);

--
-- Name: idx_products_featured; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_featured ON public.products USING btree (featured) WHERE (featured = true);

--
-- Name: idx_promotion_products_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_promotion_products_product ON public.promotion_products USING btree (product_id);

--
-- Name: idx_promotion_products_promotion; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_promotion_products_promotion ON public.promotion_products USING btree (promotion_id);

--
-- Name: idx_promotions_dates; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_promotions_dates ON public.promotions USING btree (start_date, end_date);

--
-- Name: idx_promotions_is_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_promotions_is_active ON public.promotions USING btree (is_active);

--
-- Name: idx_rate_limits_identifier_action; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rate_limits_identifier_action ON public.rate_limits USING btree (identifier, action_type, created_at);

--
-- Name: idx_rate_limits_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rate_limits_lookup ON public.rate_limits USING btree (identifier, action_type, created_at);

--
-- Name: idx_zumbita_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_zumbita_created_at ON public.zumbita_discount_requests USING btree (created_at DESC);

--
-- Name: idx_zumbita_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_zumbita_email ON public.zumbita_discount_requests USING btree (email);

--
-- Name: idx_zumbita_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_zumbita_status ON public.zumbita_discount_requests USING btree (status);

--
-- Name: price_change_log_batch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_change_log_batch_idx ON public.price_change_log USING btree (batch_id);

--
-- Name: price_change_log_product_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_change_log_product_created_idx ON public.price_change_log USING btree (product_id, created_at DESC);

--
-- Name: products_category_sort_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_category_sort_idx ON public.products USING btree (category, sort_order);

--
-- Name: vista_deuda_pedidos _RETURN; Type: RULE; Schema: public; Owner: -
--

CREATE OR REPLACE VIEW public.vista_deuda_pedidos WITH (security_invoker='true') AS
 SELECT o.id,
    o.created_at,
    o.customer_name,
    o.customer_email,
    o.customer_phone,
    o.desired_date,
    o.status,
    o.payment_status,
    o.total,
    COALESCE(sum(p.monto) FILTER (WHERE (p.estado = 'confirmado'::text)), (0)::numeric) AS total_pagado,
    (o.total - COALESCE(sum(p.monto) FILTER (WHERE (p.estado = 'confirmado'::text)), (0)::numeric)) AS deuda_restante,
    count(p.id) FILTER (WHERE (p.estado = 'confirmado'::text)) AS cantidad_pagos,
        CASE
            WHEN (o.total > (0)::numeric) THEN round(((COALESCE(sum(p.monto) FILTER (WHERE (p.estado = 'confirmado'::text)), (0)::numeric) / o.total) * (100)::numeric), 2)
            ELSE (0)::numeric
        END AS porcentaje_pagado,
        CASE
            WHEN (COALESCE(sum(p.monto) FILTER (WHERE (p.estado = 'confirmado'::text)), (0)::numeric) >= o.total) THEN 'pagado'::text
            WHEN (COALESCE(sum(p.monto) FILTER (WHERE (p.estado = 'confirmado'::text)), (0)::numeric) > (0)::numeric) THEN 'parcial'::text
            ELSE 'sin_pagar'::text
        END AS estado_deuda
   FROM (public.orders o
     LEFT JOIN public.order_payments p ON ((p.order_id = o.id)))
  GROUP BY o.id;

--
-- Name: blocked_dates admin_audit_log_blocked_dates; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_blocked_dates AFTER INSERT OR DELETE OR UPDATE ON public.blocked_dates FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: categories admin_audit_log_categories; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_categories AFTER INSERT OR DELETE OR UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: coupon_products admin_audit_log_coupon_products; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_coupon_products AFTER INSERT OR DELETE OR UPDATE ON public.coupon_products FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: coupons admin_audit_log_coupons; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_coupons AFTER INSERT OR DELETE OR UPDATE ON public.coupons FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: faqs admin_audit_log_faqs; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_faqs AFTER INSERT OR DELETE OR UPDATE ON public.faqs FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: legal_pages admin_audit_log_legal_pages; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_legal_pages AFTER INSERT OR DELETE OR UPDATE ON public.legal_pages FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: product_variants admin_audit_log_product_variants; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_product_variants AFTER INSERT OR DELETE OR UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: products admin_audit_log_products; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_products AFTER INSERT OR DELETE OR UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: promotion_products admin_audit_log_promotion_products; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_promotion_products AFTER INSERT OR DELETE OR UPDATE ON public.promotion_products FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: promotions admin_audit_log_promotions; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_promotions AFTER INSERT OR DELETE OR UPDATE ON public.promotions FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: site_settings admin_audit_log_site_settings; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_site_settings AFTER INSERT OR DELETE OR UPDATE ON public.site_settings FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: user_roles admin_audit_log_user_roles; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_user_roles AFTER INSERT OR DELETE OR UPDATE ON public.user_roles FOR EACH ROW EXECUTE FUNCTION public.log_admin_change();

--
-- Name: client_errors cleanup_old_client_errors; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cleanup_old_client_errors AFTER INSERT ON public.client_errors FOR EACH STATEMENT EXECUTE FUNCTION public.cleanup_old_client_errors();

--
-- Name: coupons enforce_personal_coupon_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER enforce_personal_coupon_code BEFORE INSERT OR UPDATE ON public.coupons FOR EACH ROW EXECUTE FUNCTION public.enforce_personal_coupon_code();

--
-- Name: customer_aliases guard_customer_alias; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_customer_alias BEFORE INSERT OR UPDATE ON public.customer_aliases FOR EACH ROW EXECUTE FUNCTION public.guard_customer_alias();

--
-- Name: products products_stable_slug; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER products_stable_slug BEFORE INSERT OR UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.assign_product_slug();

--
-- Name: promotions set_promotions_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER set_promotions_updated_at BEFORE UPDATE ON public.promotions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: business_insights trg_validate_business_insight; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_business_insight BEFORE INSERT OR UPDATE ON public.business_insights FOR EACH ROW EXECUTE FUNCTION public.validate_business_insight();

--
-- Name: orders trg_validate_payment_status; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_payment_status BEFORE INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.validate_payment_status();

--
-- Name: faqs update_faqs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_faqs_updated_at BEFORE UPDATE ON public.faqs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: legal_pages update_legal_pages_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_legal_pages_updated_at BEFORE UPDATE ON public.legal_pages FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: products update_products_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: coupon_products coupon_products_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_products
    ADD CONSTRAINT coupon_products_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.coupons(id) ON DELETE CASCADE;

--
-- Name: coupon_usage coupon_usage_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_usage
    ADD CONSTRAINT coupon_usage_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.coupons(id) ON DELETE CASCADE;

--
-- Name: coupon_usage coupon_usage_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_usage
    ADD CONSTRAINT coupon_usage_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;

--
-- Name: customer_aliases customer_aliases_canonical_key_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_aliases
    ADD CONSTRAINT customer_aliases_canonical_key_fkey FOREIGN KEY (canonical_key) REFERENCES public.customer_profiles(canonical_key) ON DELETE CASCADE;

--
-- Name: order_payments order_payments_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_payments
    ADD CONSTRAINT order_payments_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;

--
-- Name: orders orders_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.coupons(id) ON DELETE SET NULL;

--
-- Name: product_variants product_variants_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT product_variants_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;

--
-- Name: products products_category_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_category_fk FOREIGN KEY (category) REFERENCES public.categories(value) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: promotion_products promotion_products_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.promotion_products
    ADD CONSTRAINT promotion_products_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;

--
-- Name: promotion_products promotion_products_promotion_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.promotion_products
    ADD CONSTRAINT promotion_products_promotion_id_fkey FOREIGN KEY (promotion_id) REFERENCES public.promotions(id) ON DELETE CASCADE;

--
-- Name: user_roles user_roles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

--
-- Name: categories Admin can delete categories; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete categories" ON public.categories FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupon_usage Admin can delete coupon usage; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete coupon usage" ON public.coupon_usage FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupon_products Admin can delete coupon_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete coupon_products" ON public.coupon_products FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupons Admin can delete coupons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete coupons" ON public.coupons FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: business_insights Admin can delete insights; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete insights" ON public.business_insights FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: contact_messages Admin can delete messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete messages" ON public.contact_messages FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: orders Admin can delete orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete orders" ON public.orders FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: products Admin can delete products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete products" ON public.products FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotion_products Admin can delete promotion_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete promotion_products" ON public.promotion_products FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotions Admin can delete promotions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete promotions" ON public.promotions FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: site_settings Admin can delete site settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete site settings" ON public.site_settings FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: product_variants Admin can delete variants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete variants" ON public.product_variants FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: zumbita_discount_requests Admin can delete zumbita requests; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can delete zumbita requests" ON public.zumbita_discount_requests FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: assistant_actions_log Admin can insert action log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert action log" ON public.assistant_actions_log FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: categories Admin can insert categories; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert categories" ON public.categories FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupon_products Admin can insert coupon_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert coupon_products" ON public.coupon_products FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupons Admin can insert coupons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert coupons" ON public.coupons FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: business_insights Admin can insert insights; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert insights" ON public.business_insights FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: contact_messages Admin can insert messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert messages" ON public.contact_messages FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: products Admin can insert products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert products" ON public.products FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotion_products Admin can insert promotion_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert promotion_products" ON public.promotion_products FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotions Admin can insert promotions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert promotions" ON public.promotions FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: advisor_run_log Admin can insert run log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert run log" ON public.advisor_run_log FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: site_settings Admin can insert site settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert site settings" ON public.site_settings FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: product_variants Admin can insert variants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can insert variants" ON public.product_variants FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: contact_messages Admin can read messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can read messages" ON public.contact_messages FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: categories Admin can update categories; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update categories" ON public.categories FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupon_products Admin can update coupon_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update coupon_products" ON public.coupon_products FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupons Admin can update coupons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update coupons" ON public.coupons FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: business_insights Admin can update insights; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update insights" ON public.business_insights FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: contact_messages Admin can update messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update messages" ON public.contact_messages FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: orders Admin can update orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update orders" ON public.orders FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: products Admin can update products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update products" ON public.products FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotion_products Admin can update promotion_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update promotion_products" ON public.promotion_products FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotions Admin can update promotions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update promotions" ON public.promotions FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: site_settings Admin can update site settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update site settings" ON public.site_settings FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: product_variants Admin can update variants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update variants" ON public.product_variants FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: zumbita_discount_requests Admin can update zumbita requests; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can update zumbita requests" ON public.zumbita_discount_requests FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: assistant_actions_log Admin can view action log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view action log" ON public.assistant_actions_log FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: products Admin can view all products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view all products" ON public.products FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupon_usage Admin can view coupon usage; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view coupon usage" ON public.coupon_usage FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupon_products Admin can view coupon_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view coupon_products" ON public.coupon_products FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: coupons Admin can view coupons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view coupons" ON public.coupons FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: business_insights Admin can view insights; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view insights" ON public.business_insights FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: orders Admin can view orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view orders" ON public.orders FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: promotions Admin can view promotions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view promotions" ON public.promotions FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: rate_limits Admin can view rate limits; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view rate limits" ON public.rate_limits FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: advisor_run_log Admin can view run log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view run log" ON public.advisor_run_log FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: zumbita_discount_requests Admin can view zumbita requests; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin can view zumbita requests" ON public.zumbita_discount_requests FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: contact_messages Admins can create messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can create messages" ON public.contact_messages FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: faqs Admins can delete FAQs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete FAQs" ON public.faqs FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: client_errors Admins can delete client errors; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete client errors" ON public.client_errors FOR DELETE TO authenticated USING (public.is_admin());

--
-- Name: instagram_posts Admins can delete instagram posts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete instagram posts" ON public.instagram_posts FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: legal_pages Admins can delete legal pages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete legal pages" ON public.legal_pages FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: order_payments Admins can delete order payments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete order payments" ON public.order_payments FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: faqs Admins can insert FAQs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can insert FAQs" ON public.faqs FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: instagram_posts Admins can insert instagram posts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can insert instagram posts" ON public.instagram_posts FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: legal_pages Admins can insert legal pages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can insert legal pages" ON public.legal_pages FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: order_payments Admins can insert order payments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can insert order payments" ON public.order_payments FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: orders Admins can insert orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can insert orders" ON public.orders FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: admin_audit_log Admins can read audit log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can read audit log" ON public.admin_audit_log FOR SELECT TO authenticated USING (public.is_admin());

--
-- Name: client_errors Admins can read client errors; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can read client errors" ON public.client_errors FOR SELECT TO authenticated USING (public.is_admin());

--
-- Name: coupon_usage Admins can record coupon usage; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can record coupon usage" ON public.coupon_usage FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: user_roles Admins can revoke admin roles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can revoke admin roles" ON public.user_roles FOR DELETE TO authenticated USING ((public.has_role(auth.uid(), 'admin'::public.app_role) AND (user_id <> auth.uid())));

--
-- Name: faqs Admins can update FAQs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can update FAQs" ON public.faqs FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: instagram_posts Admins can update instagram posts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can update instagram posts" ON public.instagram_posts FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: legal_pages Admins can update legal pages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can update legal pages" ON public.legal_pages FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: order_payments Admins can update order payments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can update order payments" ON public.order_payments FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role)) WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: order_payments Admins can view order payments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can view order payments" ON public.order_payments FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: price_change_log Admins can view price change log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can view price change log" ON public.price_change_log FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: blocked_dates Admins delete blocked dates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins delete blocked dates" ON public.blocked_dates FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: blocked_dates Admins insert blocked dates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins insert blocked dates" ON public.blocked_dates FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: customer_aliases Admins manage customer aliases; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins manage customer aliases" ON public.customer_aliases TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role)) WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: customer_profiles Admins manage customer profiles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins manage customer profiles" ON public.customer_profiles TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role)) WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: blocked_dates Admins update blocked dates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins update blocked dates" ON public.blocked_dates FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::text)) WITH CHECK (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: zumbita_discount_requests Anyone can submit a zumbita request; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can submit a zumbita request" ON public.zumbita_discount_requests FOR INSERT TO anon, authenticated WITH CHECK (((status = 'pending'::text) AND (verified_alumna = false) AND ((char_length(customer_name) >= 1) AND (char_length(customer_name) <= 100)) AND ((email IS NULL) OR (char_length(email) <= 255)) AND ((whatsapp IS NULL) OR (char_length(whatsapp) <= 40)) AND ((message IS NULL) OR (char_length(message) <= 1000))));

--
-- Name: site_settings Anyone can view site settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view site settings" ON public.site_settings FOR SELECT TO anon, authenticated USING (true);

--
-- Name: product_variants Authenticated can view all variants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Authenticated can view all variants" ON public.product_variants FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::text));

--
-- Name: faqs FAQs are viewable by everyone; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "FAQs are viewable by everyone" ON public.faqs FOR SELECT TO anon, authenticated USING (true);

--
-- Name: instagram_posts Instagram posts are viewable by everyone; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Instagram posts are viewable by everyone" ON public.instagram_posts FOR SELECT TO anon, authenticated USING (true);

--
-- Name: legal_pages Legal pages are viewable by everyone; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Legal pages are viewable by everyone" ON public.legal_pages FOR SELECT TO anon, authenticated USING (true);

--
-- Name: user_roles Only admins can delete roles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Only admins can delete roles" ON public.user_roles FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: user_roles Only admins can insert roles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Only admins can insert roles" ON public.user_roles FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: user_roles Only admins can update roles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Only admins can update roles" ON public.user_roles FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role)) WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));

--
-- Name: blocked_dates Public can read blocked dates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can read blocked dates" ON public.blocked_dates FOR SELECT TO anon, authenticated USING (true);

--
-- Name: products Public can view active products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can view active products" ON public.products FOR SELECT TO anon USING ((active = true));

--
-- Name: promotion_products Public can view promotion_products of active promotions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can view promotion_products of active promotions" ON public.promotion_products FOR SELECT TO anon, authenticated USING ((EXISTS ( SELECT 1
   FROM public.promotions p
  WHERE ((p.id = promotion_products.promotion_id) AND (p.is_active = true)))));

--
-- Name: product_variants Public can view variants of active products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can view variants of active products" ON public.product_variants FOR SELECT TO anon USING ((EXISTS ( SELECT 1
   FROM public.products
  WHERE ((products.id = product_variants.product_id) AND (products.active = true)))));

--
-- Name: categories Public can view visible categories; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public can view visible categories" ON public.categories FOR SELECT TO anon USING ((visible = true));

--
-- Name: categories Signed-in users can view categories; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Signed-in users can view categories" ON public.categories FOR SELECT TO authenticated USING (((visible = true) OR public.has_role(auth.uid(), 'admin'::text)));

--
-- Name: admin_audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: advisor_run_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.advisor_run_log ENABLE ROW LEVEL SECURITY;

--
-- Name: assistant_actions_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.assistant_actions_log ENABLE ROW LEVEL SECURITY;

--
-- Name: blocked_dates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.blocked_dates ENABLE ROW LEVEL SECURITY;

--
-- Name: business_insights; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.business_insights ENABLE ROW LEVEL SECURITY;

--
-- Name: categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

--
-- Name: client_errors; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.client_errors ENABLE ROW LEVEL SECURITY;

--
-- Name: contact_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: coupon_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coupon_products ENABLE ROW LEVEL SECURITY;

--
-- Name: coupon_usage; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coupon_usage ENABLE ROW LEVEL SECURITY;

--
-- Name: coupons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_aliases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_aliases ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: faqs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.faqs ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_posts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_posts ENABLE ROW LEVEL SECURITY;

--
-- Name: legal_pages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.legal_pages ENABLE ROW LEVEL SECURITY;

--
-- Name: order_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.order_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

--
-- Name: price_change_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_change_log ENABLE ROW LEVEL SECURITY;

--
-- Name: product_variants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;

--
-- Name: products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

--
-- Name: promotion_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.promotion_products ENABLE ROW LEVEL SECURITY;

--
-- Name: promotions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.promotions ENABLE ROW LEVEL SECURITY;

--
-- Name: rate_limits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: site_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: user_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: zumbita_discount_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.zumbita_discount_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;

--
-- Name: FUNCTION assign_product_slug(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.assign_product_slug() FROM PUBLIC;
GRANT ALL ON FUNCTION public.assign_product_slug() TO service_role;

--
-- Name: FUNCTION cleanup_old_client_errors(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cleanup_old_client_errors() FROM PUBLIC;
GRANT ALL ON FUNCTION public.cleanup_old_client_errors() TO service_role;

--
-- Name: FUNCTION cleanup_old_rate_limits(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cleanup_old_rate_limits() FROM PUBLIC;
GRANT ALL ON FUNCTION public.cleanup_old_rate_limits() TO service_role;

--
-- Name: FUNCTION consume_client_error_limit(ip_identifier text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.consume_client_error_limit(ip_identifier text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.consume_client_error_limit(ip_identifier text) TO service_role;

--
-- Name: FUNCTION enforce_personal_coupon_code(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_personal_coupon_code() TO anon;
GRANT ALL ON FUNCTION public.enforce_personal_coupon_code() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_personal_coupon_code() TO service_role;

--
-- Name: FUNCTION get_admin_users(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_admin_users() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_admin_users() TO authenticated;
GRANT ALL ON FUNCTION public.get_admin_users() TO service_role;

--
-- Name: FUNCTION guard_customer_alias(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.guard_customer_alias() TO anon;
GRANT ALL ON FUNCTION public.guard_customer_alias() TO authenticated;
GRANT ALL ON FUNCTION public.guard_customer_alias() TO service_role;

--
-- Name: FUNCTION has_role(_user_id uuid, _role text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_role(_user_id uuid, _role text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role text) TO authenticated;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role text) TO service_role;

--
-- Name: FUNCTION has_role(_user_id uuid, _role public.app_role); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO authenticated;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO service_role;

--
-- Name: FUNCTION is_admin(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_admin() TO authenticated;
GRANT ALL ON FUNCTION public.is_admin() TO service_role;

--
-- Name: FUNCTION is_date_full(_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_date_full(_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_date_full(_date date) TO anon;
GRANT ALL ON FUNCTION public.is_date_full(_date date) TO authenticated;
GRANT ALL ON FUNCTION public.is_date_full(_date date) TO service_role;

--
-- Name: FUNCTION log_admin_change(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.log_admin_change() TO anon;
GRANT ALL ON FUNCTION public.log_admin_change() TO authenticated;
GRANT ALL ON FUNCTION public.log_admin_change() TO service_role;

--
-- Name: FUNCTION merge_customer_profiles(main_key text, source_keys text[], main_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.merge_customer_profiles(main_key text, source_keys text[], main_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.merge_customer_profiles(main_key text, source_keys text[], main_name text) TO authenticated;
GRANT ALL ON FUNCTION public.merge_customer_profiles(main_key text, source_keys text[], main_name text) TO service_role;

--
-- Name: FUNCTION obtener_deuda_pedido(pedido_id_param uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.obtener_deuda_pedido(pedido_id_param uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.obtener_deuda_pedido(pedido_id_param uuid) TO service_role;

--
-- Name: FUNCTION redeem_coupon(_coupon_id uuid, _customer_id text, _order_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.redeem_coupon(_coupon_id uuid, _customer_id text, _order_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.redeem_coupon(_coupon_id uuid, _customer_id text, _order_id uuid) TO service_role;

--
-- Name: FUNCTION save_customer_profile(profile_key text, profile_name text, internal_flag boolean, wholesale_flag boolean, mobile_phone text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.save_customer_profile(profile_key text, profile_name text, internal_flag boolean, wholesale_flag boolean, mobile_phone text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.save_customer_profile(profile_key text, profile_name text, internal_flag boolean, wholesale_flag boolean, mobile_phone text) TO authenticated;
GRANT ALL ON FUNCTION public.save_customer_profile(profile_key text, profile_name text, internal_flag boolean, wholesale_flag boolean, mobile_phone text) TO service_role;

--
-- Name: FUNCTION undo_customer_merge(profile_key text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.undo_customer_merge(profile_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.undo_customer_merge(profile_key text) TO authenticated;
GRANT ALL ON FUNCTION public.undo_customer_merge(profile_key text) TO service_role;

--
-- Name: FUNCTION update_updated_at_column(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.update_updated_at_column() FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_updated_at_column() TO service_role;

--
-- Name: FUNCTION validate_business_insight(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_business_insight() FROM PUBLIC;
GRANT ALL ON FUNCTION public.validate_business_insight() TO service_role;

--
-- Name: FUNCTION validate_payment_status(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_payment_status() FROM PUBLIC;
GRANT ALL ON FUNCTION public.validate_payment_status() TO service_role;

--
-- Name: TABLE admin_audit_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.admin_audit_log TO service_role;
GRANT SELECT ON TABLE public.admin_audit_log TO authenticated;

--
-- Name: TABLE advisor_run_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.advisor_run_log TO authenticated;
GRANT ALL ON TABLE public.advisor_run_log TO service_role;

--
-- Name: TABLE assistant_actions_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.assistant_actions_log TO authenticated;
GRANT ALL ON TABLE public.assistant_actions_log TO service_role;

--
-- Name: TABLE blocked_dates; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.blocked_dates TO service_role;
GRANT SELECT ON TABLE public.blocked_dates TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.blocked_dates TO authenticated;

--
-- Name: TABLE business_insights; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.business_insights TO authenticated;
GRANT ALL ON TABLE public.business_insights TO service_role;

--
-- Name: TABLE categories; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.categories TO authenticated;
GRANT ALL ON TABLE public.categories TO service_role;
GRANT SELECT ON TABLE public.categories TO anon;

--
-- Name: TABLE client_errors; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.client_errors TO anon;
GRANT ALL ON TABLE public.client_errors TO authenticated;
GRANT ALL ON TABLE public.client_errors TO service_role;

--
-- Name: TABLE contact_messages; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.contact_messages TO authenticated;
GRANT ALL ON TABLE public.contact_messages TO service_role;

--
-- Name: TABLE coupon_products; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.coupon_products TO authenticated;
GRANT ALL ON TABLE public.coupon_products TO service_role;

--
-- Name: TABLE coupon_usage; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.coupon_usage TO authenticated;
GRANT ALL ON TABLE public.coupon_usage TO service_role;

--
-- Name: TABLE coupons; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.coupons TO authenticated;
GRANT ALL ON TABLE public.coupons TO service_role;

--
-- Name: TABLE customer_aliases; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.customer_aliases TO authenticated;
GRANT ALL ON TABLE public.customer_aliases TO service_role;

--
-- Name: TABLE customer_profiles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.customer_profiles TO authenticated;
GRANT ALL ON TABLE public.customer_profiles TO service_role;

--
-- Name: TABLE orders; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.orders TO authenticated;
GRANT ALL ON TABLE public.orders TO service_role;

--
-- Name: TABLE customer_summary; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.customer_summary TO anon;
GRANT ALL ON TABLE public.customer_summary TO authenticated;
GRANT ALL ON TABLE public.customer_summary TO service_role;

--
-- Name: TABLE daily_revenue; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.daily_revenue TO anon;
GRANT ALL ON TABLE public.daily_revenue TO authenticated;
GRANT ALL ON TABLE public.daily_revenue TO service_role;

--
-- Name: TABLE faqs; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.faqs TO authenticated;
GRANT ALL ON TABLE public.faqs TO service_role;
GRANT SELECT ON TABLE public.faqs TO anon;

--
-- Name: TABLE instagram_posts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.instagram_posts TO authenticated;
GRANT ALL ON TABLE public.instagram_posts TO service_role;
GRANT SELECT ON TABLE public.instagram_posts TO anon;

--
-- Name: TABLE legal_pages; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.legal_pages TO authenticated;
GRANT ALL ON TABLE public.legal_pages TO service_role;
GRANT SELECT ON TABLE public.legal_pages TO anon;

--
-- Name: TABLE order_payments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.order_payments TO authenticated;
GRANT ALL ON TABLE public.order_payments TO service_role;

--
-- Name: SEQUENCE order_payments_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.order_payments_id_seq TO anon;
GRANT ALL ON SEQUENCE public.order_payments_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.order_payments_id_seq TO service_role;

--
-- Name: TABLE price_change_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_change_log TO service_role;
GRANT SELECT ON TABLE public.price_change_log TO authenticated;

--
-- Name: TABLE product_performance; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.product_performance TO anon;
GRANT ALL ON TABLE public.product_performance TO authenticated;
GRANT ALL ON TABLE public.product_performance TO service_role;

--
-- Name: TABLE product_variants; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.product_variants TO authenticated;
GRANT ALL ON TABLE public.product_variants TO service_role;
GRANT SELECT ON TABLE public.product_variants TO anon;

--
-- Name: TABLE products; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.products TO authenticated;
GRANT ALL ON TABLE public.products TO service_role;
GRANT SELECT ON TABLE public.products TO anon;

--
-- Name: TABLE promotion_products; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.promotion_products TO authenticated;
GRANT ALL ON TABLE public.promotion_products TO service_role;
GRANT SELECT ON TABLE public.promotion_products TO anon;

--
-- Name: TABLE promotions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.promotions TO authenticated;
GRANT ALL ON TABLE public.promotions TO service_role;
GRANT SELECT ON TABLE public.promotions TO anon;

--
-- Name: TABLE rate_limits; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.rate_limits TO authenticated;
GRANT ALL ON TABLE public.rate_limits TO service_role;

--
-- Name: TABLE site_settings; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.site_settings TO authenticated;
GRANT ALL ON TABLE public.site_settings TO service_role;
GRANT SELECT ON TABLE public.site_settings TO anon;

--
-- Name: TABLE user_roles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;

--
-- Name: TABLE vista_deuda_pedidos; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vista_deuda_pedidos TO anon;
GRANT ALL ON TABLE public.vista_deuda_pedidos TO authenticated;
GRANT ALL ON TABLE public.vista_deuda_pedidos TO service_role;

--
-- Name: TABLE vista_estadisticas_cobranza; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vista_estadisticas_cobranza TO anon;
GRANT ALL ON TABLE public.vista_estadisticas_cobranza TO authenticated;
GRANT ALL ON TABLE public.vista_estadisticas_cobranza TO service_role;

--
-- Name: TABLE zumbita_discount_requests; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.zumbita_discount_requests TO authenticated;
GRANT ALL ON TABLE public.zumbita_discount_requests TO service_role;
GRANT INSERT ON TABLE public.zumbita_discount_requests TO anon;

--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;

--
-- PostgreSQL database dump complete
--

