import type { Env } from './fns/types';

/** Envío por Resend (HTTP). Sin RESEND_API_KEY solo se registra en el log (igual que las funciones originales). */
export async function sendMail(env: Env, m: { to: string; subject: string; html: string }): Promise<boolean> {
  if (!env.RESEND_API_KEY) { console.log('RESEND_API_KEY no configurada; correo no enviado:', m.subject); return false; }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || 'Le Sucrée <onboarding@resend.dev>', to: [m.to], subject: m.subject, html: m.html }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) console.error('Resend error', res.status, await res.text());
  return res.ok;
}
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
