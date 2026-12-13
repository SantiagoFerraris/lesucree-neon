import { Hono } from 'hono';
import * as catalog from './catalog';
import { corsFor } from './cors';
import type { Db } from './db';
import { createOrder, OrderSchema } from './orders';
import { OrderError } from './pricing';

export interface Bindings { DATABASE_URL?: string; ALLOWED_ORIGIN?: string; RESEND_API_KEY?: string }

/** `getDb` se inyecta: Neon en el Worker, PGlite en dev/tests. */
export function createApp(getDb: (env: Bindings) => Db) {
  const app = new Hono<{ Bindings: Bindings }>();

  app.use('*', async (c, next) => {
    const cors = corsFor(c.req.header('Origin') ?? null, c.env?.ALLOWED_ORIGIN);
    if (c.req.method === 'OPTIONS') return new Response(null, { headers: cors });
    await next();
    Object.entries(cors).forEach(([k, v]) => c.res.headers.set(k, v));
  });

  // Catálogo: cacheable en el borde (reduce horas de cómputo de Neon y evita despertarlo).
  const cached = (c: { header: (k: string, v: string) => void }) => c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.get('/api/products', async (c) => { cached(c); return c.json(await catalog.listProducts(getDb(c.env), c.req.query('category') ?? null)); });
  app.get('/api/variants', async (c) => { cached(c); return c.json(await catalog.listVariants(getDb(c.env))); });
  app.get('/api/categories', async (c) => { cached(c); return c.json(await catalog.listCategories(getDb(c.env), c.req.query('visible') === '1')); });
  app.get('/api/promotions/active', async (c) => { cached(c); return c.json(await catalog.activePromotions(getDb(c.env))); });
  app.get('/api/products/:slug', async (c) => {
    const r = await catalog.productBySlug(getDb(c.env), c.req.param('slug'));
    if (!r) return c.json({ error: 'Not found' }, 404);
    cached(c);
    return c.json(r);
  });

  app.post('/api/orders', async (c) => {
    try {
      const parsed = OrderSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors }, 400);
      const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
      const result = await createOrder(getDb(c.env), parsed.data, ip);
      // TODO(migración): notificación por Resend (send-order-notification). En el spike solo se registra.
      // En Workers: c.executionCtx.waitUntil(notify(...)) para no demorar la respuesta.
      console.log(`[create-order] order ${result.orderId} saved; notification not implemented in spike`);
      return c.json(result);
    } catch (e) {
      if (e instanceof OrderError) return c.json({ error: e.message }, e.status as 400 | 429);
      console.error('Create order error:', e);
      return c.json({ error: 'Internal error' }, 500);
    }
  });

  return app;
}
