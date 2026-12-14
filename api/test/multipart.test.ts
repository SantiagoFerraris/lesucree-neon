import { describe, expect, it } from 'vitest';
import { multipartFile } from '../src/multipart';

// Mismo armado que supabase-js: cacheControl y después el archivo en un campo sin nombre.
async function supabaseBody(bytes: Uint8Array, type: string) {
  const form = new FormData();
  form.append('cacheControl', '3600');
  form.append('', new Blob([bytes], { type }), 'alf maicena.jpg');
  const res = new Response(form);
  return { body: new Uint8Array(await res.arrayBuffer()), ct: res.headers.get('content-type')! };
}

describe('multipartFile', () => {
  it('extrae intacto un archivo grande enviado en un campo sin nombre', async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) % 256;
    bytes.set([13, 10, 45, 45, 13, 10, 13, 10], 1000);
    const { body, ct } = await supabaseBody(bytes, 'image/jpeg');
    const f = multipartFile(body, ct)!;
    expect(f.mime).toBe('image/jpeg');
    expect(f.data.length).toBe(bytes.length);
    expect(Buffer.from(f.data).equals(Buffer.from(bytes))).toBe(true);
  });

  it('devuelve null sin archivo o con cuerpo cortado', async () => {
    const { body, ct } = await supabaseBody(new Uint8Array([1, 2, 3]), 'image/png');
    expect(multipartFile(body.subarray(0, body.length - 60), ct)).toBeNull();
    expect(multipartFile(new TextEncoder().encode('nada'), ct)).toBeNull();
  });
});
