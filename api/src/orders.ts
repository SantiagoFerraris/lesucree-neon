import { z } from 'zod';
import type { Db } from './db';
import { applyCoupon, depositPercentage, OrderError, priceItems, type Coupon, type PromoLink } from './pricing';

// Mismo schema que supabase/functions/create-order/index.ts
const OrderItemSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().optional(),
  quantity: z.number().int().min(1).max(100),
});
export const OrderSchema = z.object({
  customerName: z.string().trim().min(1).max(200),
  customerPhone: z.string().trim().min(7).max(20),
  customerEmail: z.string().trim().email().max(255).optional().or(z.literal('')),
  desiredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  preferredTime: z.string().min(1).max(50),
  notes: z.string().max(1000).optional().default(''),
  giftMessage: z.string().max(200).optional(),
  items: z.array(OrderItemSchema).min(1).max(50),
  couponCode: z.string().trim().min(1).max(50).optional(),
});

const normalizePhone = (p: string | null | undefined) => (p || '').replace(/\D/g, '');

interface Prefetch {
  blocked: { reason: string | null } | null;
  settings: { key: string; value: string | null }[];
  day_count: number; id_count: number; ip_count: number;
  products: { id: string; name: string; price: number; active: boolean }[];
  variants: { id: string; product_id: string; label: string; price: number }[];
  promos: PromoLink[];
  coupon: Coupon | null;
  zumbita: { email: string | null; whatsapp: string | null } | null;
  coupon_used: number; coupon_prev: number; coupon_allowed: string[];
}

export interface CreateOrderResult {
  success: true; orderId: string; subtotal: number; discountAmount: number; couponCode: string | null;
  total: number; items: ReturnType<typeof priceItems>['orderItems'];
}

/**
 * Equivalente a supabase/functions/create-order. 2 viajes a la base (prefetch + place) en vez de ~6.
 * Lanza OrderError(status, mensaje) para los rechazos de negocio.
 * Diferencia conocida (heredada de create_order_prefetch): los intentos solo se registran en
 * rate_limits si pasan fecha bloqueada/cupo diario/límite por identificador; la versión Deno los registraba antes.
 */
export async function createOrder(db: Db, input: z.infer<typeof OrderSchema>, clientIp: string, now = new Date()): Promise<CreateOrderResult> {
  const { customerName, customerPhone, customerEmail: rawEmail, desiredDate, preferredTime, notes, giftMessage, items, couponCode } = input;
  const customerEmail = rawEmail && rawEmail.trim() ? rawEmail.trim() : null;
  const rateLimitId = customerEmail || normalizePhone(customerPhone) || 'anon';
  const customerKey = customerEmail || normalizePhone(customerPhone);

  // Fecha mínima: hoy + 2 días en Argentina (igual que el original)
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now).split('-').map(Number);
  if (new Date(desiredDate + 'T00:00:00') < new Date(y, m - 1, d + 2)) throw new OrderError(400, 'Desired date must be at least 2 days from now');

  const productIds = [...new Set(items.map((i) => i.productId))];
  const variantIds = items.filter((i) => i.variantId).map((i) => i.variantId!);

  // Viaje 1: todas las lecturas + registro de rate limit
  const [pf] = await db.query<{ r: Prefetch }>(
    `SELECT create_order_prefetch($1::date, $2, $3, $4::uuid[], $5::uuid[], $6, $7) AS r`,
    [desiredDate, rateLimitId, clientIp, productIds, variantIds,
      couponCode ? couponCode.replace(/[\\%_]/g, (c) => `\\${c}`) : null, customerKey || null],
  );
  const r = pf.r;

  if (r.blocked) throw new OrderError(400, `No tomamos pedidos para esa fecha${r.blocked.reason ? ` (${r.blocked.reason})` : ''}. Elegí otro día, por favor.`);
  const maxRaw = r.settings.find((s) => s.key === 'max_orders_per_day')?.value;
  const maxPerDay = /^\d+$/.test((maxRaw || '').trim()) ? Number(maxRaw!.trim()) : null;
  if (maxPerDay !== null && r.day_count >= maxPerDay) throw new OrderError(400, 'Ya no tenemos lugar para pedidos en esa fecha. Elegí otro día, por favor.');
  if (r.id_count >= 5) throw new OrderError(429, 'Too many requests. Please try again later.');
  if (r.ip_count >= 10) throw new OrderError(429, 'Too many requests. Please try again later.');

  const { orderItems, subtotal } = priceItems(items, r.products, r.variants, r.promos, now.getTime());

  let couponId: string | null = null;
  let discountAmount = 0;
  let appliedCouponCode: string | null = null;
  if (couponCode) {
    const c = applyCoupon(
      { coupon: r.coupon, zumbita: r.zumbita, used: r.coupon_used, prev: r.coupon_prev, allowed: r.coupon_allowed },
      orderItems, subtotal, { email: customerEmail, phone: customerPhone }, customerKey, now.getTime(),
    );
    couponId = c.couponId; appliedCouponCode = c.couponCode; discountAmount = c.discountAmount;
  }
  const total = Math.max(0, Math.round((subtotal - discountAmount) * 100) / 100);
  const orderId = crypto.randomUUID();

  // Viaje 2: inserta pedido + canje atómico del cupón (rollback del pedido si el canje falla)
  const [pl] = await db.query<{ r: { ok: boolean; error?: string } }>(
    `SELECT create_order_place($1::jsonb, $2::uuid, $3) AS r`,
    [JSON.stringify({
      id: orderId, customer_name: customerName, customer_phone: customerPhone, customer_email: customerEmail,
      desired_date: desiredDate, preferred_time: preferredTime, notes: notes || null,
      gift_message: giftMessage && giftMessage.trim() ? giftMessage.trim() : null,
      items: orderItems, subtotal, coupon_id: couponId, discount_amount: discountAmount, total,
      deposit_percentage: depositPercentage(r.settings), deposit_amount: null, is_deposit_confirmed: false,
    }), couponId, couponId ? (customerEmail || normalizePhone(customerPhone) || null) : null],
  );
  if (!pl.r.ok) throw new OrderError(400, 'Este cupón alcanzó el límite de usos.');

  return { success: true, orderId, subtotal, discountAmount, couponCode: appliedCouponCode, total, items: orderItems };
}
