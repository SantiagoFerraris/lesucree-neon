// Subconjunto de Supabase Storage sobre R2 (binding IMAGES). Las URLs públicas conservan el formato
// /storage/v1/object/public/<bucket>/<ruta> para no reescribir el front ni los datos más de lo necesario.
// Layout en R2: "<bucket>/<ruta>" y variantes redimensionadas "_v/<ancho>/<bucket>/<ruta>.webp" (las genera
// el navegador del admin al subir, o scripts/migrate-storage al migrar: el Worker no procesa imágenes).
import type { Db } from './db';
import type { Env } from './fns/types';
import { userFromBearer } from './gotrue';

export const BUCKETS = ['product-images', 'site-images', 'instagram-images'] as const;
export const VARIANT_WIDTHS = [400, 600, 640, 800, 1000, 1400];
const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extra } });
const err = (status: number, message: string, error = 'error') => json({ statusCode: String(status), error, message }, status);
const okPath = (p: string) => p.length > 0 && p.length <= 300 && !p.startsWith('/') && !p.split('/').some((s) => s === '' || s === '.' || s === '..') && !p.startsWith('_v/');

async function requireAdmin(db: Db, env: Env, req: Request): Promise<boolean> {
  const c = await userFromBearer(req, env);
  if (!c) return false;
  const [r] = await db.query<{ ok: boolean }>(`SELECT public.has_role($1::uuid, 'admin') AS ok`, [c.sub]);
  return !!r?.ok;
}

const variantKey = (w: number, bucket: string, path: string) => `_v/${w}/${bucket}/${path}.webp`;

async function deleteWithVariants(r2: R2Bucket, bucket: string, path: string) {
  await r2.delete([`${bucket}/${path}`, ...VARIANT_WIDTHS.map((w) => variantKey(w, bucket, path))]);
}

function objectResponse(o: R2ObjectBody, req: Request): Response {
  const h = new Headers();
  o.writeHttpMetadata(h);
  h.set('etag', o.httpEtag);
  h.set('Cache-Control', 'public, max-age=3600');
  h.set('Access-Control-Allow-Origin', '*');
  if (req.headers.get('If-None-Match') === o.httpEtag) return new Response(null, { status: 304, headers: h });
  return new Response(req.method === 'HEAD' ? null : o.body, { status: 200, headers: h });
}

export async function handleStorage(db: Db, env: Env, req: Request, path: string): Promise<Response> {
  const r2 = env.IMAGES;
  if (!r2) return err(500, 'Bucket de imágenes (IMAGES) no configurado');
  const url = new URL(req.url);
  const parts = path.split('/');

  // ---- lectura pública ----
  if ((req.method === 'GET' || req.method === 'HEAD') && parts[0] === 'object' && parts[1] === 'public') {
    const bucket = parts[2]; const p = decodeURIComponent(parts.slice(3).join('/'));
    if (!(BUCKETS as readonly string[]).includes(bucket) || !okPath(p)) return err(404, 'Object not found', 'not_found');
    const o = await r2.get(`${bucket}/${p}`);
    return o ? objectResponse(o, req) : err(404, 'Object not found', 'not_found');
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && parts[0] === 'render' && parts[1] === 'image' && parts[2] === 'public') {
    const bucket = parts[3]; const p = decodeURIComponent(parts.slice(4).join('/'));
    if (!(BUCKETS as readonly string[]).includes(bucket) || !okPath(p)) return err(404, 'Object not found', 'not_found');
    const want = Number(url.searchParams.get('width')) || 0;
    const w = want ? VARIANT_WIDTHS.find((x) => x >= want) ?? VARIANT_WIDTHS[VARIANT_WIDTHS.length - 1] : 0;
    const o = (w && await r2.get(variantKey(w, bucket, p))) || await r2.get(`${bucket}/${p}`);
    return o ? objectResponse(o, req) : err(404, 'Object not found', 'not_found');
  }

  // ---- listado (anon: solo site-images/hero y historia, como la política original) ----
  if (req.method === 'POST' && parts[0] === 'object' && parts[1] === 'list' && parts[2]) {
    const bucket = parts[2];
    if (!(BUCKETS as readonly string[]).includes(bucket)) return err(404, 'Bucket not found', 'not_found');
    const b = (await req.json().catch(() => ({}))) as { prefix?: string; limit?: number; offset?: number; search?: string };
    const prefix = (b.prefix || '').replace(/^\/+|\/+$/g, '');
    const publicOk = bucket === 'site-images' && /^(hero|historia)(\/|$)/.test(prefix);
    if (!publicOk && !(await requireAdmin(db, env, req))) return json([], 200);
    if (prefix.startsWith('_v') || prefix.includes('..')) return json([]);
    const res = await r2.list({ prefix: `${bucket}/${prefix ? prefix + '/' : ''}`, delimiter: '/', limit: Math.min(b.limit ?? 100, 1000) });
    const base = `${bucket}/${prefix ? prefix + '/' : ''}`;
    const out = [
      ...res.delimitedPrefixes.map((d) => ({ name: d.slice(base.length).replace(/\/$/, ''), id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null })),
      ...res.objects.filter((o) => o.key !== base).map((o) => ({
        name: o.key.slice(base.length), id: o.key, updated_at: o.uploaded.toISOString(), created_at: o.uploaded.toISOString(), last_accessed_at: o.uploaded.toISOString(),
        metadata: { eTag: o.httpEtag, size: o.size, mimetype: o.httpMetadata?.contentType ?? null, cacheControl: 'max-age=3600', lastModified: o.uploaded.toISOString(), contentLength: o.size, httpStatusCode: 200 },
      })),
    ].filter((o) => !b.search || o.name.toLowerCase().includes(b.search.toLowerCase()));
    return json(out.slice(b.offset ?? 0));
  }

  // ---- escritura: solo admin ----
  if (parts[0] === 'object' && parts[1] && (['POST', 'PUT', 'DELETE'] as string[]).includes(req.method)) {
    if (!(await requireAdmin(db, env, req))) return err(403, 'new row violates row-level security policy', 'Unauthorized');
    const bucket = parts[1];
    if (!(BUCKETS as readonly string[]).includes(bucket)) return err(404, 'Bucket not found', 'not_found');

    if (req.method === 'DELETE' && parts.length === 2) {
      const b = (await req.json().catch(() => ({}))) as { prefixes?: string[] };
      const out: unknown[] = [];
      for (const p of (b.prefixes ?? []).slice(0, 200)) {
        if (!okPath(p)) continue;
        await deleteWithVariants(r2, bucket, p);
        out.push({ name: p, bucket_id: bucket, id: `${bucket}/${p}` });
      }
      return json(out);
    }

    const p = decodeURIComponent(parts.slice(2).join('/'));
    const isVariant = p.startsWith('_v/');
    // Las variantes (_v/<ancho>/<bucket>/<ruta>.webp) también las sube el admin, con las mismas reglas.
    if (!isVariant && !okPath(p)) return err(400, 'Invalid key', 'InvalidKey');
    if (isVariant && !/^_v\/\d{3,4}\/[a-z-]+\/[^.][^]*\.webp$/.test(p)) return err(400, 'Invalid key', 'InvalidKey');
    const upsert = req.headers.get('x-upsert') === 'true' || req.method === 'PUT';
    const key = isVariant ? p : `${bucket}/${p}`;
    if (!upsert && await r2.head(key)) return err(409, 'The resource already exists', 'Duplicate');
    const ct = req.headers.get('content-type') || '';
    let data: ArrayBuffer; let mime = ct;
    if (ct.startsWith('multipart/form-data')) {
      const f = [...(await req.formData()).values()].find((v) => typeof v !== 'string') as File | undefined;
      if (!f) return err(400, 'No file provided', 'InvalidRequest');
      data = await f.arrayBuffer(); mime = f.type;
    } else data = await req.arrayBuffer();
    if (data.byteLength > MAX_BYTES) return err(413, 'The object exceeded the maximum allowed size', 'Payload too large');
    if (!ALLOWED_MIME.has(mime)) return err(415, 'mime type not supported', 'invalid_mime_type');
    await r2.put(key, data, { httpMetadata: { contentType: mime } });
    return json({ Key: `${bucket}/${p}`, Id: key });
  }
  return err(404, 'Not found', 'not_found');
}
