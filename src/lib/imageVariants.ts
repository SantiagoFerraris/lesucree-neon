import { supabase } from '@/integrations/supabase/client';

/**
 * El storage sobre R2 no redimensiona al vuelo (el Worker gratis no tiene CPU para eso): al subir una imagen,
 * el navegador del admin genera las variantes WebP que usa el sitio y las sube a `_v/<ancho>/<bucket>/<ruta>.webp`.
 * El Worker sirve la variante más cercana en /storage/v1/render/image/... y, si no existe, la original.
 * Con Supabase (modo legacy) no hace nada: Supabase transforma solo.
 */
const ENABLED = !String(import.meta.env.VITE_SUPABASE_URL ?? '').includes('supabase.co');

export function variantWidthsFor(path: string): number[] {
  return /^(hero|historia)\//.test(path) ? [640, 1000, 1400] : [400, 600, 800];
}

async function toWebp(bitmap: ImageBitmap, width: number): Promise<Blob | null> {
  const w = Math.min(width, bitmap.width);
  const h = Math.round(bitmap.height * (w / bitmap.width));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, w, h);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/webp', 0.8));
}

/** Mejor esfuerzo: si falla alguna variante, el sitio usa la original. Devuelve cuántas subió. */
export async function uploadImageVariants(bucket: string, path: string, source: Blob): Promise<number> {
  if (!ENABLED) return 0;
  let uploaded = 0;
  try {
    const bitmap = await createImageBitmap(source);
    for (const width of variantWidthsFor(path)) {
      if (bitmap.width <= width && width !== variantWidthsFor(path)[0]) continue; // no agrandar
      const blob = await toWebp(bitmap, width);
      if (!blob) continue;
      const { error } = await supabase.storage.from(bucket).upload(`_v/${width}/${bucket}/${path}.webp`, blob, { upsert: true, contentType: 'image/webp' });
      if (!error) uploaded++;
    }
    bitmap.close();
  } catch (e) { console.warn('No se pudieron generar variantes de imagen', e); }
  return uploaded;
}
