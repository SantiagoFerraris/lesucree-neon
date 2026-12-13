export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'disabled';
export type DiscountType = 'percentage' | 'fixed';

export interface ZumbitaRequest {
  id: string;
  customer_name: string;
  email: string | null;
  whatsapp: string | null;
  message: string | null;
  is_zumbita_student: boolean;
  verified_alumna: boolean;
  status: string;
  created_at: string;
}

export interface ProductRow {
  id: string;
  name: string;
  category: string;
  active: boolean;
}

export interface CouponForm {
  code: string;
  discount_type: DiscountType;
  discount_value: string;
  expiration_date: string;
  max_uses: string;
  minimum_purchase_amount: string;
  single_use: boolean;
  product_ids: string[];
}

export const statusStyles: Record<string, string> = {
  pending: 'bg-blush text-espresso',
  approved: 'bg-sage/20 text-emerald-700',
  rejected: 'bg-gray-200 text-warm-gray',
  disabled: 'bg-gray-100 text-warm-gray',
};

export const statusLabels: Record<string, string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  disabled: 'Deshabilitada',
};

export const filterOptions: { key: 'all' | RequestStatus; label: string }[] = [
  { key: 'all', label: 'Todas' },
  { key: 'pending', label: 'Pendientes' },
  { key: 'approved', label: 'Aprobadas' },
  { key: 'rejected', label: 'Rechazadas' },
  { key: 'disabled', label: 'Deshabilitadas' },
];

export const inputClass =
  'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-espresso focus:outline-none focus:ring-2 focus:ring-dusty-pink/30';

export function suggestCode(name: string) {
  const slug = (name || 'ZUM')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 6) || 'ZUM';
  return `ZUMBITA-${slug}-${randomSuffix()}`;
}

// Personal coupon codes act as a private secret: use crypto randomness and 10 chars (server enforces it).
export function randomSuffix(len = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}

export function appendRandomToCode(current: string) {
  const base = (current || '').trim().toUpperCase().replace(/-+$/, '');
  const suffix = randomSuffix();
  if (!base) return `PROMO-${suffix}`;
  return `${base}-${suffix}`;
}

export function formatDate(value: string) {
  return new Date(value).toLocaleDateString('es-AR', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function defaultExpiration() {
  const d = new Date();
  d.setMonth(d.getMonth() + 3);
  return d.toISOString().slice(0, 10);
}

export const CHECKOUT_URL = 'https://lesucreepasteleria.com.ar/pedido';

export function formatExpirationLong(value: string | null) {
  if (!value) return 'Sin vencimiento';
  return new Date(value).toLocaleDateString('es-AR', { day: '2-digit', month: 'long', year: 'numeric' });
}

export function buildWhatsAppMessage(customerName: string, code: string, expirationDate: string | null) {
  const name = (customerName || '').trim();
  return `Hola ${name} ✨\n\nTu beneficio exclusivo para alumnas de Zumbita ya está listo 💕\n\nCódigo: ${code}\n\nPodés aplicarlo directamente al finalizar tu pedido en: ${CHECKOUT_URL}\n\nVálido hasta: ${formatExpirationLong(expirationDate)}\n\n¡Gracias por elegir Le Sucrée Pastelería! ✨`;
}

export interface GeneratedCoupon {
  req: ZumbitaRequest;
  code: string;
  expirationDate: string | null;
}
