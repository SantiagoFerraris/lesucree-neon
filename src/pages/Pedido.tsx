import { useState, useEffect, useRef, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ShoppingBag, Minus, Plus, Trash2 } from 'lucide-react';
import { api, USE_API } from '@/lib/api';
import { supabase } from '@/integrations/supabase/client';
import { useCart } from '@/contexts/CartContext';
import { formatPrice } from '@/lib/formatPrice';
import { WHATSAPP_NOTIFICATION_NUMBER, WHATSAPP_NUMBER } from '@/lib/constants';
import { getWhatsAppLink, openWhatsApp } from '@/lib/whatsapp';
import { useSiteSettings } from '@/hooks/useSiteSettings';
import ProductImage from '@/components/ProductImage';
import SectionDivider from '@/components/SectionDivider';
import SEOHead from '@/components/SEOHead';
import HoneypotField from '@/components/HoneypotField';
import { getTodayArgentina } from '@/lib/argentinaTimezone';
import { isHoneypotFilled, isSubmissionTooFast, checkRateLimit } from '@/lib/antispam';
import { syncCart } from '@/lib/cartSync';

const PHONE_REGEX = /^[\d\s\-+()]{7,20}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getMinDate() {
    const [y, m, d] = getTodayArgentina().split('-').map(Number);
    const min = new Date(y, m - 1, d + 2);
    return `${min.getFullYear()}-${String(min.getMonth() + 1).padStart(2, '0')}-${String(min.getDate()).padStart(2, '0')}`;
}

/** Parse business_hours string like "Mañana: 9:00 - 12:00 / Tarde: 12:00 - 18:00" into select options */
function parseHoursToOptions(hours: string): string[] {
    return hours.split('/').map(s => {
          const trimmed = s.trim();
          // Extract label and range, e.g. "Mañana: 9:00 - 12:00" -> "Mañana (9-12)"
                                    const match = trimmed.match(/^(.+?):\s*(\d{1,2}):?\d{0,2}\s*-\s*(\d{1,2}):?\d{0,2}$/);
          if (match) {
                  return `${match[1].trim()} (${match[2]}-${match[3]})`;
          }
          return trimmed;
    }).filter(Boolean);
}

export default function Pedido() {
    const { items, getCartTotal, clearCart, updateQuantity, removeFromCart, addToCart } = useCart();
    const currentCart = useRef(items);
    currentCart.current = items;
    const cartSyncRequest = useRef<ReturnType<typeof syncCart> | null>(null);
    useEffect(() => {
        let cancelled = false;
        if (!cartSyncRequest.current) cartSyncRequest.current = syncCart(currentCart.current);
        cartSyncRequest.current.then(changes => {
            if (cancelled) return;
            let removed = 0;
            let updated = 0;
            for (const change of changes) {
                const item = currentCart.current.find(i => i.productId === change.productId && i.variantId === change.variantId);
                if (!item || item.isCustomizable) continue;
                if (change.price === null) {
                    removeFromCart(item.productId, item.variantId);
                    removed++;
                } else if (item.price !== change.price) {
                    removeFromCart(item.productId, item.variantId);
                    addToCart({ ...item, price: change.price }, item.quantity);
                    updated++;
                }
            }
            if (removed || updated) {
                const details = [
                    updated ? `Actualizamos los precios de ${updated} producto(s).` : '',
                    removed ? `Retiramos ${removed} producto(s) que ya no están disponibles.` : '',
                ].filter(Boolean).join(' ');
                toast.info(details);
            }
        }).catch(() => {
            if (!cancelled) toast.error('No pudimos actualizar el carrito. Los precios se verificarán al confirmar el pedido.');
        });
        return () => { cancelled = true; };
    }, [addToCart, removeFromCart]);
    const { data: settings } = useSiteSettings();

  const whatsappNumber = settings?.whatsapp_number || WHATSAPP_NUMBER;
    const whatsappNotification = settings?.whatsapp_number || WHATSAPP_NOTIFICATION_NUMBER;
    const pickupAddress = settings?.pickup_address || settings?.address || 'Rosario, Santa Fe';
    const businessHours = settings?.business_hours || 'Mañana: 9:00 - 12:00 / Tarde: 12:00 - 18:00';

  const timeOptions = useMemo(() => parseHoursToOptions(businessHours), [businessHours]);
    const defaultTime = timeOptions[0] || 'Mañana (9-12)';

  const [form, setForm] = useState({ name: '', phone: '', email: '', date: '', time: '', notes: '', giftMessage: '' });
    const [loading, setLoading] = useState(false);
    const [cooldown, setCooldown] = useState(0);
    const [success, setSuccess] = useState<{ id: string; name: string; date: string; time: string } | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [touched, setTouched] = useState<Record<string, boolean>>({});
    const [honeypot, setHoneypot] = useState('');
    const formLoadedAt = useRef(Date.now());

    // Coupon state
    const [couponInput, setCouponInput] = useState('');
    const [couponLoading, setCouponLoading] = useState(false);
    const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discountAmount: number } | null>(null);
    const [couponError, setCouponError] = useState<string | null>(null);

    const subtotal = getCartTotal();
    const subtotalForDisplay = items
        .filter(i => !i.isCustomizable)
        .reduce((sum, i) => sum + i.price * i.quantity, 0);
    const hasCustomizable = items.some(i => i.isCustomizable === true);
    const discount = appliedCoupon?.discountAmount ?? 0;
    const finalTotal = Math.max(0, subtotalForDisplay - discount);

    // Re-validate coupon when cart changes
    useEffect(() => {
        if (appliedCoupon) {
            setAppliedCoupon(null);
            setCouponError('El carrito cambió. Aplicá el cupón nuevamente.');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [items.length, subtotal]);

    const handleApplyCoupon = async () => {
        const code = couponInput.trim();
        if (!code) return;
        setCouponLoading(true);
        setCouponError(null);
        const { data, error } = await supabase.functions.invoke('validate-coupon', {
            body: {
                code,
                customerEmail: form.email.trim() || undefined,
                customerPhone: form.phone.trim() || undefined,
                items: items.map(i => ({ productId: i.productId, variantId: i.variantId || undefined, quantity: i.quantity })),
            },
        });
        setCouponLoading(false);
        if (error || !data?.valid) {
            setAppliedCoupon(null);
            setCouponError(data?.error || 'No se pudo validar el cupón.');
            return;
        }
        setAppliedCoupon({ code: data.code, discountAmount: data.discountAmount });
        toast.success(`Cupón "${data.code}" aplicado`);
    };

    const handleRemoveCoupon = () => {
        setAppliedCoupon(null);
        setCouponInput('');
        setCouponError(null);
    };

  // Set default time once settings load
  useEffect(() => {
        if (defaultTime && !form.time) {
                setForm(p => ({ ...p, time: defaultTime }));
        }
  }, [defaultTime]);

    useEffect(() => { formLoadedAt.current = Date.now(); }, []);

    useEffect(() => {
        if (!touched.name && !touched.phone && !touched.date && !touched.time && !touched.email) return;
        validate();
    }, [form.name, form.phone, form.date]);

    const shouldBlock = items.length > 0 && !success;
    useEffect(() => {
          if (!shouldBlock) return;
          const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
          window.addEventListener('beforeunload', handler);
          return () => window.removeEventListener('beforeunload', handler);
    }, [shouldBlock]);

  useEffect(() => {
        if (cooldown <= 0) return;
        const t = setTimeout(() => setCooldown(c => c - 1), 1000);
        return () => clearTimeout(t);
  }, [cooldown]);

    // Date availability (informative only — the server is the source of truth)
    const [blockedDates, setBlockedDates] = useState<Record<string, string | null>>({});
    const [dateNotice, setDateNotice] = useState('');
    useEffect(() => {
        supabase.from('blocked_dates').select('date, reason').gte('date', getTodayArgentina()).then(({ data }) => {
            const map: Record<string, string | null> = {};
            (data || []).forEach((r: any) => { map[r.date] = r.reason; });
            setBlockedDates(map);
        });
    }, []);
    useEffect(() => {
        setDateNotice('');
        if (!form.date) return;
        if (form.date in blockedDates) {
            const reason = blockedDates[form.date];
            setDateNotice(`No tomamos pedidos para esa fecha${reason ? ` (${reason})` : ''}. Elegí otro día, por favor.`);
            return;
        }
        let cancelled = false;
        supabase.rpc('is_date_full', { _date: form.date }).then(({ data }) => {
            if (!cancelled && data === true) setDateNotice('Ya no tenemos lugar para pedidos en esa fecha. Elegí otro día, por favor.');
        });
        return () => { cancelled = true; };
    }, [form.date, blockedDates]);

  const validate = () => {
        const e: Record<string, string> = {};
        if (!form.name.trim()) e.name = 'Ingresá tu nombre';
        if (!PHONE_REGEX.test(form.phone.trim())) e.phone = 'Ingresá un teléfono válido';
        if (form.email.trim() && !EMAIL_REGEX.test(form.email.trim())) e.email = 'Ingresá un email válido';
        if (!form.date) e.date = 'Seleccioná una fecha';
        else if (form.date < getMinDate()) e.date = 'Mínimo 48hs de anticipación';
        if (!form.time) e.time = 'Seleccioná un horario';
        setErrors(e);
        return Object.keys(e).length === 0;
  };

  const handleBlur = (field: string) => {
        setTouched(prev => ({ ...prev, [field]: true }));
        validate();
  };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (loading) return;
        setTouched({ name: true, phone: true, email: true, date: true, time: true });

        if (isHoneypotFilled(honeypot)) {
                toast.success('¡Pedido enviado con éxito!');
                return;
        }
        if (isSubmissionTooFast(formLoadedAt.current)) {
                toast.error('Por favor esperá un momento antes de enviar.');
                return;
        }
        if (!checkRateLimit('order')) {
                toast.error('Demasiados envíos. Por favor esperá un momento.');
                return;
        }
        if (!validate() || items.length === 0) return;

        setLoading(true);

        const orderBody = {
                          customerName: form.name.trim(),
                          customerPhone: form.phone.trim(),
                          customerEmail: form.email.trim() || undefined,
                          desiredDate: form.date,
                          preferredTime: form.time,
                          notes: form.notes.trim(),
                          giftMessage: form.giftMessage.trim() || undefined,
                          items: items.map(i => ({
                                      productId: i.productId,
                                      variantId: i.variantId || undefined,
                                      quantity: i.quantity
                          })),
                          couponCode: appliedCoupon?.code || undefined,
        };
        // SPIKE: con VITE_API_URL el pedido va al Worker (Neon); si no, a la edge function de Supabase.
        const { data: orderResult, error } = USE_API
                ? await api.createOrder(orderBody)
                : await supabase.functions.invoke('create-order', { body: orderBody });

        if (error || !orderResult?.success) {
                toast.error(orderResult?.error || 'Error al enviar el pedido. Intentá de nuevo.');
                setLoading(false);
                return;
        }

        const orderId = orderResult.orderId;
        const serverItems = orderResult.items;
        const serverTotal = orderResult.total;

        // Notification is dispatched server-side by create-order.


        clearCart();
        setHoneypot('');
        setSuccess({ id: orderId.slice(0, 8).toUpperCase(), name: form.name.trim(), date: form.date, time: form.time });
        setCooldown(30);
        setLoading(false);
  };

  if (success) {
        const waMsg = `¡Hola! Acabo de hacer el pedido #${success.id} en la web. Mi nombre es ${success.name}. Retiro el ${success.date} en horario ${success.time}.`;
        return (
                <section className="pt-[72px]">
                        <div className="py-20 px-4">
                                  <div className="container max-w-lg text-center">
                                              <div className="text-5xl mb-4">🎉</div>
                                              <h1 className="font-display text-3xl font-bold text-espresso">¡Pedido enviado con éxito!</h1>
                                              <p className="text-espresso/70 mt-4">Pedido #{success.id}</p>
                                              <p className="text-espresso/70 mt-2 leading-relaxed">
                                                            Te contactaremos por WhatsApp o teléfono para confirmar tu pedido y coordinar el pago.
                                              </p>
                                              <a
                                                              href={getWhatsAppLink(whatsappNumber, waMsg) ?? '#'}
                                                              target="_blank" rel="noopener noreferrer"
                                                              className="inline-flex items-center gap-2 mt-6 rounded-full bg-[#25D366] text-white px-8 py-3 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-[#1da851] transition-all active:scale-95"
                                                            >
                                                            💬 Enviar mensaje por WhatsApp
                                              </a>
                                              <Link to="/" className="block mt-4 text-dusty-pink-deep hover:text-mauve font-semibold transition-colors">
                                                            Volver al Inicio
                                              </Link>
                                  </div>
                        </div>
                </section>
              );
  }
  
    if (items.length === 0) {
          return (
                  <section className="pt-[72px]">
                          <div className="py-20 px-4 text-center">
                                    <ShoppingBag size={64} className="mx-auto text-warm-gray/30 mb-4" />
                                    <h1 className="font-display text-3xl font-bold text-espresso">Tu carrito está vacío</h1>
                                    <p className="text-espresso/70 mt-3">Agregá productos desde nuestro catálogo para armar tu pedido.</p>
                                    <Link to="/catalogo" className="inline-block mt-6 text-dusty-pink-deep hover:text-mauve font-semibold transition-colors">
                                                Ver catálogo →
                                    </Link>
                          </div>
                  </section>
                );
    }
  
    const inputBase = 'w-full rounded-xl border bg-soft-white px-4 py-3 text-sm text-espresso placeholder:text-warm-gray/60 focus:outline-none focus:ring-2 transition-all';
    const getInputClass = (field: string) => `${inputBase} ${touched[field] && errors[field] ? 'border-red-400 focus:ring-red-300/30' : 'border-input focus:ring-dusty-pink/30'}`;
  
    return (
          <section className="pt-[72px]">
                <SEOHead
                          title="Pedido | Le Sucrée Pastelería"
                          description="Confirmá tu pedido de tortas, cookies y postres artesanales. Retiro en Rosario con 48hs de anticipación."
                          path="/pedido"
                        />
                <div className="py-16 md:py-20 px-4">
                        <div className="container">
                                  <h1 className="font-display text-[32px] md:text-[40px] font-bold text-espresso text-center">Confirmar tu Pedido</h1>
                                  <SectionDivider />
                                  <p className="text-center text-sm text-espresso/60 mt-4 mb-12">Retiro en el local</p>
                        
                                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 max-w-5xl mx-auto">
                                    {/* Form */}
                                              <form onSubmit={handleSubmit} method="post" className="space-y-4">
                                                            <HoneypotField value={honeypot} onChange={e => setHoneypot(e.target.value)} />
                                              
                                                            <div>
                                                                            <label htmlFor="pedido-name" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Nombre completo *</label>
                                                                            <input id="pedido-name" value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} onBlur={() => handleBlur('name')} className={getInputClass('name')} maxLength={100} />
                                                              {touched.name && errors.name && <p className="text-xs text-red-500 mt-1">{errors.name}</p>}
                                                            </div>
                                              
                                                            <div>
                                                                            <label htmlFor="pedido-phone" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Teléfono *</label>
                                                                            <input id="pedido-phone" value={form.phone} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))} onBlur={() => handleBlur('phone')} className={getInputClass('phone')} placeholder="+54 341..." maxLength={20} />
                                                              {touched.phone && errors.phone && <p className="text-xs text-red-500 mt-1">{errors.phone}</p>}
                                                            </div>
                                              
                                                            <div>
                                                                            <label htmlFor="pedido-email" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Email <span className="text-warm-gray/60 normal-case font-normal">(opcional)</span></label>
                                                                            <input id="pedido-email" type="email" value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))} onBlur={() => handleBlur('email')} className={getInputClass('email')} maxLength={255} placeholder="tu@email.com" />
                                                              {touched.email && errors.email && <p className="text-xs text-red-500 mt-1">{errors.email}</p>}
                                                            </div>
                                              
                                                            <div>
                                                                            <label htmlFor="pedido-date" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Fecha de retiro *</label>
                                                                            <input id="pedido-date" type="date" min={getMinDate()} value={form.date} onChange={e => setForm(p => ({ ...p, date: e.target.value }))} onBlur={() => handleBlur('date')} className={getInputClass('date')} />
                                                              {touched.date && errors.date && <p className="text-xs text-red-500 mt-1">{errors.date}</p>}
                                                              {!errors.date && dateNotice && <p className="text-xs text-red-500 mt-1">{dateNotice}</p>}
                                                            </div>
                                              
                                                            <div>
                                                                            <label htmlFor="pedido-time" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Horario preferido *</label>
                                                                            <select id="pedido-time" value={form.time} onChange={e => setForm(p => ({ ...p, time: e.target.value }))} className={`${inputBase} border-input focus:ring-dusty-pink/30`}>
                                                                              {timeOptions.map(opt => (
                                <option key={opt}>{opt}</option>
                              ))}
                                                                            </select>
                                                            </div>
                                              
                                                            <div>
                                                                            <label htmlFor="pedido-notes" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Notas adicionales</label>
                                                                            <textarea id="pedido-notes" value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value.slice(0, 500) }))} className={`${inputBase} border-input focus:ring-dusty-pink/30 min-h-[80px] resize-none`} maxLength={500} placeholder="Indicaciones especiales, alergias, dedicatorias..." />
                                                                            <span className="text-xs text-warm-gray/50">{form.notes.length}/500</span>
                                                            </div>

                                                            <div>
                                                                            <label htmlFor="pedido-gift" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Mensaje para incluir (opcional)</label>
                                                                            <textarea id="pedido-gift" value={form.giftMessage} onChange={e => setForm(p => ({ ...p, giftMessage: e.target.value.slice(0, 200) }))} className={`${inputBase} border-input focus:ring-dusty-pink/30 min-h-[60px] resize-none`} maxLength={200} placeholder="Ej: ¡Feliz cumple, Lucía!" />
                                                                            <div className="flex items-center justify-between">
                                                                              <span className="text-xs text-warm-gray/70">Lo incluiremos junto al pedido.</span>
                                                                              <span className="text-xs text-warm-gray/50">{form.giftMessage.length}/200</span>
                                                                            </div>
                                                            </div>
                                              
                                                            <button type="submit" disabled={loading || cooldown > 0} className="w-full rounded-full bg-dusty-pink-deep text-white px-8 py-3.5 text-[15px] font-semibold uppercase tracking-[0.1em] hover:bg-espresso hover:scale-[1.02] transition-all duration-300 active:scale-95 disabled:opacity-60 mt-4">
                                                              {loading ? 'Confirmando...' : cooldown > 0 ? `Esperá ${cooldown}s` : 'Enviar Pedido'}
                                                            </button>
                                              </form>
                                  
                                    {/* Order summary - sticky */}
                                              <div className="order-first lg:order-last lg:sticky lg:top-[100px] self-start">
                                                            <div className="bg-white rounded-2xl p-6 shadow-sm border border-blush">
                                                                            <h3 className="font-display text-lg font-bold text-espresso mb-4">Resumen del Pedido</h3>
                                                                            <div className="space-y-3">
                                                                              {items.map(item => (
                                <div key={`${item.productId}-${item.variantId || ''}`} className="flex gap-3">
                                                      <div className="w-12 h-12 rounded-lg overflow-hidden flex-shrink-0">
                                                                              <ProductImage src={item.imageUrl} alt={item.productName} className="w-full h-full object-cover" />
                                                      </div>
                                                      <div className="flex-1 min-w-0">
                                                                              <p className="text-sm font-semibold text-espresso truncate">{item.productName}</p>
                                                        {item.variantLabel && <p className="text-xs text-warm-gray">{item.variantLabel}</p>}
                                                                              <div className="flex items-center gap-2 mt-1">
                                                                                                        <button aria-label="Disminuir cantidad" onClick={() => updateQuantity(item.productId, item.variantId, item.quantity - 1)} className="w-6 h-6 rounded-full border border-warm-gray/30 flex items-center justify-center text-warm-gray hover:border-dusty-pink hover:text-dusty-pink transition-colors">
                                                                                                                                    <Minus size={10} />
                                                                                                          </button>
                                                                                                        <span className="text-xs font-semibold text-espresso w-4 text-center">{item.quantity}</span>
                                                                                                        <button aria-label="Aumentar cantidad" onClick={() => updateQuantity(item.productId, item.variantId, item.quantity + 1)} className="w-6 h-6 rounded-full border border-warm-gray/30 flex items-center justify-center text-warm-gray hover:border-dusty-pink hover:text-dusty-pink transition-colors">
                                                                                                                                    <Plus size={10} />
                                                                                                          </button>
                                                                                                        <button aria-label="Eliminar" onClick={() => removeFromCart(item.productId, item.variantId)} className="ml-auto p-1 text-warm-gray/40 hover:text-red-500 transition-colors">
                                                                                                                                    <Trash2 size={13} />
                                                                                                          </button>
                                                                                </div>
                                                      </div>
                                                      {item.isCustomizable ? (
                                                        <p className="text-xs italic text-warm-gray">Presupuesto a confirmar</p>
                                                      ) : (
                                                        <p className="text-sm font-semibold text-espresso">{formatPrice(item.price * item.quantity)}</p>
                                                      )}
                                </div>
                              ))}
                                                                            </div>
                                                                            {/* Coupon section */}
                                                                            <div className="border-t border-blush mt-4 pt-4">
                                                                                <label htmlFor="coupon-code" className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Código de descuento</label>
                                                                                {appliedCoupon ? (
                                                                                    <div className="mt-2 flex items-center justify-between rounded-xl bg-blush/40 border border-dusty-pink/30 px-3 py-2">
                                                                                        <div className="text-sm">
                                                                                            <span className="font-semibold text-espresso">🎟 {appliedCoupon.code}</span>
                                                                                            <span className="text-warm-gray ml-2">-{formatPrice(appliedCoupon.discountAmount)}</span>
                                                                                        </div>
                                                                                        <button type="button" onClick={handleRemoveCoupon} className="text-xs text-warm-gray hover:text-red-500 transition-colors">Quitar</button>
                                                                                    </div>
                                                                                ) : (
                                                                                    <div className="mt-2 flex gap-2">
                                                                                        <input
                                                                                            id="coupon-code"
                                                                                            value={couponInput}
                                                                                            onChange={e => { setCouponInput(e.target.value.toUpperCase()); setCouponError(null); }}
                                                                                            placeholder="Código promocional"
                                                                                            maxLength={50}
                                                                                            className={`${inputBase} border-input focus:ring-dusty-pink/30 flex-1 uppercase`}
                                                                                        />
                                                                                        <button
                                                                                            type="button"
                                                                                            onClick={handleApplyCoupon}
                                                                                            disabled={couponLoading || !couponInput.trim()}
                                                                                            className="rounded-full bg-espresso text-white px-6 py-2.5 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-espresso/90 transition-all active:scale-95 disabled:opacity-50"
                                                                                        >
                                                                                            {couponLoading ? '...' : 'Aplicar'}
                                                                                        </button>
                                                                                    </div>
                                                                                )}
                                                                                {couponError && <p className="text-xs text-red-500 mt-1.5">{couponError}</p>}
                                                                            </div>

                                                                            {hasCustomizable && (
                                                                                <div className="mt-4 rounded-lg bg-blush/30 border border-dusty-pink/30 px-4 py-3 text-sm text-espresso/80">
                                                                                    <p>
                                                                                        * Consultar presupuesto para productos personalizados.
                                                                                    </p>
                                                                                </div>
                                                                            )}

                                                                            <div className="border-t border-blush mt-4 pt-4 space-y-2">
                                                                                <div className="flex items-center justify-between text-sm">
                                                                                    <span className="font-body text-warm-gray">Subtotal</span>
                                                                                    {hasCustomizable && items.filter(i => !i.isCustomizable).length === 0 ? (
                                                                                        <span className="font-body text-warm-gray italic">Presupuesto a confirmar</span>
                                                                                    ) : (
                                                                                        <span className="font-body text-espresso">{formatPrice(subtotalForDisplay)}</span>
                                                                                    )}
                                                                                </div>
                                                                                {discount > 0 && (
                                                                                    <div className="flex items-center justify-between text-sm">
                                                                                        <span className="font-body text-dusty-pink-deep">Descuento</span>
                                                                                        <span className="font-body text-dusty-pink-deep">-{formatPrice(discount)}</span>
                                                                                    </div>
                                                                                )}
                                                                                <div className="flex items-center justify-between pt-2 border-t border-blush/60">
                                                                                    <span className="font-body font-semibold text-warm-gray">Total</span>
                                                                                    {hasCustomizable && items.filter(i => !i.isCustomizable).length === 0 ? (
                                                                                        <span className="font-display text-xl font-bold text-warm-gray italic">Presupuesto a confirmar</span>
                                                                                    ) : (
                                                                                        <span className="font-display text-xl font-bold text-espresso">{formatPrice(finalTotal)}</span>
                                                                                    )}
                                                                                </div>
                                                                             </div>
                                                                             <div className="mt-3 rounded-xl bg-blush/30 border border-dusty-pink/30 p-3 text-xs text-espresso/80 leading-relaxed">
                                                                                 💳 Para confirmar tu pedido se requiere una seña del <strong>50%</strong>. El saldo restante se abona el día del retiro.
                                                                             </div>
                                                             </div>
                                              </div>
                                  </div>
                        </div>
                </div>
          </section>
        );
}
