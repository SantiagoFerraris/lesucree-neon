import { describe, expect, it } from 'vitest';
import { appendRandomToCode, buildWhatsAppMessage, formatExpirationLong, suggestCode } from './helpers';

describe('zumbita helpers', () => {
  it('suggests a code from the customer name without accents or symbols', () => {
    expect(suggestCode('María-José Pérez')).toMatch(/^ZUMBITA-MARIAJ-[A-Z2-9]{10}$/);
    expect(suggestCode('')).toMatch(/^ZUMBITA-ZUM-[A-Z2-9]{10}$/);
  });

  it('appends a random suffix to an existing code', () => {
    expect(appendRandomToCode('promo--')).toMatch(/^PROMO-[A-Z2-9]{10}$/);
    expect(appendRandomToCode('')).toMatch(/^PROMO-[A-Z2-9]{10}$/);
  });

  it('builds the WhatsApp message with name, code and expiration', () => {
    const msg = buildWhatsAppMessage(' Ana ', 'ZUM-1', null);
    expect(msg).toContain('Hola Ana');
    expect(msg).toContain('Código: ZUM-1');
    expect(formatExpirationLong(null)).toBe('Sin vencimiento');
  });
});
