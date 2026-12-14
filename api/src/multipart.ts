// supabase-js sube archivos con `FormData.append('', archivo)` (campo sin nombre). El parser `request.formData()` de
// Workers rechaza esas partes ("missing a name"), así que el archivo se extrae acá.
const HEADERS_END = [13, 10, 13, 10];

/** Posición de `needle` en `hay` desde `from`; `indexOf` nativo salta hasta cada candidato. */
function find(hay: Uint8Array, needle: ArrayLike<number>, from: number): number {
  for (let i = hay.indexOf(needle[0], from); i >= 0; i = hay.indexOf(needle[0], i + 1)) {
    let j = 1;
    while (j < needle.length && hay[i + j] === needle[j]) j++;
    if (j === needle.length) return i;
  }
  return -1;
}

/** Devuelve la primera parte con `filename`, o null si el cuerpo no es un multipart válido. */
export function multipartFile(body: Uint8Array, contentType: string): { data: Uint8Array; mime: string } | null {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!m) return null;
  const enc = new TextEncoder();
  const first = enc.encode(`--${m[1] ?? m[2]}`);
  const next = enc.encode(`\r\n--${m[1] ?? m[2]}`);
  let at = find(body, first, 0);
  if (at < 0) return null;
  at += first.length;
  while (body[at] === 13 && body[at + 1] === 10) {
    const headersEnd = find(body, HEADERS_END, at);
    if (headersEnd < 0) return null;
    const headers = new TextDecoder().decode(body.subarray(at + 2, headersEnd));
    const start = headersEnd + 4;
    const end = find(body, next, start);
    if (end < 0) return null;
    if (/^content-disposition:[^\r\n]*;\s*filename=/im.test(headers)) {
      const mime = /^content-type:\s*([^\r\n]+)/im.exec(headers)?.[1].trim() ?? 'application/octet-stream';
      return { data: body.slice(start, end), mime };
    }
    at = end + next.length;
  }
  return null;
}
