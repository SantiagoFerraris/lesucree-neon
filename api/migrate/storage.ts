import sharp from 'sharp';
import type { Source } from './source';
import { VARIANT_WIDTHS } from '../src/storage';
import type { Db } from '../src/db';
import { neonBucket } from '../src/neonBucket';

export interface Sink { put(key: string, body: Uint8Array, contentType: string): Promise<void>; has?(key: string): Promise<boolean> }
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const BUCKETS = ['product-images', 'site-images', 'instagram-images'];
export const widthsFor = (path: string) => (/^(hero|historia)\//.test(path) ? [640, 1000, 1400] : [400, 600, 800]);

export interface StorageReport { bucket: string; objects: number; bytes: number; uploaded: number; variants: number; skipped: { path: string; reason: string }[] }

/** Copia cada objeto a R2 ("<bucket>/<ruta>") y genera las variantes WebP ("_v/<ancho>/<bucket>/<ruta>.webp"). */
export async function migrateStorage(src: Source, sink: Sink | null, log: (s: string) => void = () => {}): Promise<StorageReport[]> {
  const out: StorageReport[] = [];
  for (const bucket of BUCKETS) {
    const list = await src.listStorage(bucket).catch((e) => { log(`! ${bucket}: ${e.message}`); return []; });
    const rep: StorageReport = { bucket, objects: list.length, bytes: list.reduce((a, o) => a + o.size, 0), uploaded: 0, variants: 0, skipped: [] };
    log(`${bucket}: ${rep.objects} objetos, ${(rep.bytes / 1048576).toFixed(1)} MB`);
    if (sink) for (const o of list) {
      try {
        const { data, contentType } = await src.download(bucket, o.path);
        const ct = contentType.split(';')[0];
        if (!ALLOWED.has(ct)) { rep.skipped.push({ path: o.path, reason: `tipo ${ct}` }); continue; }
        if (data.byteLength > 5 * 1048576) { rep.skipped.push({ path: o.path, reason: 'más de 5 MB' }); continue; }
        const buf = new Uint8Array(data);
        await sink.put(`${bucket}/${o.path}`, buf, ct); rep.uploaded++;
        const meta = await sharp(buf).metadata();
        for (const w of widthsFor(o.path)) {
          if (!VARIANT_WIDTHS.includes(w)) continue;
          if ((meta.width ?? 0) < w && w !== widthsFor(o.path)[0]) continue;
          const webp = await sharp(buf).rotate().resize({ width: Math.min(w, meta.width ?? w), withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
          await sink.put(`_v/${w}/${bucket}/${o.path}.webp`, new Uint8Array(webp), 'image/webp'); rep.variants++;
        }
      } catch (e) { rep.skipped.push({ path: o.path, reason: (e as Error).message.slice(0, 80) }); }
    }
    out.push(rep);
  }
  return out;
}

/** Sink que guarda las imágenes en la tabla public.storage_objects de Neon (sin R2). */
export function neonSink(db: Db): Sink { const bucket = neonBucket(db); return { put: async (key, body, ct) => { await bucket.put(key, body, { httpMetadata: { contentType: ct } }); } }; }

/** Sink de R2 por API S3 (credenciales de R2 en variables de entorno de tu máquina). */
export async function r2Sink(): Promise<Sink> {
  const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET = 'lesucree-images' } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) throw new Error('Faltan R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY');
  const s3 = new S3Client({ region: 'auto', endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY } });
  return { put: async (key, body, ct) => { await s3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: body, ContentType: ct, CacheControl: 'public, max-age=3600' })); } };
}
