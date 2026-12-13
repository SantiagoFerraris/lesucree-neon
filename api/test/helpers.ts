import { createClient } from '@supabase/supabase-js';
import { createApp, type Bindings } from '../src/app';
import { makePgliteDb } from '../dev/pglite-db';

/** R2 mínimo en memoria (get/put/head/delete/list con delimiter). */
export function fakeR2() {
  const m = new Map<string, { data: ArrayBuffer; ct: string; at: Date }>();
  const obj = (k: string, v: { data: ArrayBuffer; ct: string; at: Date }) => ({
    key: k, size: v.data.byteLength, uploaded: v.at, httpEtag: `"${k.length}-${v.data.byteLength}"`, httpMetadata: { contentType: v.ct },
    body: new Blob([v.data]).stream(), writeHttpMetadata(h: Headers) { h.set('content-type', v.ct); },
  });
  const r2 = {
    store: m,
    async get(k: string) { const v = m.get(k); return v ? obj(k, v) : null; },
    async head(k: string) { const v = m.get(k); return v ? obj(k, v) : null; },
    async put(k: string, data: ArrayBuffer, o: { httpMetadata?: { contentType?: string } }) { m.set(k, { data, ct: o?.httpMetadata?.contentType ?? '', at: new Date() }); },
    async delete(ks: string | string[]) { for (const k of Array.isArray(ks) ? ks : [ks]) m.delete(k); },
    async list({ prefix = '', delimiter }: { prefix?: string; delimiter?: string; limit?: number }) {
      const objects: any[] = []; const dp = new Set<string>();
      for (const [k, v] of m) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (delimiter && rest.includes(delimiter)) dp.add(prefix + rest.split(delimiter)[0] + delimiter); else objects.push(obj(k, v));
      }
      return { objects, delimitedPrefixes: [...dp], truncated: false };
    },
  };
  return r2;
}

export async function makeEnv(extra: Partial<Bindings> = {}) {
  extra = { RESEND_API_KEY: 'test', ORDER_NOTIFICATION_EMAIL: 'duena@example.com', ...extra };
  const db = await makePgliteDb();
  const r2 = fakeR2();
  const env: Bindings = { JWT_SECRET: 'test-secret-test-secret-test-secret', IMAGES: r2 as any, SITE_URL: 'https://lesucreepasteleria.com.ar', ...extra };
  const app = createApp(() => db);
  const sent: any[] = [];
  const pending: Promise<unknown>[] = [];
  const flush = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); };
  const fetchFn = (input: any, init?: any) => {
    const req = new Request(input, init);
    return app.fetch(req, env, { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as any);
  };
  const client = () => createClient('http://api.test', 'anon-key', { global: { fetch: fetchFn as any }, auth: { persistSession: false, autoRefreshToken: false } });
  let n = 0;
  const addAdmin = async (email = `admin${++n}@example.com`, password = 'una-clave-larga-123') => {
    const [u] = await db.query<{ id: string }>(`INSERT INTO auth.users (email, encrypted_password) VALUES ($1, crypt($2, gen_salt('bf', 6))) RETURNING id`, [email, password]);
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin')`, [u.id]);
    return { id: u.id, email, password };
  };
  const adminClient = async () => { const a = await addAdmin(); const c = client(); const { error } = await c.auth.signInWithPassword({ email: a.email, password: a.password }); if (error) throw error; return { c, a }; };
  // Intercepta Resend (el Worker usa fetch global)
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://api.resend.com')) { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    return origFetch(input, init);
  }) as typeof fetch;
  return { db, env, app, client, addAdmin, adminClient, r2, sent, fetchFn, flush };
}
