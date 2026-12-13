import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { z } from 'https://esm.sh/zod@3.25.76';
import { corsFor } from '../_shared/cors.ts';

const FAILURE_MESSAGE = 'No pudimos enviar tu solicitud. Intentá de nuevo.';
const HOURLY_LIMIT = 5;
const ACTION_TYPE = 'zumbita_request';

function stripHtmlTags(str: string): string {
  return String(str).replace(/<[^>]*>/g, '');
}

const RequestSchema = z.object({
  customer_name: z.string().trim().min(1).max(100).transform(stripHtmlTags).pipe(z.string().trim().min(1)),
  email: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.string().trim().email().max(255).optional()),
  whatsapp: z.string().trim().min(1).max(40).transform(stripHtmlTags).pipe(z.string().trim().min(1)),
  message: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.string().trim().max(1000).transform(stripHtmlTags).optional()),
  is_zumbita_student: z.literal(true),
  honeypot: z.string().max(1000).optional(),
});

function rateIdentifiers(req: Request, email: string | undefined, whatsapp: string): string[] {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  return [
    `ip:${ip}`,
    `whatsapp:${whatsapp.replace(/\D/g, '') || whatsapp.toLowerCase()}`,
    ...(email ? [`email:${email.toLowerCase()}`] : []),
  ];
}

function createAdminClient(url: string, key: string, fetcher?: typeof fetch) {
  return createClient(url, key, fetcher ? { global: { fetch: fetcher } } : undefined);
}
type AdminClient = ReturnType<typeof createAdminClient>;

async function handleRequest(req: Request, suppliedClient?: AdminClient): Promise<Response> {
  const corsHeaders = corsFor(req);
  const respond = (body: object, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: FAILURE_MESSAGE }, 405);

  try {
    const parsed = RequestSchema.safeParse(await req.json());
    if (!parsed.success) return respond({ error: FAILURE_MESSAGE }, 400);
    const { customer_name, email, whatsapp, message, is_zumbita_student, honeypot } = parsed.data;
    // The contact handler currently has no server honeypot branch; mirror the
    // existing Zumbita form's silent success without storing a bot submission.
    if (honeypot?.trim()) return respond({ success: true });

    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!suppliedClient && (!url || !key)) return respond({ error: FAILURE_MESSAGE }, 500);
    const admin = suppliedClient ?? createAdminClient(url ?? '', key ?? '');

    // Preserve the contact handler's cleanup/count/insert pattern.
    try { await admin.rpc('cleanup_old_rate_limits'); } catch { /* ignore */ }
    const identifiers = rateIdentifiers(req, email, whatsapp);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    for (const identifier of identifiers) {
      const { count, error } = await admin.from('rate_limits')
        .select('*', { count: 'exact', head: true })
        .eq('identifier', identifier)
        .eq('action_type', ACTION_TYPE)
        .gte('created_at', hourAgo);
      if (error || count === null) return respond({ error: FAILURE_MESSAGE }, 500);
      if (count >= HOURLY_LIMIT) return respond({ error: FAILURE_MESSAGE }, 429);
    }
    const { error: rateError } = await admin.from('rate_limits').insert(
      identifiers.map((identifier) => ({ identifier, action_type: ACTION_TYPE })),
    );
    if (rateError) return respond({ error: FAILURE_MESSAGE }, 500);

    const { data, error: insertError } = await admin.from('zumbita_discount_requests').insert({
      customer_name,
      email: email ?? null,
      whatsapp,
      message: message ?? null,
      is_zumbita_student,
      status: 'pending',
      verified_alumna: false,
    }).select('id').single();
    if (insertError) {
      console.error('Zumbita request insert failed:', insertError.code);
      return respond({ error: FAILURE_MESSAGE }, 500);
    }
    return respond({ success: true, requestId: data.id });
  } catch {
    console.error('Create Zumbita request failed');
    return respond({ error: FAILURE_MESSAGE }, 500);
  }
}

if (import.meta.main) Deno.serve((req) => handleRequest(req));

// Keep regression checks in this function to respect the two-file scope.
if (!import.meta.main && typeof Deno.test === 'function') {
const validRequest = () => ({ customer_name: 'Test', whatsapp: '+54 341 0000000', is_zumbita_student: true });
function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

Deno.test('Zumbita name accepts 1–100 characters only', () => {
  for (const length of [0, 1, 100, 101]) {
    assert(RequestSchema.safeParse({ ...validRequest(), customer_name: 'a'.repeat(length) }).success === (length >= 1 && length <= 100), `name length ${length}`);
  }
});
Deno.test('Zumbita email accepts at most 255 characters', () => {
  for (const length of [255, 256]) {
    const email = `${'a'.repeat(length - 6)}@b.com`;
    assert(RequestSchema.safeParse({ ...validRequest(), email }).success === (length === 255), `email length ${length}`);
  }
});
Deno.test('Zumbita WhatsApp accepts at most 40 characters', () => {
  for (const length of [40, 41]) {
    assert(RequestSchema.safeParse({ ...validRequest(), whatsapp: '1'.repeat(length) }).success === (length === 40), `WhatsApp length ${length}`);
  }
});
Deno.test('Zumbita message accepts at most 1000 characters before stripping HTML', () => {
  assert(RequestSchema.safeParse({ ...validRequest(), message: 'a'.repeat(1000) }).success, '1000 accepted');
  assert(!RequestSchema.safeParse({ ...validRequest(), message: 'a'.repeat(1001) }).success, '1001 rejected');
  const parsed = RequestSchema.parse({ ...validRequest(), message: '<b>Test</b>' });
  assert(parsed.message === 'Test', 'HTML removed');
});
Deno.test('Zumbita rate identifiers use first IP and normalized contacts', () => {
  const req = new Request('https://example.test', { headers: { 'x-forwarded-for': '192.0.2.1, 192.0.2.2' } });
  assert(JSON.stringify(rateIdentifiers(req, 'TEST@EXAMPLE.COM', '+54 341')) === JSON.stringify(['ip:192.0.2.1', 'whatsapp:54341', 'email:test@example.com']), 'identifier normalization');
});
Deno.test('Zumbita sixth request is rejected per IP or either contact; server owns status', async () => {
  for (const exhausted of ['ip:', 'whatsapp:', 'email:', 'none']) {
    let saved: Record<string, unknown> | undefined;
    const client = createAdminClient('https://example.test', 'test-key', async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === 'HEAD') {
          const identifier = url.searchParams.get('identifier')?.slice(3) ?? '';
          return new Response(null, { headers: { 'content-range': `*/${identifier.startsWith(exhausted) ? 5 : 4}` } });
        }
        if (url.pathname.endsWith('/zumbita_discount_requests')) {
          saved = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({ id: 'test-id' }), { headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(null, { status: 204 });
    });
    const req = new Request('https://example.test', { method: 'POST', body: JSON.stringify({ ...validRequest(), email: 'test@example.com', status: 'approved', verified_alumna: true }) });
    const response = await handleRequest(req, client);
    assert(response.status === (exhausted === 'none' ? 200 : 429), `limit ${exhausted}`);
    if (exhausted === 'none') assert(saved?.status === 'pending' && saved?.verified_alumna === false, 'server owns protected fields');
    else assert(!saved, 'rate-limited requests never inserted');
  }
});
Deno.test('Zumbita honeypot succeeds silently without any database calls', async () => {
  const response = await handleRequest(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ ...validRequest(), honeypot: 'bot' }) }));
  assert(response.status === 200, 'honeypot silent success');
});
}