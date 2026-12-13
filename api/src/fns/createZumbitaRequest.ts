import type { FnCtx } from './types';
import { z } from 'zod';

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

function rateIdentifiers(ip: string, email: string | undefined, whatsapp: string): string[] {
  return [
    `ip:${ip}`,
    `whatsapp:${whatsapp.replace(/\D/g, '') || whatsapp.toLowerCase()}`,
    ...(email ? [`email:${email.toLowerCase()}`] : []),
  ];
}


export default async function handler(req: Request, c: FnCtx): Promise<Response> {
  const corsHeaders: Record<string, string> = {};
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

    const admin = c.admin;

    // Preserve the contact handler's cleanup/count/insert pattern.
    try { await admin.rpc('cleanup_old_rate_limits'); } catch { /* ignore */ }
    const identifiers = rateIdentifiers(c.ip, email, whatsapp);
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

