# Plan de corte y vuelta atrás

Convención: **[V]** verificado en código/tests, **[S]** supuesto a confirmar. Nada de esto se ejecuta sin tu OK. Hoy el dominio apunta a Vercel y la base está en Supabase (Oregon): ambos quedan intactos hasta el último paso.

## Antes del día del corte (cada punto es una condición para seguir)
1. Staging en `pages.dev` andando con una **copia real** de los datos (guía en README + `docs/migracion-de-datos.md`), `verify` en verde y `schema-check` sin diferencias sin explicar.
2. Medición de tiempos de pedido en staging (`API=<worker> N=8 node api/dev/bench.mjs`) y de CPU del Worker (panel de Cloudflare → Workers → Metrics; mirar "CPU time" p99 contra el límite de 10 ms de Workers Free). Si el p99 de `sync-prices-from-sheet` o de las lecturas grandes del admin lo supera, se resuelve antes (ver riesgos). [S]
3. Ensayo completo y cronometrado del copiado (datos + imágenes + URLs) **dos veces** en una rama descartable de Neon.
4. Resend: dominio verificado y `MAIL_FROM`; probar pedido, contacto y recuperación de contraseña.
5. Dominio: decidir dónde queda el DNS. Para apuntar `lesucreepasteleria.com.ar` a Cloudflare Pages hay que tener la zona en Cloudflare (cambiar nameservers) o usar un CNAME si el proveedor lo permite en el apex. [S: depende del registrador actual]. 24 h antes, bajar el TTL del DNS a 300 s.
6. Neon Free: 100 CU-h/mes. Con caché en el borde de las lecturas públicas (60 s) y polling del admin solo con la pestaña visible, el consumo esperado es bajo, pero se mide una semana en staging (Neon → Monitoring). Si se acerca al tope, subir a plan pago o bajar el polling. [V límites del plan en `plan-cloudflare-neon.md`]

## Antes de cortar: volver `SITE_URL` al dominio real
`api/wrangler.toml` quedó con `SITE_URL = "https://lesucree-staging.pages.dev"` para el staging. Al cortar hay que volver a `https://lesucreepasteleria.com.ar` y redesplegar el Worker (afecta links en mails).

## Día del corte (horario de baja demanda; ventana esperada 20–30 min [S])
| Min | Paso |
|---|---|
| 0 | Aviso en redes/WhatsApp: "pedidos por unos minutos solo por mensaje". |
| 0 | **Sync final** con la tienda vieja todavía abierta: `migrate -- data --apply --truncate`, `storage --apply`, `urls --apply`, `verify` en verde. |
| ~10 | En Cloudflare Pages del proyecto de producción: Custom domains → agregar `lesucreepasteleria.com.ar` y `www`. Cambiar DNS. Actualizar `SITE_URL`/`ALLOWED_ORIGIN` del Worker y `wrangler deploy`. |
| ~15 | Pruebas de humo: catálogo, un pedido real con cupón, contacto, login admin (los admins entran por "olvidé mi contraseña" la primera vez), subir una imagen, `/sitemap.xml`. |
| ~20 | **Barrido de rezagados**: pedidos y mensajes que entraron al sistema viejo durante el cambio de DNS: `migrate -- data --apply --merge --tables orders,order_payments,coupon_usage,contact_messages,customer_profiles,customer_aliases` (agrega solo lo que falta, idempotente). Repetirlo a las 2 h y a las 24 h. |
| ~25 | Avisar que la tienda está normal. Registrar la hora del corte. |

Sin congelar escrituras, el único riesgo es un pedido en el instante exacto del cambio de DNS (por la caché de resolución, algunos visitantes siguen unos minutos en el sitio viejo): el barrido `--merge` los trae. **Un pedido que entra en el viejo después del último barrido no se pierde, queda en Supabase** y se puede copiar a mano.

## Vuelta atrás
- **Durante las primeras horas:** devolver el DNS a Vercel (TTL de 300 s → minutos). Supabase sigue ahí con todos los datos hasta el corte. Pedidos que entraron en Neon en ese lapso: se exportan con `verify`/consulta SQL y se cargan a mano (son pocos) o se invierte el sentido del script (misma herramienta, origen y destino cambiados) [S: requiere adaptar `source.ts` para leer del Worker; es una API compatible, así que funciona sin cambios con `SUPABASE_URL` apuntando al Worker].
- **Mantener Supabase y Vercel intactos y sin pausar 30 días.** Supabase Free se pausa tras 7 días de inactividad: hay que mantenerlo activo (una consulta semanal) o convertirlo a solo-lectura. Recién después de 30 días estables se da de baja.
- **Si falla solo una parte** (p. ej. mails): se corrige en el Worker sin tocar DNS; el front no cambia.

## Riesgos abiertos (honestos)
- **CPU 10 ms en Workers Free [S, sin medir]:** lecturas de miles de pedidos del admin y `sync-prices-from-sheet` son lo más pesado. Mitigaciones: paginado (ya usado por `fetchAll`), parsear la planilla en el navegador, o pasar a Workers Paid (US$5/mes) solo si hace falta.
- **Esquema vivo vs migraciones del repo:** hay objetos que no están en el repo (ver `schema-check`). Hasta correrlo contra la base real, `order_payments`, vistas de deuda y el trigger de estado de pago son una reconstrucción mía.
- **Sesiones sin estado:** cerrar sesión no revoca el token (dura 1 h). Aceptable para un admin de 1–3 personas; si no, se agrega una versión de token en `auth.users`.
- **Cold start de Neon (suspende a los 5 min):** el primer pedido tras un rato quieto puede tardar más; el catálogo sale de la caché del borde. Se mide en el bench.
- **R2 `r2.dev` público no es para producción:** las imágenes se sirven por el Worker (cuenta como requests, 100.000/día en Free). Si el tráfico crece, conectar un dominio propio al bucket (`img.lesucreepasteleria.com.ar`) y `VITE_STORAGE_PUBLIC_URL` (pendiente de implementar si hace falta).
