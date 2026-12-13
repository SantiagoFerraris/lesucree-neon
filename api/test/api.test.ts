import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { makePgliteDb } from '../dev/pglite-db';

const TORTA = '11111111-1111-4111-8111-111111111111';
const COOKIE = '22222222-2222-4222-8222-222222222222'; // promo 20%
const BOX = '33333333-3333-4333-8333-333333333333';
const V_GRANDE = 'a2222222-2222-4222-8222-222222222222';
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

let app: ReturnType<typeof createApp>; let db: Awaited<ReturnType<typeof makePgliteDb>>;
beforeEach(async () => { db = await makePgliteDb(); app = createApp(() => db); });

const get = (p: string) => app.request(p);
const order = (body: object, ip = '1.1.1.1') => app.request('/api/orders', {
  method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body),
});
const base = (o: object = {}) => ({
  customerName: 'Ana', customerPhone: '341 555-1234', customerEmail: 'ana@example.com',
  desiredDate: day(10), preferredTime: '10:00', items: [{ productId: TORTA, quantity: 1 }], ...o,
});

describe('catálogo', () => {
  it('lista solo productos visibles, con price numérico', async () => {
    const r = await (await get('/api/products')).json() as any[];
    expect(r.map((p) => p.name).sort()).toEqual(['Box x6 cookies', 'Cookie XL', 'Torta Oreo']);
    expect(typeof r[0].price).toBe('number');
    expect(r[0].slug).toMatch(/^torta-oreo-/);
  });
  it('filtra por categoría', async () => {
    const r = await (await get('/api/products?category=cookies')).json() as any[];
    expect(r.map((p) => p.name)).toEqual(['Cookie XL']);
  });
  it('detalle por slug con variantes; oculto da 404', async () => {
    const [t] = await (await get('/api/products?category=tortas')).json() as any[];
    const d = await (await get(`/api/products/${t.slug}`)).json() as any;
    expect(d.variants).toHaveLength(2);
    const hidden = await db.query<{ slug: string }>(`SELECT slug FROM products WHERE status='oculto'`);
    expect((await get(`/api/products/${hidden[0].slug}`)).status).toBe(404);
  });
  it('categorías visibles y promos activas', async () => {
    expect((await (await get('/api/categories?visible=1')).json() as any[]).map((c) => c.value)).toEqual(['tortas', 'cookies', 'boxes']);
    const p = await (await get('/api/promotions/active')).json() as any[];
    expect(p[0].promotion_products[0].product_id).toBe(COOKIE);
    expect(p[0].discount_value).toBe(20);
  });
  it('cabeceras de caché y CORS', async () => {
    const r = await app.request('/api/products', { headers: { Origin: 'https://algo.pages.dev' } });
    expect(r.headers.get('cache-control')).toContain('s-maxage');
    expect(r.headers.get('access-control-allow-origin')).toBe('https://algo.pages.dev');
    expect((await app.request('/api/products', { headers: { Origin: 'https://evil.com' } })).headers.get('access-control-allow-origin'))
      .toBe('https://lesucreepasteleria.com.ar');
  });
});

describe('create-order', () => {
  it('crea pedido simple y lo persiste', async () => {
    const r = await order(base()); const j = await r.json() as any;
    expect(r.status).toBe(200);
    expect(j).toMatchObject({ success: true, subtotal: 18000, discountAmount: 0, total: 18000 });
    const rows = await db.query<any>('SELECT total::float8 t, deposit_percentage::float8 d, customer_email e FROM orders');
    expect(rows).toEqual([{ t: 18000, d: 50, e: 'ana@example.com' }]);
  });
  it('usa precio de variante e ignora precios del cliente', async () => {
    const j = await (await order(base({ items: [{ productId: TORTA, variantId: V_GRANDE, quantity: 2 }] }))).json() as any;
    expect(j.total).toBe(60000); expect(j.items[0].variantLabel).toBe('Grande (16 porc.)');
  });
  it('variante de otro producto: 500 (igual que el original, error interno)', async () => {
    expect((await order(base({ items: [{ productId: BOX, variantId: V_GRANDE, quantity: 1 }] }))).status).toBe(500);
  });
  it('promo vigente baja el precio y bloquea cupón sobre ese ítem', async () => {
    const j = await (await order(base({ items: [{ productId: COOKIE, quantity: 2 }] }))).json() as any;
    expect(j.items[0]).toMatchObject({ unitPrice: 2000, hasPromo: true }); expect(j.total).toBe(4000);
    const e = await (await order(base({ items: [{ productId: COOKIE, quantity: 1 }], couponCode: 'DULCE10' }))).json() as any;
    expect(e.error).toMatch(/no aplica/);
  });
  it('cupón porcentual, fijo y case-insensitive', async () => {
    expect((await (await order(base({ couponCode: 'dulce10' }))).json() as any)).toMatchObject({ discountAmount: 1800, total: 16200, couponCode: 'DULCE10' });
    expect((await (await order(base({ customerEmail: 'b@example.com', couponCode: 'FIJO500' }))).json() as any).total).toBe(17500);
  });
  it('cupón single_use: segundo uso del mismo cliente falla; max_uses=2 se agota', async () => {
    await order(base({ couponCode: 'DULCE10' }), '2.2.2.2');
    expect(((await (await order(base({ couponCode: 'DULCE10' }), '2.2.2.3')).json()) as any).error).toMatch(/anteriormente/);
    await order(base({ customerEmail: 'c@example.com', couponCode: 'DULCE10', desiredDate: day(11) }), '2.2.2.4');
    expect(((await (await order(base({ customerEmail: 'd@example.com', couponCode: 'DULCE10', desiredDate: day(12) }), '2.2.2.5')).json()) as any).error).toMatch(/límite de usos/);
  });
  it('cupón inexistente / canje fallido no deja pedido huérfano', async () => {
    expect(((await (await order(base({ couponCode: 'NOEXISTE' }))).json()) as any).error).toMatch(/no existe/);
    expect(await db.query('SELECT 1 FROM orders')).toHaveLength(0);
    // carrera: el pedido se arma con cupón válido pero se agota antes de canjear
    await db.raw.exec(`UPDATE coupons SET max_uses = 1 WHERE code='DULCE10'; INSERT INTO coupon_usage (coupon_id, customer_id) VALUES ('c1111111-1111-4111-8111-111111111111','otro')`);
    // prefetch ya ve used=1>=1 → rechazo previo; simulamos la carrera llamando directo a place:
    const r = await db.query<any>(`SELECT create_order_place($1::jsonb,'c1111111-1111-4111-8111-111111111111','x') r`, [JSON.stringify({
      id: crypto.randomUUID(), customer_name: 'x', customer_phone: '1', desired_date: day(10), preferred_time: '1', items: [], total: 1, discount_amount: 0 })]);
    expect(r[0].r.ok).toBe(false);
    expect(await db.query('SELECT 1 FROM orders')).toHaveLength(0);
  });
  it('validaciones: fecha < 2 días, fecha bloqueada, cupo diario, producto inexistente/inactivo, input inválido', async () => {
    expect((await order(base({ desiredDate: day(0) }))).status).toBe(400);
    expect(((await (await order(base({ desiredDate: '2099-01-01' }))).json()) as any).error).toMatch(/Feriado de prueba/);
    for (let i = 0; i < 3; i++) await order(base({ customerEmail: `u${i}@example.com` }), `9.9.9.${i}`);
    expect(((await (await order(base({ customerEmail: 'z@example.com' }), '9.9.9.9')).json()) as any).error).toMatch(/no tenemos lugar/);
    expect((await order(base({ desiredDate: day(20), items: [{ productId: '55555555-5555-4555-8555-555555555555', quantity: 1 }] }))).status).toBe(400);
    expect((await order(base({ desiredDate: day(20), items: [{ productId: '66666666-6666-4666-8666-666666666666', quantity: 1 }] }))).status).toBe(400);
    expect((await order({ foo: 1 })).status).toBe(400);
  });
  it('rate limit: 6.º pedido del mismo identificador en 10 min da 429', async () => {
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await order(base({ desiredDate: day(20 + i) }), `8.8.8.${i}`)).status;
    expect(last).toBe(429);
  });
  it('cupón personal Zumbita exige email y teléfono del solicitante', async () => {
    await db.raw.exec(`INSERT INTO zumbita_discount_requests (id, customer_name, email, whatsapp) VALUES ('d1111111-1111-4111-8111-111111111111','Z','z@example.com','5493415551234');
      INSERT INTO coupons (code, discount_value, zumbita_request_id) VALUES ('ZUM','10','d1111111-1111-4111-8111-111111111111')`);
    expect(((await (await order(base({ couponCode: 'ZUM' }), '7.7.7.1')).json()) as any).error).toMatch(/no existe/);
    const ok = await order(base({ customerEmail: 'Z@example.com', customerPhone: '+54 9 341 555 1234', couponCode: 'ZUM' }), '7.7.7.2');
    expect(ok.status).toBe(200);
  });
});
