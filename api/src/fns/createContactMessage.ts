import type { FnCtx } from './types';
import sendContactNotification from './sendContactNotification';
import { z } from 'zod';


function stripHtmlTags(str: string): string {
  return String(str).replace(/<[^>]*>/g, '');
}

const ContactSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.string().trim().email().max(320).optional()),
  phone: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.string().trim().max(20).optional()),
  message: z.string().trim().min(1).max(1000).transform(stripHtmlTags),
});

export default async function handler(req: Request, c: FnCtx): Promise<Response> {
  const { env } = c;
  const corsHeaders = {} as Record<string, string>;
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const parsed = ContactSchema.safeParse(body);
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { name, email, phone, message } = parsed.data;
    const supabaseAdmin = c.admin;

    // Cleanup old rate limit entries
    try { await supabaseAdmin.rpc('cleanup_old_rate_limits'); } catch { /* ignore */ }

    // Rate limiting: max 3 per identifier per 5 minutes (email if provided, else phone, else name)
    const rateIdentifier = email || phone || name;
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { count } = await supabaseAdmin
      .from('rate_limits')
      .select('*', { count: 'exact', head: true })
      .eq('identifier', rateIdentifier)
      .eq('action_type', 'contact')
      .gte('created_at', fiveMinAgo);

    if (count !== null && count >= 3) {
      return new Response(JSON.stringify({ error: 'Too many requests. Please try again later.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Second limit by IP: a bot that rotates name/email/phone still shares an IP.
    // Generous (8/hour) so several people behind one shared connection are not blocked.
    const ip = c.ip;
    const ipIdentifier = `ip:${ip}`;
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count: ipCount } = await supabaseAdmin
      .from('rate_limits')
      .select('*', { count: 'exact', head: true })
      .eq('identifier', ipIdentifier)
      .eq('action_type', 'contact_ip')
      .gte('created_at', hourAgo);

    if (ipCount !== null && ipCount >= 8) {
      return new Response(JSON.stringify({ error: 'Too many requests. Please try again later.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    await supabaseAdmin.from('rate_limits').insert([
      { identifier: rateIdentifier, action_type: 'contact' },
      { identifier: ipIdentifier, action_type: 'contact_ip' },
    ]);

    // Insert message
    const { data: msg, error: insertError } = await supabaseAdmin
      .from('contact_messages')
      .insert({ name, email: email ?? null, phone: phone ?? null, message })
      .select('id')
      .single();

    if (insertError) {
      console.error('Contact insert error:', insertError);
      return new Response(JSON.stringify({ error: 'Failed to save message' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Server-side notification trigger (no PII in body, only the trusted messageId).
    // Notificación en segundo plano: no demora la respuesta al visitante.
    c.waiter.waitUntil(
      sendContactNotification(new Request('http://internal/notify', { method: 'POST', body: JSON.stringify({ messageId: msg.id }) }), c)
        .catch((e) => console.error('Notification dispatch failed (non-blocking):', e)),
    );

    return new Response(JSON.stringify({ success: true, messageId: msg.id }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Create contact message error:', error);
    return new Response(JSON.stringify({ error: 'Internal error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}
