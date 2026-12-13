# Migración de datos Supabase → Neon + R2

Todo corre en **tu máquina** (Node 22), solo lee el origen por HTTPS y por defecto es **ensayo**: no escribe nada hasta que agregás `--apply`.
Las claves van en variables de entorno de tu terminal (no en el chat, no en el repo).

## Preparación (una vez)
```bash
cd api && npm ci
export SUPABASE_URL="https://<ref>.supabase.co"
export SUPABASE_ANON_KEY="<clave pública del front>"
# Con UNA de estas dos formas de leer el origen:
export SUPABASE_ADMIN_EMAIL="..." SUPABASE_ADMIN_PASSWORD="..."   # un admin del sitio (alcanza: las políticas le dan lectura)
# export SUPABASE_SERVICE_ROLE_KEY="..."                           # si la tenés
export NEON_DATABASE_URL="postgres://...neon.tech/neondb?sslmode=require"   # la rama de DESTINO (staging o la de producción nueva)
export R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=lesucree-images   # R2 → Manage API tokens (permiso Object Read & Write)
```
El destino debe tener ya `00_compat`, `01_schema` y `02_create_order` (sin `seed.sql`).

## Orden
1. **Chequeo de esquema vivo** (detecta lo que las migraciones del repo no tienen: funciones, triggers, columnas creadas a mano en Lovable):
   `npm run migrate -- schema-check` imprime una consulta; pegala en el SQL Editor de Supabase, guardá el resultado como `live.json` y corré `npm run migrate -- schema-check --live live.json`. Todo lo que aparezca en `soloEnViva` hay que revisarlo conmigo antes de seguir (ya sabemos de `actualizar_estado_pago`).
2. **Ensayo de datos:** `npm run migrate -- data` → tabla con filas por tabla, columnas ignoradas y avisos. Una tabla en 0 que debería tener datos significa que el admin no puede leerla: usar la service key.
3. **Aplicar datos:** `npm run migrate -- data --apply` (en destino vacío; con `--truncate` reemplaza). Apaga los triggers solo durante la carga (no se reescribe `updated_at`, no se duplica la auditoría, no cambian los slugs), copia los admins con su mismo UUID **sin contraseña** y ajusta las secuencias.
4. **Imágenes:** `npm run migrate -- storage` (ensayo: cuenta objetos y MB) y luego `--apply`: copia a R2 (`<bucket>/<ruta>`) y genera las variantes WebP (400/600/800; hero 640/1000/1400). Omite lo que no sea JPG/PNG/WebP o pese más de 5 MB y lo lista.
5. **Reescribir URLs de imágenes en la base:** `npm run migrate -- urls --old https://<ref>.supabase.co --new https://<worker>.workers.dev` (ensayo) y `--apply`. Cubre `products.image_url`, `instagram_posts`, `hero_slides` y cualquier otra columna.
6. **Verificar:** `npm run migrate -- verify` compara por tabla el conjunto de claves (faltan/sobran) y las sumas de `orders.total`, `products.price` y `product_variants.price`. Sale con código 2 si algo no coincide.
7. **Admins:** entran con "¿Olvidaste tu contraseña?" (hace falta `RESEND_API_KEY` en el Worker) o los invitás de nuevo desde Configuración. Supabase no expone los hashes de contraseña por API.

## Qué NO se migra (a propósito)
`rate_limits` (efímera), sesiones activas, usuarios no admin de auth (no hay clientes con cuenta), el historial de `auth` de Supabase.

## Probado
Tests automáticos (`api/test/migrate.test.ts`) con un origen y un destino Postgres reales: ensayo sin escritura, copia con ids y `updated_at` idénticos, sin triggers, segunda corrida sin duplicar, `verify` detecta una fila faltante, variantes WebP, reescritura de URLs. **No probado contra tu Supabase real**: eso es lo primero que se ve en el ensayo.
