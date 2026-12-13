import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { z } from 'https://esm.sh/zod@3.25.76';
import { corsFor } from '../_shared/cors.ts';
import { matchesPersonalCouponContact } from '../_shared/personalCoupon.ts';


const OrderItemSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().optional(),
  quantity: z.number().int().min(1).max(100),
});

const OrderSchema = z.object({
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

function normalizePhone(p: string | null | undefined): string {
  return (p || '').replace(/\D/g, '');
}

Deno.serve(async (req) => {
  const corsHeaders = corsFor(req);
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const parsed = OrderSchema.safeParse(body);
    if (!parsed.success) {
      return new Response(JSON.stringify({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { customerName, customerPhone, customerEmail: rawEmail, desiredDate, preferredTime, notes, giftMessage, items, couponCode } = parsed.data;
    const customerEmail = (rawEmail && rawEmail.trim()) ? rawEmail.trim() : null;
    const rateLimitId = customerEmail || normalizePhone(customerPhone) || 'anon';

    const baFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' });
    const [baY, baM, baD] = baFormatter.format(new Date()).split('-').map(Number);
    const minDate = new Date(baY, baM - 1, baD + 2);
    const requestedDate = new Date(desiredDate + 'T00:00:00');
    if (requestedDate < minDate) {
      return new Response(JSON.stringify({ error: 'Desired date must be at least 2 days from now' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Step timings (visible in the function logs) to spot slow blocks.
    const t0 = performance.now();
    let tLast = t0;
    const mark = (step: string) => {
      const now = performance.now();
      console.log(`[create-order] ${step}: ${Math.round(now - tLast)}ms (total ${Math.round(now - t0)}ms)`);
      tLast = now;
    };

    const productIds = [...new Set(items.map(i => i.productId))];
    const variantIds = items.filter(i => i.variantId).map(i => i.variantId!);
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const nowIso = new Date().toISOString();

    // Expired rate-limit rows are purged in the background; the counts below
    // only look at the last 10 minutes so they don't depend on it.
    Promise.resolve(supabaseAdmin.rpc('cleanup_old_rate_limits')).catch(() => { /* ignore */ });

    // Per-query timing: the slowest one dominates the parallel step.
    const timed = async <T,>(name: string, fn: () => PromiseLike<T>): Promise<T> => {
      const q0 = performance.now();
      try { return await fn(); } finally { console.log(`[create-order]   q ${name}: ${Math.round(performance.now() - q0)}ms`); }
    };

    // All independent reads run at once (read-only: no side effects before validation).
    const [
      { data: blocked },
      { count: dayCount },
      { count },
      { count: ipCount, error: ipCountError },
      { data: products },
      variantsRes,
      { data: activePromoLinks },
      cfgRes,
      couponRes,
    ] = await Promise.all([
      timed('blocked_dates', () => supabaseAdmin.from('blocked_dates').select('reason').eq('date', desiredDate).maybeSingle()),
      timed('orders_day_count', () => supabaseAdmin.from('orders').select('id', { count: 'exact', head: true })
        .eq('desired_date', desiredDate).neq('status', 'cancelled')),
      timed('rate_limit_id_count', () => supabaseAdmin.from('rate_limits').select('*', { count: 'exact', head: true })
        .eq('identifier', rateLimitId).eq('action_type', 'order').gte('created_at', tenMinAgo)),
      timed('rate_limit_ip_count', () => supabaseAdmin.from('rate_limits').select('*', { count: 'exact', head: true })
        .eq('identifier', clientIp).eq('action_type', 'order_ip').gte('created_at', tenMinAgo)),
      timed('products', () => supabaseAdmin.from('products').select('id, name, price, active').in('id', productIds)),
      variantIds.length > 0
        ? timed('variants', () => supabaseAdmin.from('product_variants').select('id, product_id, label, price').in('id', variantIds))
        : Promise.resolve({ data: [] as any[] }),
      // Active promotions, to know which products have promo pricing (no stacking)
      timed('promotions', () => supabaseAdmin.from('promotion_products')
        .select('product_id, promotions!inner(id, is_active, start_date, end_date, discount_type, discount_value)')
        .in('product_id', productIds)),
      timed('site_settings', () => supabaseAdmin.from('site_settings').select('key, value')
        .in('key', ['max_orders_per_day', 'min_deposit_percentage', 'max_deposit_percentage'])),
      couponCode
        // Escape LIKE metacharacters so user input cannot act as a wildcard pattern
        ? timed('coupon', () => supabaseAdmin.from('coupons').select('*').ilike('code', couponCode.replace(/[\\%_]/g, (m: string) => `\\${m}`)).maybeSingle())
        : Promise.resolve({ data: null as any }),
    ]);
    mark('parallel reads');

    // Date availability: blocked dates and daily capacity (dates are Argentina calendar days)
    if (blocked) {
      return new Response(JSON.stringify({ error: `No tomamos pedidos para esa fecha${blocked.reason ? ` (${blocked.reason})` : ''}. Elegí otro día, por favor.` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const maxSettingValue = ((cfgRes.data || []) as any[]).find((r) => r.key === 'max_orders_per_day')?.value;
    const maxPerDay = /^\d+$/.test((maxSettingValue || '').trim()) ? Number(maxSettingValue!.trim()) : null;
    if (maxPerDay !== null && (dayCount ?? 0) >= maxPerDay) {
      return new Response(JSON.stringify({ error: 'Ya no tenemos lugar para pedidos en esa fecha. Elegí otro día, por favor.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (count !== null && count >= 5) {
      return new Response(JSON.stringify({ error: 'Too many requests. Please try again later.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    // Record both attempts with ONE insert, started now (so failed attempts still count toward
    // the limits) but not awaited: it completes while the rest of the validation runs.
    const rateInsert = Promise.resolve(supabaseAdmin.from('rate_limits').insert([
      { identifier: rateLimitId, action_type: 'order' },
      { identifier: clientIp, action_type: 'order_ip' },
    ])).then(({ error }) => { if (error) console.error('Rate limit insert error:', error); })
      .catch((e) => console.error('Rate limit insert failed:', e));
    // deno-lint-ignore no-explicit-any
    const edgeRuntime = (globalThis as any).EdgeRuntime;
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(rateInsert);

    if (ipCountError) throw ipCountError;
    if (ipCount !== null && ipCount >= 10) {
      return new Response(JSON.stringify({ error: 'Too many requests. Please try again later.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    mark('rate limit checks');

    if (!products || products.length !== productIds.length) {
      return new Response(JSON.stringify({ error: 'One or more products not found' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const inactiveProduct = products.find(p => !p.active);
    if (inactiveProduct) {
      return new Response(JSON.stringify({ error: 'One or more products not found' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const variants: any[] = variantsRes.data || [];
    if (variantIds.length > 0 && variants.length !== variantIds.length) {
      return new Response(JSON.stringify({ error: 'One or more variants not found' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const productMap = new Map(products.map(p => [p.id, p]));
    const variantMap = new Map(variants.map(v => [v.id, v]));

    const productsWithPromo = new Set<string>();
    (activePromoLinks || []).forEach((link: any) => {
      const promos: any[] = Array.isArray(link.promotions) ? link.promotions : [link.promotions];
      promos.forEach((promo: any) => {
        if (!promo?.is_active) return;
        if (promo.start_date && promo.start_date > nowIso) return;
        if (promo.end_date && promo.end_date < nowIso) return;
        productsWithPromo.add(link.product_id);
      });
    });

    // Build verified order items applying promo pricing first
    let subtotal = 0;
    const orderItems = items.map(item => {
      const product = productMap.get(item.productId)!;
      let unitPrice = Number(product.price);
      let variantLabel: string | null = null;
      let hasPromo = false;

      if (item.variantId) {
        const variant = variantMap.get(item.variantId)!;
        if (variant.product_id !== item.productId) {
          throw new Error(`Variant does not belong to product`);
        }
        unitPrice = Number(variant.price);
        variantLabel = variant.label;
      }

      // Apply promotion if exists (best discount)
      if (productsWithPromo.has(item.productId)) {
        let bestPromoPrice = unitPrice;
        (activePromoLinks || []).forEach((link: any) => {
          if (link.product_id !== item.productId) return;
          const promos: any[] = Array.isArray(link.promotions) ? link.promotions : [link.promotions];
          promos.forEach((promo: any) => {
            if (!promo?.is_active) return;
            if (promo.start_date && promo.start_date > nowIso) return;
            if (promo.end_date && promo.end_date < nowIso) return;
            let candidate = unitPrice;
            if (promo.discount_type === 'percentage') candidate = unitPrice * (1 - Number(promo.discount_value) / 100);
            else if (promo.discount_type === 'fixed') candidate = unitPrice - Number(promo.discount_value);
            candidate = Math.max(0, Math.round(candidate));
            if (candidate < bestPromoPrice) bestPromoPrice = candidate;
          });
        });
        if (bestPromoPrice < unitPrice) {
          unitPrice = bestPromoPrice;
          hasPromo = true;
        }
      }

      subtotal += unitPrice * item.quantity;

      return {
        productId: item.productId,
        productName: product.name,
        variantLabel,
        quantity: item.quantity,
        unitPrice,
        hasPromo,
      };
    });

    subtotal = Math.round(subtotal * 100) / 100;

    // Validate & apply coupon (no stacking on promo-priced items)
    let couponId: string | null = null;
    let discountAmount = 0;
    let appliedCouponCode: string | null = null;

    if (couponCode) {
      const coupon = couponRes.data;

      if (!coupon) {
        return new Response(JSON.stringify({ error: 'El código de descuento no existe.' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      if (!coupon.is_active) {
        return new Response(JSON.stringify({ error: 'Este cupón ya no está activo.' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      if (coupon.expiration_date && new Date(coupon.expiration_date) < new Date()) {
        return new Response(JSON.stringify({ error: 'Este cupón está vencido.' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Coupon-related reads are independent: run them together, evaluate in the original order.
      const customerKey = customerEmail || normalizePhone(customerPhone);
      const [zRes, usedRes, prevRes, allowedRes] = await Promise.all([
        coupon.zumbita_request_id
          ? supabaseAdmin.from('zumbita_discount_requests').select('email, whatsapp').eq('id', coupon.zumbita_request_id).maybeSingle()
          : Promise.resolve({ data: null as any }),
        coupon.max_uses != null
          ? supabaseAdmin.from('coupon_usage').select('*', { count: 'exact', head: true }).eq('coupon_id', coupon.id)
          : Promise.resolve({ count: 0 as number | null }),
        (coupon.single_use && customerKey)
          ? supabaseAdmin.from('coupon_usage').select('*', { count: 'exact', head: true }).eq('coupon_id', coupon.id).eq('customer_id', customerKey)
          : Promise.resolve({ count: 0 as number | null }),
        supabaseAdmin.from('coupon_products').select('product_id').eq('coupon_id', coupon.id),
      ]);
      mark('coupon reads');

      // Zumbita personal coupon: must match BOTH phone and email of the original requester
      if (coupon.zumbita_request_id) {
        const zReq = zRes.data;
        if (!matchesPersonalCouponContact({ email: customerEmail, phone: customerPhone }, { email: zReq?.email, phone: zReq?.whatsapp })) {
          return new Response(JSON.stringify({ error: 'El código de descuento no existe.' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      // Usage limits
      if (coupon.max_uses != null) {
        const usedCount = usedRes.count;
        if ((usedCount ?? 0) >= coupon.max_uses) {
          return new Response(JSON.stringify({ error: 'Este cupón alcanzó el límite de usos.' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      // Single-use per customer (prefer email, fallback to normalized phone)
      if (coupon.single_use && customerKey) {
        const prevUse = prevRes.count;
        if ((prevUse ?? 0) > 0) {
          return new Response(JSON.stringify({ error: 'Ya usaste este cupón anteriormente.' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      // Allowed products restriction
      const allowed = allowedRes.data;
      const allowedSet = new Set((allowed || []).map((r: any) => r.product_id));
      const restrictsProducts = allowedSet.size > 0;

      // Eligible amount = items NOT on promo, AND (if restricted) in allowed list
      let eligibleAmount = 0;
      orderItems.forEach(oi => {
        if (oi.hasPromo) return; // no stacking
        if (restrictsProducts && !allowedSet.has(oi.productId)) return;
        eligibleAmount += oi.unitPrice * oi.quantity;
      });

      if (eligibleAmount <= 0) {
        return new Response(JSON.stringify({ error: 'Este cupón no aplica a los productos del carrito (algunos ya tienen promoción activa).' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (coupon.minimum_purchase_amount && subtotal < Number(coupon.minimum_purchase_amount)) {
        return new Response(JSON.stringify({ error: `Compra mínima de $${Number(coupon.minimum_purchase_amount).toLocaleString('es-AR')} para usar este cupón.` }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Compute discount on eligible amount only
      if (coupon.discount_type === 'percentage') {
        discountAmount = Math.round(eligibleAmount * (Number(coupon.discount_value) / 100));
      } else {
        discountAmount = Math.min(eligibleAmount, Math.round(Number(coupon.discount_value)));
      }
      discountAmount = Math.max(0, discountAmount);
      couponId = coupon.id;
      appliedCouponCode = coupon.code;
    }

    const finalTotal = Math.max(0, Math.round((subtotal - discountAmount) * 100) / 100);

    // Compute default deposit (50%) using configured range as bounds
    let depositPercentage = 50;
    try {
      const cfg = cfgRes.data;
      const cfgMap: Record<string, string> = {};
      (cfg || []).forEach((r: any) => { cfgMap[r.key] = r.value; });
      const minPct = Number(cfgMap.min_deposit_percentage || 30);
      const maxPct = Number(cfgMap.max_deposit_percentage || 70);
      if (depositPercentage < minPct) depositPercentage = minPct;
      if (depositPercentage > maxPct) depositPercentage = maxPct;
    } catch { /* defaults */ }
    mark('pricing + coupon');
    const orderId = crypto.randomUUID();
    const { error: insertError } = await supabaseAdmin.from('orders').insert({
      id: orderId,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: customerEmail,
      desired_date: desiredDate,
      preferred_time: preferredTime,
      notes: notes || null,
      gift_message: (giftMessage && giftMessage.trim()) ? giftMessage.trim() : null,
      items: orderItems,
      subtotal,
      coupon_id: couponId,
      discount_amount: discountAmount,
      total: finalTotal,
      deposit_percentage: depositPercentage,
      deposit_amount: null,
      is_deposit_confirmed: false,
    });

    if (insertError) {
      console.error('Order insert error:', insertError);
      return new Response(JSON.stringify({ error: 'Failed to create order' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    mark('order insert');
    if (couponId) {
      const { data: redeemed, error: redeemError } = await supabaseAdmin.rpc('redeem_coupon', {
        _coupon_id: couponId,
        _customer_id: customerEmail || normalizePhone(customerPhone) || null,
        _order_id: orderId,
      });
      if (redeemError || redeemed !== true) {
        const { error: deleteError } = await supabaseAdmin.from('orders').delete().eq('id', orderId);
        if (deleteError) throw deleteError;
        if (redeemError) throw redeemError;
        return new Response(JSON.stringify({ error: 'Este cupón alcanzó el límite de usos.' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    mark('done (before response)');
    // Respond to the customer as soon as the order is saved; the notification
    // (email via Resend) runs in the background so a slow provider can't delay checkout.
    const notification = Promise.resolve(
      supabaseAdmin.functions.invoke('send-order-notification', { body: { orderId } }),
    ).catch((e) => console.error('Notification dispatch failed (non-blocking):', e));
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(notification);

    return new Response(JSON.stringify({
      success: true,
      orderId,
      subtotal,
      discountAmount,
      couponCode: appliedCouponCode,
      total: finalTotal,
      items: orderItems,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Create order error:', error);
    return new Response(JSON.stringify({ error: 'Internal error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
