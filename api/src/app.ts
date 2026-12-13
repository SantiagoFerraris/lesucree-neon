import { Hono } from 'hono';
import { corsFor } from './cors';
import type { Db } from './db';
import type { Env, FnCtx, FnHandler } from './fns/types';
import adminLoginGuard from './fns/adminLoginGuard';
import createContactMessage from './fns/createContactMessage';
import createZumbitaRequest from './fns/createZumbitaRequest';
import inviteAdmin from './fns/inviteAdmin';
import logClientError from './fns/logClientError';
import sendOrderNotification from './fns/sendOrderNotification';
import sitemap from './fns/sitemap';
import syncPrices from './fns/syncPrices';
import validateCoupon from './fns/validateCoupon';
import { handleAuth, userFromBearer } from './gotrue';
import { createOrder, OrderSchema } from './orders';
import { OrderError } from './pricing';
import { ANON, errorResponse, handleRest, type Principal } from './rest';
import { serviceClient } from './service';
import { handleStorage } from './storage';

export type Bindings = Env;

/** Funciones públicas portadas de supabase/functions (las send-* son internas y no tienen ruta). */
const FUNCTIONS: Record<string, FnHandler> = {
  'validate-coupon': validateCoupon,
  'create-contact-message': createContactMessage,
  'create-zumbita-request': createZumbitaRequest,
  'log-client-error': logClientError,
  'admin-login-guard': adminLoginGuard,
  'invite-admin': inviteAdmin,
  'sync-prices-from-sheet': syncPrices,
  sitemap,
};

// Tablas de lectura pública: GET anónimo cacheable en el borde (ahorra horas de cómputo de Neon y evita despertarlo).
const PUBLIC_CACHEABLE = new Set(['products', 'product_variants', 'categories', 'site_settings', 'faqs', 'legal_pages', 'instagram_posts', 'promotions', 'promotion_products', 'blocked_dates']);
const EDGE_TTL = 60;

const clientIp = (req: Request) => req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

/** `getDb` se inyecta: Neon en el Worker, PGlite en dev/tests. */
export function createApp(getDb: (env: Bindings) => Db) {
  const app = new Hono<{ Bindings: Bindings }>();

  app.use('*', async (c, next) => {
    const cors = corsFor(c.req.header('Origin') ?? null, c.env?.ALLOWED_ORIGIN);
    if (c.req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    await next();
    Object.entries(cors).forEach(([k, v]) => c.res.headers.set(k, v));
  });

  app.get('/api/health', (c) => c.json({ ok: true }));

  // ---- PostgREST (supabase.from / rpc) ----
  app.all('/rest/v1/*', async (c) => {
    const env = c.env; const req = c.req.raw;
    const path = new URL(req.url).pathname.replace(/^\/rest\/v1\/?/, '');
    const claims = await userFromBearer(req, env);
    const principal: Principal = claims ? { role: 'authenticated', claims: { sub: claims.sub, email: claims.email, role: 'authenticated' } } : ANON;
    const table = path.split('/')[0];
    const cacheable = !claims && req.method === 'GET' && PUBLIC_CACHEABLE.has(table) && typeof caches !== 'undefined';
    const cacheKey = cacheable ? new Request(req.url, { method: 'GET', headers: { Accept: req.headers.get('Accept') || '', Prefer: req.headers.get('Prefer') || '' } }) : null;
    if (cacheKey) { const hit = await caches.default.match(cacheKey); if (hit) return new Response(hit.body, hit); }
    const res = await handleRest(getDb(env), req, path, principal);
    if (cacheKey && res.status === 200) {
      const out = new Response(res.body, res);
      out.headers.set('Cache-Control', `public, max-age=0, s-maxage=${EDGE_TTL}`);
      try { c.executionCtx.waitUntil(caches.default.put(cacheKey, out.clone())); } catch { /* sin executionCtx (tests) */ }
      return out;
    }
    return res;
  });

  // ---- Auth (GoTrue) ----
  app.all('/auth/v1/*', async (c) => handleAuth(getDb(c.env), c.env, c.req.raw, new URL(c.req.url).pathname.replace(/^\/auth\/v1\//, '')));

  // ---- Storage (R2, o Neon si no hay binding IMAGES) ----
  app.all('/storage/v1/*', async (c) => {
    const req = c.req.raw; const path = new URL(req.url).pathname.replace(/^\/storage\/v1\//, '');
    const cacheKey = req.method === 'GET' && /^(object|render\/image)\/public\//.test(path) && typeof caches !== 'undefined' ? new Request(req.url) : null;
    if (cacheKey) { const hit = await caches.default.match(cacheKey); if (hit) return new Response(hit.body, hit); }
    const res = await handleStorage(getDb(c.env), c.env, req, path);
    if (cacheKey && res.status === 200) { try { c.executionCtx.waitUntil(caches.default.put(cacheKey, res.clone())); } catch { /* tests */ } }
    return res;
  });

  // ---- Funciones ----
  app.all('/functions/v1/:name', async (c) => {
    const name = c.req.param('name'); const req = c.req.raw;
    const waiter = { waitUntil: (p: Promise<unknown>) => { try { c.executionCtx.waitUntil(p); } catch { void p.catch(() => {}); } } };
    const db = getDb(c.env);
    const ip = clientIp(req);

    if (name === 'create-order') {
      if (req.method !== 'POST') return c.json({ error: 'Method not allowed' }, 405);
      try {
        const parsed = OrderSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return c.json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors }, 400);
        const result = await createOrder(db, parsed.data, ip);
        const fc: FnCtx = { admin: serviceClient(db), db, env: c.env, ip, waiter, user: null };
        waiter.waitUntil(sendOrderNotification(new Request('http://internal/notify', { method: 'POST', body: JSON.stringify({ orderId: result.orderId }) }), fc)
          .catch((e) => console.error('order notification failed (non-blocking):', e)));
        return c.json(result);
      } catch (e) {
        if (e instanceof OrderError) return c.json({ error: e.message }, e.status as 400 | 429);
        console.error('Create order error:', e);
        return c.json({ error: 'Internal error' }, 500);
      }
    }

    const fn = FUNCTIONS[name];
    if (!fn) return c.json({ error: 'Function not found' }, 404);
    const claims = await userFromBearer(req, c.env);
    const fc: FnCtx = { admin: serviceClient(db), db, env: c.env, ip, waiter, user: claims ? { id: claims.sub!, email: claims.email } : null };
    try {
      if (name === 'sync-prices-from-sheet' && db.session) return await db.session((s) => fn(req, { ...fc, db: s, admin: serviceClient(s) }));
      return await fn(req, fc);
    } catch (e) { return errorResponse(e, ANON); }
  });

  return app;
}
