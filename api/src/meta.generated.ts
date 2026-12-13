// GENERADO por db/neon/tools/regen-schema.mjs. No editar.
export const META = {
 "tables": {
  "admin_audit_log": "r",
  "advisor_run_log": "r",
  "assistant_actions_log": "r",
  "blocked_dates": "r",
  "business_insights": "r",
  "categories": "r",
  "client_errors": "r",
  "contact_messages": "r",
  "coupon_products": "r",
  "coupon_usage": "r",
  "coupons": "r",
  "customer_aliases": "r",
  "customer_profiles": "r",
  "customer_summary": "v",
  "daily_revenue": "v",
  "faqs": "r",
  "instagram_posts": "r",
  "legal_pages": "r",
  "order_payments": "r",
  "orders": "r",
  "price_change_log": "r",
  "product_performance": "v",
  "product_variants": "r",
  "products": "r",
  "promotion_products": "r",
  "promotions": "r",
  "rate_limits": "r",
  "site_settings": "r",
  "user_roles": "r",
  "vista_deuda_pedidos": "v",
  "vista_estadisticas_cobranza": "v",
  "zumbita_discount_requests": "r"
 },
 "pk": {
  "admin_audit_log": [
   "id"
  ],
  "advisor_run_log": [
   "id"
  ],
  "assistant_actions_log": [
   "id"
  ],
  "blocked_dates": [
   "id"
  ],
  "business_insights": [
   "id"
  ],
  "categories": [
   "id"
  ],
  "client_errors": [
   "id"
  ],
  "contact_messages": [
   "id"
  ],
  "coupon_products": [
   "id"
  ],
  "coupon_usage": [
   "id"
  ],
  "coupons": [
   "id"
  ],
  "customer_aliases": [
   "id"
  ],
  "customer_profiles": [
   "id"
  ],
  "faqs": [
   "id"
  ],
  "instagram_posts": [
   "id"
  ],
  "legal_pages": [
   "id"
  ],
  "order_payments": [
   "id"
  ],
  "orders": [
   "id"
  ],
  "price_change_log": [
   "id"
  ],
  "product_variants": [
   "id"
  ],
  "products": [
   "id"
  ],
  "promotion_products": [
   "id"
  ],
  "promotions": [
   "id"
  ],
  "rate_limits": [
   "id"
  ],
  "site_settings": [
   "id"
  ],
  "user_roles": [
   "id"
  ],
  "zumbita_discount_requests": [
   "id"
  ]
 },
 "fks": [
  {
   "table": "products",
   "col": "category",
   "refTable": "categories",
   "refCol": "value"
  },
  {
   "table": "user_roles",
   "col": "user_id",
   "refTable": "users",
   "refCol": "id"
  },
  {
   "table": "product_variants",
   "col": "product_id",
   "refTable": "products",
   "refCol": "id"
  },
  {
   "table": "orders",
   "col": "coupon_id",
   "refTable": "coupons",
   "refCol": "id"
  },
  {
   "table": "promotion_products",
   "col": "product_id",
   "refTable": "products",
   "refCol": "id"
  },
  {
   "table": "promotion_products",
   "col": "promotion_id",
   "refTable": "promotions",
   "refCol": "id"
  },
  {
   "table": "coupon_usage",
   "col": "coupon_id",
   "refTable": "coupons",
   "refCol": "id"
  },
  {
   "table": "coupon_usage",
   "col": "order_id",
   "refTable": "orders",
   "refCol": "id"
  },
  {
   "table": "coupon_products",
   "col": "coupon_id",
   "refTable": "coupons",
   "refCol": "id"
  },
  {
   "table": "order_payments",
   "col": "order_id",
   "refTable": "orders",
   "refCol": "id"
  },
  {
   "table": "customer_aliases",
   "col": "canonical_key",
   "refTable": "customer_profiles",
   "refCol": "canonical_key"
  }
 ],
 "functions": [
  "cleanup_old_rate_limits",
  "consume_client_error_limit",
  "get_admin_users",
  "has_role",
  "is_admin",
  "is_date_full",
  "merge_customer_profiles",
  "obtener_deuda_pedido",
  "redeem_coupon",
  "save_customer_profile",
  "undo_customer_merge"
 ]
} as const;
