-- Esquema mínimo para el spike (catálogo público + creación de pedidos).
-- Derivado de supabase/migrations del repo original, SIN auth.*, storage.*, RLS ni roles de Supabase.
-- El acceso lo controla la API (Worker), que es el único cliente de la base.
-- Las demás tablas (admin, clientes, mensajes, etc.) NO están: ver README, sección "Qué falta".
-- gen_random_uuid() es nativo desde Postgres 13 (Neon y PGlite lo tienen).

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  price numeric NOT NULL,
  category text NOT NULL,
  image_url text,
  featured boolean DEFAULT false,
  active boolean DEFAULT true,
  status text NOT NULL DEFAULT 'activo' CHECK (status IN ('activo','agotado','temporada','proximamente','oculto')),
  is_customizable boolean DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  global_sort_order integer,
  visible_from timestamptz,
  visible_until timestamptz,
  urgency_message text,
  last_price_sync timestamptz,
  slug text UNIQUE,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
CREATE INDEX products_category_sort ON products (category, sort_order);

-- Slug estable (igual que 20261107174400_add_stable_product_slugs.sql)
CREATE FUNCTION assign_product_slug() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE base_slug text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.slug IS NOT NULL THEN NEW.slug := OLD.slug; RETURN NEW; END IF;
  IF NEW.slug IS NOT NULL THEN RETURN NEW; END IF;
  base_slug := trim(both '-' from regexp_replace(lower(translate(NEW.name, 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')), '[^a-z0-9]+', '-', 'g'));
  IF base_slug = '' OR base_slug IS NULL THEN base_slug := 'producto'; END IF;
  NEW.slug := base_slug || '-' || NEW.id::text;
  RETURN NEW;
END $fn$;
CREATE TRIGGER products_stable_slug BEFORE INSERT OR UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION assign_product_slug();

CREATE TABLE product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label text NOT NULL,
  price numeric NOT NULL,
  sort_order integer DEFAULT 0,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT unique_variant_per_product UNIQUE (product_id, label)
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  value text UNIQUE NOT NULL,
  label text NOT NULL,
  sort_order integer DEFAULT 0,
  visible boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE site_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text UNIQUE NOT NULL,
  value text,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE blocked_dates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date NOT NULL UNIQUE,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  title text,
  banner_text text,
  description text,
  internal_notes text,
  day_of_week integer CHECK (day_of_week BETWEEN 0 AND 6),
  discount_type text NOT NULL DEFAULT 'percentage',
  discount_value numeric,
  show_discount_badge boolean NOT NULL DEFAULT true,
  custom_badge_text text,
  is_active boolean NOT NULL DEFAULT false,
  start_date timestamptz,
  end_date timestamptz,
  product_ids uuid[] DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
CREATE INDEX idx_promotions_dates ON promotions (start_date, end_date);

CREATE TABLE promotion_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promotion_id uuid NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (promotion_id, product_id)
);

CREATE TABLE zumbita_discount_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name text NOT NULL,
  email text,
  whatsapp text,
  message text,
  is_zumbita_student boolean NOT NULL DEFAULT false,
  verified_alumna boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','disabled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  discount_type text NOT NULL DEFAULT 'percentage' CHECK (discount_type IN ('percentage','fixed')),
  discount_value numeric NOT NULL,
  expiration_date timestamptz,
  max_uses integer,
  minimum_purchase_amount numeric NOT NULL DEFAULT 0,
  single_use boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  zumbita_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE coupon_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id uuid NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (coupon_id, product_id)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  customer_email text,
  desired_date date NOT NULL,
  preferred_time text NOT NULL,
  notes text,
  gift_message text,
  items jsonb NOT NULL,
  subtotal numeric,
  coupon_id uuid,
  discount_amount numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL CONSTRAINT orders_total_positive CHECK (total >= 0),
  status text NOT NULL DEFAULT 'pending',
  payment_status text DEFAULT 'pendiente',
  fulfillment_status text NOT NULL DEFAULT 'pendiente'
    CHECK (fulfillment_status IN ('pendiente','confirmado','en_preparacion','listo','retirado','cancelado')),
  deposit_percentage numeric,
  deposit_amount numeric,
  is_deposit_confirmed boolean DEFAULT false,
  remaining_balance numeric,
  last_payment_date timestamptz,
  balance_paid_at timestamptz,
  notified_at timestamptz,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX orders_desired_date ON orders (desired_date);

CREATE TABLE coupon_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id uuid NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  customer_id text,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coupon_usage_coupon ON coupon_usage (coupon_id);

CREATE TABLE rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL,
  action_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rate_limits_lookup ON rate_limits (identifier, action_type, created_at);
