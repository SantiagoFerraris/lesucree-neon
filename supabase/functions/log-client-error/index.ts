import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3.25.76';
import { corsFor } from '../_shared/cors.ts';

export const ReportSchema = z.object({
  message: z.string().trim().min(1).max(500),
  stack: z.string().max(2000).optional(),
  path: z.string().max(200),
  user_agent: z.string().max(200).optional(),
}).strict();

export function redact(value: string): string {
  return value
    .replace(/\?[^\s#]*/g, '')
    .replace(/#[^\s]*/g, '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[redacted]');
}

export function sanitizePath(path: string): string {
  let value = path.split(/[?#]/, 1)[0];
  try { value = decodeURIComponent(value); } catch { /* Keep malformed paths as text. */ }
  return redact(value).slice(0, 200);
}

export async function handleRequest(req: Request): Promise<Response> {
  const headers = { ...corsHeaders, ...corsFor(req), 'Content-Type': 'application/json' };
  const respond = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return respond(405, { error: 'Method not allowed' });
  try {
    // Bound the body before parsing; content-length alone is not trustworthy.
    const reader = req.body?.getReader();
    if (!reader) return respond(400, { error: 'Invalid report' });
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 16384) {
        await reader.cancel();
        return respond(413, { error: 'Report too large' });
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { return respond(400, { error: 'Invalid report' }); }
    const parsed = ReportSchema.safeParse(body);
    if (!parsed.success) return respond(400, { error: 'Invalid report' });
    const ip = (req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || req.headers.get('x-real-ip')?.trim() || 'unknown').slice(0, 128);
    // Hash identifiers so raw IP addresses are not stored in rate_limits.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
    const identifier = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) return respond(503, { error: 'Reporting unavailable' });
    const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: allowed, error: limitError } = await admin.rpc('consume_client_error_limit', { ip_identifier: identifier });
    if (limitError) return respond(503, { error: 'Reporting unavailable' });
    if (!allowed) return respond(429, { error: 'Too many reports' });
    const { error } = await admin.from('client_errors').insert({
      message: redact(parsed.data.message).slice(0, 500),
      stack: parsed.data.stack ? redact(parsed.data.stack).slice(0, 2000) : null,
      path: sanitizePath(parsed.data.path),
      user_agent: parsed.data.user_agent ? redact(parsed.data.user_agent).slice(0, 200) : null,
    });
    if (error) return respond(503, { error: 'Reporting unavailable' });
    return respond(200, { ok: true });
  } catch {
    return respond(500, { error: 'Reporting unavailable' });
  }
}

if (import.meta.main) Deno.serve(handleRequest);