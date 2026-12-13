import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { makePgliteDb } from '../dev/pglite-db';
import { migrateData } from '../migrate/data';
import { makeSource } from '../migrate/source';
import { migrateStorage, type Sink } from '../migrate/storage';
import { rewriteStorageUrls } from '../migrate/urls';
import { schemaCheck } from '../migrate/schemaCheck';
import { verify } from '../migrate/verify';
import { makeEnv } from './helpers';

// Origen = el propio Worker sobre PGlite (habla el mismo protocolo que Supabase). Destino = otro PGlite vacío.
let S: Awaited<ReturnType<typeof makeEnv>>; let src: Awaited<ReturnType<typeof makeSource>>;
let png: Uint8Array;
beforeAll(async () => {
  S = await makeEnv();
  const a = await S.addAdmin('dueña@example.com', 'clave-larga-de-prueba');
  await S.db.query(`UPDATE products SET image_url = 'http://api.test/storage/v1/object/public/product-images/a.png' WHERE name='Torta Oreo'`);
  await S.db.query(`INSERT INTO orders (customer_name, customer_phone, customer_email, desired_date, preferred_time, items, subtotal, total) VALUES ('Ana','341','a@b.c','2099-01-01','10:00','[]'::jsonb, 100, 100)`);
  png = new Uint8Array(await sharp({ create: { width: 900, height: 600, channels: 3, background: '#c33' } }).png().toBuffer());
  const { c } = { c: S.client() }; await c.auth.signInWithPassword({ email: a.email, password: a.password });
  await c.storage.from('product-images').upload('a.png', new Blob([png], { type: 'image/png' }));
  await c.storage.from('site-images').upload('hero/hero-bg.png', new Blob([png], { type: 'image/png' }));
  src = await makeSource({ url: 'http://api.test', adminEmail: a.email, adminPassword: a.password, fetch: S.fetchFn as any });
}, 60000);

describe('migración de datos', () => {
  it('ensayo no escribe; aplicar copia todo, conserva ids/updated_at, no dispara triggers; verify coincide', async () => {
    const T = await makePgliteDb(false);
    const dry = await migrateData(src, T, { apply: false });
    expect(dry.find((r) => r.table === 'products')!.source).toBeGreaterThan(2);
    expect((await T.query<{ n: number }>('SELECT count(*)::int n FROM products'))[0].n).toBe(0);

    const before = (await S.db.query<{ id: string; updated_at: string; slug: string }>(`SELECT id, updated_at::text, slug FROM products ORDER BY id`));
    await migrateData(src, T, { apply: true });
    const after = await T.query<{ id: string; updated_at: string; slug: string }>(`SELECT id, updated_at::text, slug FROM products ORDER BY id`);
    expect(after).toEqual(before);
    expect((await T.query(`SELECT 1 FROM auth.users WHERE email='dueña@example.com'`)).length).toBe(1);
    expect((await T.query(`SELECT 1 FROM user_roles`)).length).toBe(1);
    expect((await T.query(`SELECT 1 FROM admin_audit_log`)).length).toBe((await S.db.query(`SELECT 1 FROM admin_audit_log`)).length); // se copia el historial, no se agrega nada nuevo
    // segunda corrida sin --truncate no duplica
    const again = await migrateData(src, T, { apply: true });
    expect(again.find((r) => r.table === 'products')!.copied).toBe(0);
    // --merge: agrega solo lo que falta (barrido final del corte)
    await S.db.query(`INSERT INTO orders (customer_name, customer_phone, customer_email, desired_date, preferred_time, items, subtotal, total) VALUES ('Nuevo','341','n@b.c','2099-01-02','10:00','[]'::jsonb, 50, 50)`);
    const n0 = (await T.query<{ n: number }>('SELECT count(*)::int n FROM orders'))[0].n;
    await migrateData(src, T, { apply: true, merge: true, tables: ['orders'] }); await migrateData(src, T, { apply: true, merge: true, tables: ['orders'] });
    expect((await T.query<{ n: number }>('SELECT count(*)::int n FROM orders'))[0].n).toBe(n0 + 1);
    const v = await verify(src, T);
    expect(v.rows.filter((r) => !r.ok)).toEqual([]);
    expect(v.ok).toBe(true);
    // si falta una fila, verify lo detecta
    await T.query(`DELETE FROM product_variants WHERE label LIKE 'Chica%'`);
    expect((await verify(src, T)).ok).toBe(false);
  });

  it('storage: sube originales y variantes WebP a "R2"; rewrite de URLs', async () => {
    const put = new Map<string, { ct: string; n: number }>();
    const sink: Sink = { put: async (k, b, ct) => { put.set(k, { ct, n: b.byteLength }); } };
    const dry = await migrateStorage(src, null);
    expect(dry.find((r) => r.bucket === 'product-images')!.objects).toBe(1); expect(put.size).toBe(0);
    await migrateStorage(src, sink);
    expect([...put.keys()].sort()).toEqual([
      '_v/640/site-images/hero/hero-bg.png.webp', // 1000 y 1400 se omiten: la imagen mide 900 px
      '_v/400/product-images/a.png.webp', '_v/600/product-images/a.png.webp', '_v/800/product-images/a.png.webp',
      'product-images/a.png', 'site-images/hero/hero-bg.png',
    ].sort());
    expect(put.get('_v/600/product-images/a.png.webp')!.ct).toBe('image/webp');

    const T = await makePgliteDb();
    await T.query(`UPDATE products SET image_url = 'http://api.test/storage/v1/object/public/product-images/a.png' WHERE name='Torta Oreo'`);
    expect(await rewriteStorageUrls(T, 'http://api.test', 'https://nuevo.workers.dev', false)).toBeGreaterThanOrEqual(1);
    expect((await T.query<{ image_url: string }>(`SELECT image_url FROM products WHERE name='Torta Oreo'`))[0].image_url).toContain('api.test');
    await rewriteStorageUrls(T, 'http://api.test', 'https://nuevo.workers.dev', true);
    expect((await T.query<{ image_url: string }>(`SELECT image_url FROM products WHERE name='Torta Oreo'`))[0].image_url).toBe('https://nuevo.workers.dev/storage/v1/object/public/product-images/a.png');
  });

  it('schema-check marca lo que solo está en la base viva', async () => {
    const T = await makePgliteDb(false);
    const r = await schemaCheck(T, { columns: ['products.id', 'products.columna_rara'], functions: ['actualizar_estado_pago', 'is_admin'], triggers: [], policies: [], views: [] });
    expect(r.columns.soloEnViva).toEqual(['products.columna_rara']);
    expect(r.functions.soloEnViva).toEqual(['actualizar_estado_pago']);
  });
});
