# Le Sucrée en Cloudflare + Neon (staging)

Copia de `lesucree` que corre **sin Supabase**: front en Cloudflare Pages, API en un Worker, base en Neon, imágenes en Neon (o R2, opcional).
No toca el dominio ni la producción actual. README original: `docs/README.supabase-original.md`. Plan completo: ver `docs/`.

## Cómo está armado
| Pieza | Dónde | Qué hace |
|---|---|---|
| Front (React/Vite) | Cloudflare Pages | El sitio. Casi igual al original: `VITE_SUPABASE_URL` apunta al Worker |
| `api/` | Cloudflare Worker | Habla el mismo protocolo que Supabase (datos, login, imágenes, funciones). Los permisos los siguen aplicando las políticas RLS originales de la base |
| `db/neon/` | Neon (Postgres) | `00_compat` → `01_schema` → `02_create_order` (+ `seed.sql` de prueba) |
| Imágenes | Neon (tabla `storage_objects`) | Sin bucket; R2 opcional |
| `functions/` | Pages Functions | `sitemap.xml` y la vista previa (og) por producto |

## Publicar en pages.dev, paso a paso (≈ 30 min)
Leyenda: 🖱️ con clics en el navegador · ⌨️ con comandos en una terminal. Lo único que necesita terminal es el Worker (pasos 3 y 4).

### 1. 🖱️ Base de datos en Neon
1. Entrá a https://console.neon.tech → tu proyecto → **Branches** → **Create branch** con nombre `staging` (a partir de `production`, o vacía).
2. En **SQL Editor** (rama `staging`), pegá y ejecutá **de a uno y en este orden** el contenido de estos archivos de `db/neon/` (abrilos en GitHub, botón *Raw*, copiar todo):
   `00_compat.sql` → `01_schema.sql` → `02_create_order.sql` → `04_images.sql` → `../seed.sql` (datos ficticios de prueba).
   Si la rama tenía tablas del spike anterior, usá una rama nueva y vacía.
3. Para tener un usuario administrador: abrí `03_admin_staging.sql`, cambiá el email y la contraseña por los tuyos (contraseña de 12+ caracteres) y ejecutalo.
4. **Connection details** → copiá el *connection string* (con `?sslmode=require`). Guardalo en un lugar privado: se usa en el paso 4. **No lo pegues en el chat.**

### 2. Imágenes
Nada que crear: sin R2, las imágenes se guardan en Neon (tabla `storage_objects`, creada por `04_images.sql`). Si más adelante querés R2, descomentá el bloque `[[r2_buckets]]` de `api/wrangler.toml`.

### 3. ⌨️ Worker (la API)
Necesitás Node 22 (https://nodejs.org). En una terminal:
```bash
git clone https://github.com/SantiagoFerraris/lesucree-neon.git
cd lesucree-neon/api
npm ci
npx wrangler login          # abre el navegador, autorizá
npx wrangler deploy         # crea el Worker; anotá la URL https://lesucree-api.<algo>.workers.dev
```
### 4. ⌨️ Secretos del Worker (los pide uno por uno; pegás el valor y Enter, no queda en pantalla)
```bash
npx wrangler secret put DATABASE_URL            # el connection string de Neon (paso 1.4)
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"   # imprime un valor al azar
npx wrangler secret put JWT_SECRET              # pegá ese valor al azar
npx wrangler secret put RESEND_API_KEY          # opcional: sin esto no se mandan mails (se registran en el log)
npx wrangler secret put ORDER_NOTIFICATION_EMAIL   # opcional: mail que recibe avisos de pedidos y mensajes
npx wrangler secret put GOOGLE_SHEET_CSV_URL    # opcional: URL CSV de la planilla de precios
```
Probá: abrí `https://lesucree-api.<algo>.workers.dev/rest/v1/products?select=name` → debe mostrar los productos de prueba.

### 5. 🖱️ Front en Cloudflare Pages
Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → elegí `lesucree-neon`.
- **Project name:** `lesucree-staging` (importante: el nombre debe empezar con `lesucree`; la API solo acepta pedidos desde esos `*.pages.dev`).
- **Production branch:** `main`.
- **Build command:** `npm run build` — **Output directory:** `dist`.
- **Environment variables** (Production):
  | Variable | Valor |
  |---|---|
  | `NODE_VERSION` | `22` |
  | `VITE_SUPABASE_URL` | la URL del Worker (paso 3), sin barra final |
  | `VITE_SUPABASE_PUBLISHABLE_KEY` | `anon` |
  | `API_URL` | la misma URL del Worker (la usan las Pages Functions) |
  | `SITE_URL` | `https://lesucree-staging.pages.dev` (o la URL que te asigne) |
→ **Save and Deploy**. Cuando termine, entrá a `https://lesucree-staging.pages.dev`.

### 6. ⌨️ Que el Worker conozca el front
Editá `api/wrangler.toml`: en `[vars]` poné `SITE_URL = "https://lesucree-staging.pages.dev"` (y `ALLOWED_ORIGIN` si tu URL no empieza con `lesucree`), luego `npx wrangler deploy` otra vez.

### 7. Qué probar
Catálogo y producto · armar un pedido (con y sin cupón `DULCE10`) · formulario de contacto · `/sitemap.xml` · `/admin` con el usuario del paso 1.3: pedidos, productos (subir una imagen), promociones, configuración · "¿Olvidaste tu contraseña?" (necesita `RESEND_API_KEY`).

## Variables y secretos (resumen)
**Worker (secretos):** `DATABASE_URL`, `JWT_SECRET`; opcionales `RESEND_API_KEY`, `ORDER_NOTIFICATION_EMAIL`, `GOOGLE_SHEET_CSV_URL`. **Worker (vars en wrangler.toml):** `SITE_URL`, `ALLOWED_ORIGIN`, `MAIL_FROM`. **Pages:** `NODE_VERSION`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `API_URL`, `SITE_URL`.

## Desarrollo local
```bash
cd api && npm ci && npm test      # 23 tests contra Postgres real en memoria (RLS, auth, storage, funciones)
npm run dev                       # API local con datos de prueba en http://127.0.0.1:8787
```
