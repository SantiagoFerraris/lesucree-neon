# Le Sucrée — spike Cloudflare Pages + Workers + Neon

Copia de `lesucree` para probar si el **catálogo público** y la **creación de pedidos** funcionan sin Supabase.
El README del proyecto original quedó en `README.original.md`. No es producción ni reemplaza nada.

## Qué hay
| Ruta | Qué es |
|---|---|
| `api/` | Worker (Hono + driver HTTP de Neon). Endpoints: `GET /api/products?category=`, `/api/products/:slug`, `/api/variants`, `/api/categories`, `/api/promotions/active`, `POST /api/orders` |
| `api/src/pricing.ts`, `orders.ts` | Reglas de create-order portadas sin cambiar (precios, variantes, promos sin acumular, cupones, Zumbita, fecha mínima, cupo diario, rate limit) |
| `db/schema.sql`, `functions.sql`, `seed.sql` | Esquema mínimo (14 tablas), funciones SQL y datos ficticios |
| `src/lib/api.ts` | Capa de datos del front. Con `VITE_API_URL` definido, Catálogo, Detalle, Categorías, Promos y Pedido usan el Worker; sin ella, todo sigue en Supabase |

Todo lo demás (admin, auth, storage de imágenes, contacto, Zumbita, sitemap, sync de precios, realtime) **sigue apuntando a Supabase y no funciona sin él**.

## Correr local (sin Neon ni Cloudflare)
```bash
cd api && npm install
npm test                 # 15 tests contra Postgres real en memoria (PGlite)
npm run dev              # API en http://127.0.0.1:8787 con seed
# en otra terminal, en la raíz:
echo 'VITE_API_URL="http://127.0.0.1:8787"' >> .env.local   # más las VITE_SUPABASE_* del .env.example
npm install && npm run dev
```
(CORS local: `ALLOWED_ORIGIN=http://127.0.0.1:8080 npm run dev` en `api/` si el front corre en otro origen no listado.)

## Desplegar gratis
1. **Neon**: crear proyecto Free, región más cercana a Rosario que el plan permita (`aws-sa-east-1` São Paulo si aparece). Copiar el connection string.
2. Cargar la base: `psql "$DATABASE_URL" -f db/schema.sql -f db/functions.sql -f db/seed.sql` (el seed es opcional; para datos reales ver abajo).
3. **Worker**: `cd api && npx wrangler login && npx wrangler secret put DATABASE_URL` (pegar el string) `&& npx wrangler deploy`. Anotar la URL `https://lesucree-api.<subdominio>.workers.dev`.
4. **Pages**: Cloudflare → Workers & Pages → Create → conectar este repo. Build: `npm run build`, output `dist`. Variables: `VITE_API_URL` (URL del Worker) y las `VITE_SUPABASE_*` (el resto del sitio las sigue usando). Nota: `package.json` usa `xlsx` desde `cdn.sheetjs.com`; el build de Pages tiene salida a internet, debería andar.
5. Si el front sale por un dominio propio, agregarlo: `wrangler secret put ALLOWED_ORIGIN` (los `*.pages.dev` ya están permitidos).
6. **Medir**: `API=https://lesucree-api.<...>.workers.dev N=8 npm run bench` (en `api/`). Crea pedidos de prueba (`bench…@example.com`): borrarlos luego.

## Datos reales desde Supabase
Solo las tablas del esquema, sin RLS ni roles:
```bash
pg_dump "$SUPABASE_DB_URL" --data-only --no-owner --column-inserts \
  -t public.products -t public.product_variants -t public.categories -t public.site_settings \
  -t public.blocked_dates -t public.promotions -t public.promotion_products \
  -t public.coupons -t public.coupon_products -t public.zumbita_discount_requests > db/dump.sql
```
Si `orders` tiene datos reales también hace falta (`-t public.orders -t public.coupon_usage`) para que el cupo diario y los cupos de cupones den igual. Hay que revisar que las columnas del dump existan en `schema.sql` (el esquema omite columnas de tablas no migradas).

## Diferencias con la función original (revisar)
- Los intentos de pedido se registran en `rate_limits` solo si pasan fecha bloqueada/cupo diario/límite (heredado de `create_order_prefetch`); antes se registraban siempre.
- Fechas de promos se comparan como instantes, no como strings ISO.
- Notificación por email (Resend): **no portada** (log y TODO en `api/src/app.ts`).
- Sin RLS: la base solo la toca el Worker; el connection string es secreto.
