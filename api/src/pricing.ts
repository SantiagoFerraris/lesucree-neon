// Lógica de precios y cupones de supabase/functions/create-order/index.ts, extraída SIN cambiar reglas
// para poder testearla sin base. Cada comentario "orig" indica el tramo equivalente.
import { matchesPersonalCouponContact } from './personalCoupon';

export interface Promo { is_active?: boolean; start_date?: string | null; end_date?: string | null; discount_type?: string; discount_value?: number | string }
export interface PromoLink { product_id: string; promotions: Promo | Promo[] }
export interface Coupon {
  id: string; code: string; is_active: boolean; expiration_date: string | null; max_uses: number | null;
  single_use: boolean; minimum_purchase_amount: number | string | null; discount_type: string; discount_value: number | string;
  zumbita_request_id: string | null;
}
export interface OrderItemIn { productId: string; variantId?: string; quantity: number }
export interface PricedItem { productId: string; productName: string; variantLabel: string | null; quantity: number; unitPrice: number; hasPromo: boolean }

export class OrderError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const fail = (msg: string, status = 400): never => { throw new OrderError(status, msg); };
const toPromos = (l: PromoLink): Promo[] => (Array.isArray(l.promotions) ? l.promotions : [l.promotions]);
// orig comparaba strings ISO ("…+00:00" vs "…Z"); acá se comparan instantes, que es lo que se buscaba.
const promoLive = (p: Promo | undefined, now: number) =>
  !!p?.is_active && !(p.start_date && Date.parse(p.start_date) > now) && !(p.end_date && Date.parse(p.end_date) < now);

export function priceItems(
  items: OrderItemIn[],
  products: { id: string; name: string; price: number | string; active: boolean }[],
  variants: { id: string; product_id: string; label: string; price: number | string }[],
  promoLinks: PromoLink[],
  now = Date.now(),
) {
  const productIds = [...new Set(items.map((i) => i.productId))];
  const variantIds = items.filter((i) => i.variantId).map((i) => i.variantId!);
  if (products.length !== productIds.length) fail('One or more products not found');
  if (products.find((p) => !p.active)) fail('One or more products not found');
  if (variantIds.length > 0 && variants.length !== variantIds.length) fail('One or more variants not found');

  const productMap = new Map(products.map((p) => [p.id, p]));
  const variantMap = new Map(variants.map((v) => [v.id, v]));
  const withPromo = new Set<string>();
  promoLinks.forEach((l) => toPromos(l).forEach((p) => { if (promoLive(p, now)) withPromo.add(l.product_id); }));

  let subtotal = 0;
  const orderItems: PricedItem[] = items.map((item) => {
    const product = productMap.get(item.productId)!;
    let unitPrice = Number(product.price);
    let variantLabel: string | null = null;
    let hasPromo = false;
    if (item.variantId) {
      const variant = variantMap.get(item.variantId)!;
      if (variant.product_id !== item.productId) throw new Error('Variant does not belong to product');
      unitPrice = Number(variant.price);
      variantLabel = variant.label;
    }
    if (withPromo.has(item.productId)) {
      let best = unitPrice;
      promoLinks.forEach((l) => {
        if (l.product_id !== item.productId) return;
        toPromos(l).forEach((promo) => {
          if (!promoLive(promo, now)) return;
          let c = unitPrice;
          if (promo.discount_type === 'percentage') c = unitPrice * (1 - Number(promo.discount_value) / 100);
          else if (promo.discount_type === 'fixed') c = unitPrice - Number(promo.discount_value);
          c = Math.max(0, Math.round(c));
          if (c < best) best = c;
        });
      });
      if (best < unitPrice) { unitPrice = best; hasPromo = true; }
    }
    subtotal += unitPrice * item.quantity;
    return { productId: item.productId, productName: product.name, variantLabel, quantity: item.quantity, unitPrice, hasPromo };
  });
  return { orderItems, subtotal: Math.round(subtotal * 100) / 100 };
}

export interface CouponCtx {
  coupon: Coupon | null; zumbita: { email?: string | null; whatsapp?: string | null } | null;
  used: number; prev: number; allowed: string[];
}

/** Devuelve el descuento o lanza OrderError con los mismos mensajes que la función original. */
export function applyCoupon(
  ctx: CouponCtx, orderItems: PricedItem[], subtotal: number,
  customer: { email: string | null; phone: string }, customerKey: string, now = Date.now(),
) {
  const { coupon } = ctx;
  if (!coupon) return fail('El código de descuento no existe.');
  if (!coupon.is_active) return fail('Este cupón ya no está activo.');
  if (coupon.expiration_date && Date.parse(coupon.expiration_date) < now) return fail('Este cupón está vencido.');
  if (coupon.zumbita_request_id &&
      !matchesPersonalCouponContact(customer, { email: ctx.zumbita?.email, phone: ctx.zumbita?.whatsapp })) {
    return fail('El código de descuento no existe.');
  }
  if (coupon.max_uses != null && ctx.used >= coupon.max_uses) return fail('Este cupón alcanzó el límite de usos.');
  if (coupon.single_use && customerKey && ctx.prev > 0) return fail('Ya usaste este cupón anteriormente.');

  const allowedSet = new Set(ctx.allowed);
  const restricts = allowedSet.size > 0;
  let eligible = 0;
  orderItems.forEach((oi) => {
    if (oi.hasPromo) return;
    if (restricts && !allowedSet.has(oi.productId)) return;
    eligible += oi.unitPrice * oi.quantity;
  });
  if (eligible <= 0) return fail('Este cupón no aplica a los productos del carrito (algunos ya tienen promoción activa).');
  if (coupon.minimum_purchase_amount && subtotal < Number(coupon.minimum_purchase_amount)) {
    return fail(`Compra mínima de $${Number(coupon.minimum_purchase_amount).toLocaleString('es-AR')} para usar este cupón.`);
  }
  let discount = coupon.discount_type === 'percentage'
    ? Math.round(eligible * (Number(coupon.discount_value) / 100))
    : Math.min(eligible, Math.round(Number(coupon.discount_value)));
  discount = Math.max(0, discount);
  return { couponId: coupon.id, couponCode: coupon.code, discountAmount: discount };
}

export function depositPercentage(settings: { key: string; value: string | null }[]) {
  let pct = 50;
  const m: Record<string, string> = {};
  settings.forEach((r) => { m[r.key] = r.value ?? ''; });
  const min = Number(m.min_deposit_percentage || 30);
  const max = Number(m.max_deposit_percentage || 70);
  if (pct < min) pct = min;
  if (pct > max) pct = max;
  return pct;
}
