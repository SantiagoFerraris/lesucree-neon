import { describe, expect, it } from 'vitest';
import { makeEnv } from './helpers';

describe('imágenes en Neon (sin binding IMAGES)', () => {
  it('sube, lee con etag, lista y borra; la tabla no es accesible para anon', async () => {
    const t = await makeEnv({ IMAGES: undefined });
    const a = await t.addAdmin();
    const tok = await (await t.fetchFn('http://api.test/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: 'anon-key' }, body: JSON.stringify({ email: a.email, password: a.password }) })).json() as { access_token: string };
    const auth = { Authorization: `Bearer ${tok.access_token}`, apikey: 'anon-key' };
    const bytes = new Uint8Array(100 * 1024).map((_, i) => i % 251);
    const up = await t.fetchFn('http://api.test/storage/v1/object/site-images/hero/a.png', { method: 'POST', headers: { ...auth, 'Content-Type': 'image/png' }, body: bytes });
    expect(up.status).toBeLessThan(300);

    const url = 'http://api.test/storage/v1/object/public/site-images/hero/a.png';
    const got = await t.fetchFn(url);
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    const etag = got.headers.get('etag')!;
    expect((await t.fetchFn(url, { headers: { 'If-None-Match': etag } })).status).toBe(304);

    const list = await t.fetchFn('http://api.test/storage/v1/object/list/site-images', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: 'hero' }) });
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json())).toContain('a.png');

    const del = await t.fetchFn('http://api.test/storage/v1/object/site-images', { method: 'DELETE', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: ['hero/a.png'] }) });
    expect(del.status).toBeLessThan(300);
    expect((await t.fetchFn(url)).status).toBe(404);

    const rest = await t.fetchFn('http://api.test/rest/v1/storage_objects', { headers: { apikey: 'anon-key' } });
    expect(rest.status).toBeGreaterThanOrEqual(400);
  });
});
