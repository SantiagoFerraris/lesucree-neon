import { normalizeWhatsAppPhone } from '@/lib/whatsapp';

export function validateArgentineMobile(input: string): { valid: boolean; normalized: string | null; reason?: string } {
  const cleaned = input.trim().replace(/^'/, '').replace(/[\s\-()+]/g, '');
  const normalized = normalizeWhatsAppPhone(cleaned);
  if (/^\d+$/.test(cleaned) && /^549\d{10}$/.test(normalized)) {
    return { valid: true, normalized };
  }
  return { valid: false, normalized: null, reason: 'Ingresá el número con característica, sin 0 ni 15 (ej: 341 3598778)' };
}