import { beforeAll, describe, expect, it } from 'vitest';
import { makeEnv } from './helpers';

let t: Awaited<ReturnType<typeof makeEnv>>;
beforeAll(async () => { t = await makeEnv(); }, 60000);
const post = (name: string, body: unknown, headers: Record<string, string> = {}, ip = '9.9.9.9') =>
  t.fetchFn(`http://api.test/functions/v1/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...headers }, body: JSON.stringify(body) });
const TORTA = '11111111-1111-4111-8111-111111111111';
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

describe('funciones portadas', () => {
  it('validate-coupon: válido, inexistente y con rate limit por IP', async () => {
    const ok = await (await post('validate-coupon', { code: 'dulce10', items: [{ productId: TORTA, quantity: 1 }] }, {}, '5.5.5.5')).json() as any;
    expect(ok).toMatchObject({ valid: true, discountType: 'percentage', discountAmount: 1800 });
    const no = await (await post('validate-coupon', { code: 'NOPE', items: [{ productId: TORTA, quantity: 1 }] }, {}, '5.5.5.5')).json() as any;
    expect(no).toEqual({ valid: false, error: 'El código no existe.' });
    let last = 200;
    for (let i = 0; i < 11; i++) last = (await post('validate-coupon', { code: 'X', items: [{ productId: TORTA, quantity: 1 }] }, {}, '6.6.6.6')).status;
    expect(last).toBe(429);
  });

  it('create-order notifica por Resend y marca notified_at', async () => {
    const r = await post('create-order', { customerName: 'Ana', customerPhone: '341 555-1234', customerEmail: 'ana@example.com', desiredDate: day(10), preferredTime: '10:00', items: [{ productId: TORTA, quantity: 1 }] }, {}, '8.8.8.1');
    const j = await r.json() as any; expect(j.success).toBe(true);
    await t.flush();
    expect(t.sent.at(-1)).toMatchObject({ to: ['duena@example.com'] });
    expect(t.sent.at(-1).subject).toContain('Nuevo Pedido');
    expect((await t.db.query<{ notified_at: string | null }>(`SELECT notified_at FROM orders WHERE id=$1`, [j.orderId]))[0].notified_at).toBeTruthy();
  });

  it('create-contact-message guarda, notifica y limita a 3 por identificador', async () => {
    const b = { name: 'Eva', email: 'eva@example.com', message: 'Hola <b>mundo</b>' };
    const r = await post('create-contact-message', b, {}, '7.7.7.1');
    expect(r.status).toBe(200); await t.flush();
    expect((await t.db.query<{ message: string }>(`SELECT message FROM contact_messages WHERE email='eva@example.com'`))[0].message).toBe('Hola mundo');
    expect(t.sent.at(-1).subject).toBeTruthy();
    await post('create-contact-message', b, {}, '7.7.7.2'); await post('create-contact-message', b, {}, '7.7.7.3');
    expect((await post('create-contact-message', b, {}, '7.7.7.4')).status).toBe(429);
    expect((await post('create-contact-message', { name: '', message: '' })).status).toBe(400);
  });

  it('create-zumbita-request, log-client-error y sitemap', async () => {
    const z = await post('create-zumbita-request', { customer_name: 'Ana', whatsapp: '341 555', is_zumbita_student: true }, {}, '4.4.4.1');
    expect((await z.json() as any).success).toBe(true);
    expect((await t.db.query(`SELECT 1 FROM zumbita_discount_requests WHERE customer_name='Ana' AND status='pending'`)).length).toBe(1);
    const e = await post('log-client-error', { message: 'boom a@b.com', path: '/x?token=1' }, {}, '4.4.4.2');
    expect(e.status).toBe(200);
    expect((await t.db.query<{ message: string; path: string }>(`SELECT message, path FROM client_errors`))[0]).toEqual({ message: 'boom [redacted]', path: '/x' });
    const s = await t.fetchFn('http://api.test/functions/v1/sitemap');
    const xml = await s.text();
    expect(s.headers.get('content-type')).toContain('xml');
    expect(xml).toContain('https://lesucreepasteleria.com.ar/catalogo/torta-oreo-');
    expect(xml).not.toContain('producto-oculto');
  });

  it('admin-login-guard bloquea tras 5 fallos y exige sesión para resetear', async () => {
    let last: any;
    for (let i = 0; i < 5; i++) last = await (await post('admin-login-guard', { action: 'fail', email: 'x@y.com' }, {}, '3.3.3.3')).json();
    expect(last.allowed).toBe(false);
    expect((await post('admin-login-guard', { action: 'check', email: 'x@y.com' }, {}, '3.3.3.3')).status).toBe(429);
    expect((await post('admin-login-guard', { action: 'reset', email: 'x@y.com' }, {}, '3.3.3.3')).status).toBe(401);
  });

  it('invitar admin → enlace por mail → fijar contraseña → login; recuperación igual', async () => {
    const { c, a } = await t.adminClient();
    const { data: sess } = await c.auth.getSession();
    const token = sess.session!.access_token;
    expect((await post('invite-admin', { email: 'nueva@example.com' })).status).toBe(401);
    const noAdmin = await t.addAdmin('x@example.com'); void noAdmin;
    const inv = await post('invite-admin', { email: 'Nueva@Example.com' }, { Authorization: `Bearer ${token}`, Origin: 'https://lesucreepasteleria.com.ar' });
    expect(inv.status).toBe(200);
    const mail = t.sent.at(-1); expect(mail.to).toEqual(['nueva@example.com']);
    const link = /href="([^"]+)"/.exec(mail.html)![1].replace(/&amp;/g, '&');
    const v = await t.fetchFn(link, { redirect: 'manual' });
    expect(v.status).toBe(302);
    const loc = new URL(v.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://lesucreepasteleria.com.ar/admin/reset-password');
    const hash = new URLSearchParams(loc.hash.slice(1));
    expect(hash.get('type')).toBe('invite');
    // el enlace es de un solo uso
    expect(new URL((await t.fetchFn(link, { redirect: 'manual' })).headers.get('location')!).hash).toContain('error=');
    // con ese token se fija la contraseña y se puede entrar
    const nc = t.client();
    await nc.auth.setSession({ access_token: hash.get('access_token')!, refresh_token: hash.get('refresh_token')! });
    expect((await nc.auth.updateUser({ password: 'otra-clave-larga-99' })).error).toBeNull();
    expect((await nc.auth.updateUser({ password: 'corta' })).error).toBeTruthy();
    const login = await t.client().auth.signInWithPassword({ email: 'nueva@example.com', password: 'otra-clave-larga-99' });
    expect(login.error).toBeNull();
    expect((await t.db.query(`SELECT 1 FROM user_roles ur JOIN auth.users u ON u.id=ur.user_id WHERE u.email='nueva@example.com' AND ur.role='admin'`)).length).toBe(1);
    // recuperación: redirect no permitido no envía nada; permitido sí
    const before = t.sent.length;
    await t.client().auth.resetPasswordForEmail(a.email, { redirectTo: 'https://evil.example.com/x' });
    expect(t.sent.length).toBe(before);
    await t.client().auth.resetPasswordForEmail(a.email, { redirectTo: 'https://lesucreepasteleria.com.ar/admin/reset-password' });
    expect(t.sent.length).toBe(before + 1);
  });
});

describe('storage (R2)', () => {
  const png = () => new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type: 'image/png' });
  it('solo admin sube; público lee; variantes por ancho; listado anon limitado; borra con variantes', async () => {
    const anon = t.client();
    expect((await anon.storage.from('product-images').upload('a.png', png())).error).toBeTruthy();
    const { c } = await t.adminClient();
    expect((await c.storage.from('product-images').upload('a.png', png(), { contentType: 'image/png' })).error).toBeNull();
    expect((await c.storage.from('product-images').upload('a.png', png())).error).toBeTruthy(); // duplicado
    expect((await c.storage.from('product-images').upload('a.png', png(), { upsert: true })).error).toBeNull();
    expect((await c.storage.from('product-images').upload('x.svg', new Blob(['<svg/>'], { type: 'image/svg+xml' }))).error).toBeTruthy();
    expect((await c.storage.from('product-images').upload('../x.png', png())).error).toBeTruthy();
    await c.storage.from('product-images').upload('_v/600/product-images/a.png.webp', new Blob([new Uint8Array([9, 9])], { type: 'image/webp' }));
    const url = anon.storage.from('product-images').getPublicUrl('a.png').data.publicUrl;
    expect(url).toBe('http://api.test/storage/v1/object/public/product-images/a.png');
    const g = await t.fetchFn(url); expect(g.status).toBe(200); expect(g.headers.get('content-type')).toBe('image/png');
    const r600 = await t.fetchFn(url.replace('/object/', '/render/image/') + '?width=600&format=webp');
    expect(r600.headers.get('content-type')).toBe('image/webp');
    const r400 = await t.fetchFn(url.replace('/object/', '/render/image/') + '?width=400'); // sin variante 400 → 600 no, → original
    expect(r400.headers.get('content-type')).toBe('image/png');
    expect((await t.fetchFn('http://api.test/storage/v1/object/public/product-images/nope.png')).status).toBe(404);
    // listado
    await c.storage.from('site-images').upload('hero/h.png', png()); await c.storage.from('site-images').upload('privado/p.png', png());
    expect((await anon.storage.from('site-images').list('hero')).data!.map((o) => o.name)).toEqual(['h.png']);
    expect((await anon.storage.from('site-images').list('privado')).data).toEqual([]);
    expect((await anon.storage.from('product-images').list('')).data).toEqual([]);
    expect((await c.storage.from('site-images').list('')).data!.map((o) => o.name).sort()).toEqual(['hero', 'privado']);
    expect((await anon.storage.from('product-images').remove(['a.png'])).data ?? []).toHaveLength(0);
    expect((await c.storage.from('product-images').remove(['a.png'])).error).toBeNull();
    expect([...t.r2.store.keys()].filter((k) => k.includes('a.png'))).toEqual([]);
  });
});
