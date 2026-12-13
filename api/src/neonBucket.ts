import type { Db } from './db';

interface Meta { key: string; mime: string; size: number; etag: string; updated_at: string | Date }
const META = 'key, mime, size, etag, updated_at';

function toBase64(bytes: Uint8Array): string {
  const native = (bytes as { toBase64?: () => string }).toBase64;
  if (native) return native.call(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const toObject = (r: Meta) => ({ key: r.key, size: Number(r.size), uploaded: new Date(r.updated_at), httpEtag: `"${r.etag}"`, httpMetadata: { contentType: r.mime }, writeHttpMetadata: (h: Headers) => h.set('content-type', r.mime) });

/** Bucket mínimo compatible con R2 que guarda los objetos en la tabla public.storage_objects (Neon). */
export function neonBucket(db: Db): R2Bucket {
  return {
    async head(key: string) {
      const [r] = await db.query<Meta>(`SELECT ${META} FROM public.storage_objects WHERE key = $1`, [key]);
      return r ? toObject(r) : null;
    },
    async get(key: string) {
      const [r] = await db.query<Meta & { b64: string }>(`SELECT ${META}, encode(data, 'base64') AS b64 FROM public.storage_objects WHERE key = $1`, [key]);
      if (!r) return null;
      const body = await (await fetch(`data:application/octet-stream;base64,${r.b64.replace(/\s/g, '')}`)).arrayBuffer();
      return { ...toObject(r), body };
    },
    async put(key: string, data: ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
      await db.query(`INSERT INTO public.storage_objects (key, mime, data) VALUES ($1, $2, decode($3, 'base64')) ON CONFLICT (key) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_at = now()`,
        [key, opts?.httpMetadata?.contentType ?? 'application/octet-stream', toBase64(new Uint8Array(data))]);
    },
    async delete(keys: string | string[]) {
      await db.query(`DELETE FROM public.storage_objects WHERE key IN (SELECT jsonb_array_elements_text($1::jsonb))`, [JSON.stringify([keys].flat())]);
    },
    async list({ prefix = '', limit = 1000 }: { prefix?: string; delimiter?: string; limit?: number }) {
      const rows = await db.query<Meta>(`SELECT ${META} FROM public.storage_objects WHERE starts_with(key, $1) ORDER BY key`, [prefix]);
      const folders = new Set<string>();
      const objects = rows.filter((r) => { const slash = r.key.indexOf('/', prefix.length); if (slash >= 0) folders.add(r.key.slice(0, slash + 1)); return slash < 0; });
      return { objects: objects.slice(0, limit).map(toObject), delimitedPrefixes: [...folders], truncated: false };
    },
  } as unknown as R2Bucket;
}
