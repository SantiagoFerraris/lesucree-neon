import type { Db } from './db';

// numeric -> float8 en SQL: PostgREST devolvía number, y el driver devuelve string para numeric.
const PRODUCT_LIST_COLS = `id, name, description, price::float8 AS price, category, image_url, featured, active, status,
  is_customizable, sort_order, visible_from, visible_until, urgency_message, slug`;
const PRODUCT_ALL_COLS = `id, name, description, price::float8 AS price, category, image_url, featured, active, status,
  is_customizable, sort_order, global_sort_order, visible_from, visible_until, urgency_message, last_price_sync, slug,
  created_at, updated_at`;
// Misma visibilidad pública que Catalogo.tsx / ProductoDetalle.tsx
const VISIBLE = `active = true AND status <> 'oculto'
  AND (visible_from IS NULL OR visible_from <= now()) AND (visible_until IS NULL OR visible_until >= now())`;

export function listProducts(db: Db, category: string | null) {
  const all = !category || category === 'todos';
  return db.query(
    `SELECT ${PRODUCT_LIST_COLS} FROM products
     WHERE ${VISIBLE} ${all ? '' : 'AND category = $1'}
     ORDER BY ${all ? 'global_sort_order' : 'sort_order'} ASC NULLS LAST, created_at ASC LIMIT 200`,
    all ? [] : [category],
  );
}

export function listVariants(db: Db) {
  return db.query(`SELECT id, product_id, label, price::float8 AS price, sort_order FROM product_variants ORDER BY sort_order`);
}

export async function productBySlug(db: Db, slug: string) {
  const [product] = await db.query<{ id: string }>(`SELECT ${PRODUCT_ALL_COLS} FROM products WHERE slug = $1 AND ${VISIBLE}`, [slug]);
  if (!product) return null;
  const variants = await db.query(
    `SELECT id, product_id, label, price::float8 AS price, sort_order, created_at FROM product_variants WHERE product_id = $1::uuid ORDER BY sort_order`,
    [product.id],
  );
  return { product, variants };
}

export function listCategories(db: Db, onlyVisible: boolean) {
  return db.query(`SELECT * FROM categories ${onlyVisible ? 'WHERE visible = true' : ''} ORDER BY sort_order`);
}

export function activePromotions(db: Db) {
  return db.query(
    `SELECT p.id, p.title, p.banner_text, p.discount_type, p.discount_value::float8 AS discount_value,
            p.show_discount_badge, p.custom_badge_text,
            COALESCE((SELECT json_agg(json_build_object('product_id', pp.product_id))
                      FROM promotion_products pp WHERE pp.promotion_id = p.id), '[]'::json) AS promotion_products
     FROM promotions p
     WHERE p.is_active = true AND p.start_date <= now() AND p.end_date >= now()`,
  );
}
