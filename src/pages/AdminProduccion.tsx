import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChefHat, Printer, RefreshCw, Phone } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { fetchAll } from '@/lib/fetchAll';
import { getTodayArgentina, toArgentinaDate } from '@/lib/argentinaTimezone';
import type { FulfillmentStatus } from '@/lib/orderFulfillment';
import { getWhatsAppLink } from '@/lib/whatsapp';
import { validateArgentineMobile } from '@/lib/phoneValidation';
import { formatPrice } from '@/lib/formatPrice';
import type { Tables } from '@/integrations/supabase/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';

export type ProductionOrder = Pick<Tables<'orders'>, 'id' | 'desired_date' | 'status' | 'fulfillment_status' | 'items' | 'preferred_time' | 'customer_name' | 'customer_phone' | 'total' | 'payment_status' | 'remaining_balance'>;
const pendingStatuses: FulfillmentStatus[] = ['pendiente', 'confirmado', 'en_preparacion'];
const excludedLegacy = ['cancelled', 'completed', 'picked_up'];
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
const dateLabel = (date: string) => new Date(`${date}T12:00:00-03:00`).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const addDays = (date: string, days: number) => toArgentinaDate(new Date(new Date(`${date}T12:00:00-03:00`).getTime() + days * 86400000));
export function productionState(order: ProductionOrder): 'prepare' | 'ready' | null {
  if (excludedLegacy.includes(order.status)) return null;
  if (pendingStatuses.includes(order.fulfillment_status as FulfillmentStatus)) return 'prepare';
  return order.fulfillment_status === 'listo' ? 'ready' : null;
}
export function parseProductionItems(order: ProductionOrder) {
  const items: { key: string; name: string; variant: string; quantity: number }[] = [];
  const unparsed: { orderId: string; index: number; value: unknown }[] = [];
  if (!Array.isArray(order.items)) return { items, unparsed: [{ orderId: order.id, index: 0, value: order.items }] };
  if (!order.items.length) unparsed.push({ orderId: order.id, index: 0, value: order.items });
  order.items.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) { unparsed.push({ orderId: order.id, index, value: item }); return; }
    const name = item.productName, variant = item.variantLabel, quantity = item.quantity, id = item.productId;
    if (typeof name !== 'string' || !name.trim() || typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(quantity) || (variant != null && typeof variant !== 'string') || (id != null && (typeof id !== 'string' || !id.trim()))) {
      unparsed.push({ orderId: order.id, index, value: item }); return;
    }
    const label = typeof variant === 'string' ? variant.trim() : '';
    items.push({ key: JSON.stringify([typeof id === 'string' ? `id:${id}` : `name:${normalize(name)}`, normalize(label)]), name: name.trim(), variant: label, quantity });
  });
  return { items, unparsed };
}
export function groupProduction(orders: ProductionOrder[], today: string, from: string, to: string) {
  const days = new Map<string, { date: string; prepare: ProductionOrder[]; ready: ProductionOrder[]; items: ReturnType<typeof parseProductionItems>['items']; unparsed: ReturnType<typeof parseProductionItems>['unparsed']; times: { time: string; count: number }[] }>();
  for (const order of orders) {
    const state = productionState(order);
    if (order.desired_date < today && state !== 'prepare') continue;
    if (!state || !(order.desired_date >= from && order.desired_date <= to || order.desired_date < today && state === 'prepare')) continue;
    let day = days.get(order.desired_date);
    if (!day) { day = { date: order.desired_date, prepare: [], ready: [], items: [], unparsed: [], times: [] }; days.set(day.date, day); }
    day[state].push(order);
    const parsed = parseProductionItems(order); day.unparsed.push(...parsed.unparsed);
    if (state === 'prepare') for (const item of parsed.items) {
      const existing = day.items.find(i => i.key === item.key);
      if (existing) existing.quantity += item.quantity; else day.items.push({ ...item });
    }
    const time = order.preferred_time?.trim() || 'Sin horario';
    const shift = day.times.find(t => t.time === time);
    if (shift) shift.count++; else day.times.push({ time, count: 1 });
  }
  const sorted = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of sorted) { day.items.sort((a, b) => a.name.localeCompare(b.name, 'es')); day.times.sort((a, b) => a.time.localeCompare(b.time)); }
  return { overdue: sorted.filter(d => d.date < today), days: sorted.filter(d => d.date >= today) };
}
export function productionCapacity(value: string | null | undefined): number | null {
  return value?.trim() && /^\d+$/.test(value.trim()) && Number.isFinite(Number(value)) ? Number(value) : null;
}
export function productionBalance(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
const paymentLabels: Record<string, string> = { pendiente: 'Pago pendiente', 'seña_recibida': 'Seña recibida', pagado_completo: 'Pagado' };
function OrderList({ orders }: { orders: ProductionOrder[] }) {
  return <div className="grid gap-3 md:grid-cols-2">{orders.map(order => {
    const phone = validateArgentineMobile(order.customer_phone || '').normalized;
    const url = phone ? getWhatsAppLink(phone) : null;
    const balance = productionBalance(order.remaining_balance);
    return <article key={order.id} className="production-order rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2"><h4 className="font-semibold text-espresso break-words">{order.customer_name}</h4><span className="font-semibold">{formatPrice(order.total)}</span></div>
      <p className="mt-1 text-warm-gray">{order.preferred_time || 'Sin horario'}</p>
      {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-espresso"><Phone size={12} />{phone}</a> : <span className="text-warm-gray">Sin teléfono</span>}
      <div className="mt-2 flex flex-wrap items-center gap-2"><Badge variant="outline">{paymentLabels[order.payment_status || ''] || 'Pago pendiente'}</Badge>{balance !== null && <span>Saldo {formatPrice(balance)}</span>}</div>
      <p className="mt-2 break-words text-xs text-warm-gray">Pedido {order.id}</p>
    </article>;
  })}</div>;
}
const printStyles = `@media print {
  :root { --production-print-paper: #fff; --production-print-ink: #000; }
  @page { size: A4; margin: 14mm; }
  body, .admin-scope { background: var(--production-print-paper) !important; color: var(--production-print-ink) !important; }
  .admin-scope > aside, .admin-scope > div, body > [data-sonner-toaster], .production-controls { display: none !important; }
  .admin-scope { display: block !important; }
  .admin-scope > main { margin: 0 !important; padding: 0 !important; }
  .admin-scope > main > div { padding: 0 !important; overflow: visible !important; }
  .production-page, .production-page * { color: var(--production-print-ink) !important; background: var(--production-print-paper) !important; box-shadow: none !important; }
  .production-page { font-size: 12pt !important; }
  .production-page p, .production-page span, .production-page a { font-size: 11pt !important; }
  .production-day { break-before: page; border: none !important; }
  .production-day:first-of-type { break-before: auto; }
  .production-order { break-inside: avoid; border-color: var(--production-print-ink) !important; }
  .production-page .grid { display: block !important; }
  .production-order { margin-bottom: 3mm; }
  .production-page h2 { font-size: 20pt !important; }
  .production-page h3 { font-size: 16pt !important; }
  .production-page h4 { font-size: 12pt !important; }
}`;

export default function AdminProduccion() {
  const today = getTodayArgentina();
  const [from, setFrom] = useState(today), [to, setTo] = useState(() => addDays(today, 7));
  const validRange = !!from && !!to && from <= to;
  const query = useQuery({ queryKey: ['admin-production', from, to, today], enabled: validRange,
    queryFn: async () => {
      const columns = 'id,desired_date,status,fulfillment_status,items,preferred_time,customer_name,customer_phone,total,payment_status,remaining_balance' as const;
      const [rangeOrders, overdue, setting] = await Promise.all([
        fetchAll<ProductionOrder>(() => supabase.from('orders').select(columns).gte('desired_date', from).lte('desired_date', to).not('status', 'in', '(cancelled,completed,picked_up)').in('fulfillment_status', [...pendingStatuses, 'listo']).order('desired_date').order('id')),
        fetchAll<ProductionOrder>(() => supabase.from('orders').select(columns).lt('desired_date', today).not('status', 'in', '(cancelled,completed,picked_up)').in('fulfillment_status', pendingStatuses).order('desired_date').order('id')),
        supabase.from('site_settings').select('value').eq('key', 'max_orders_per_day').maybeSingle(),
      ]);
      if (setting.error) throw setting.error;
      const unique = [...new Map([...overdue, ...rangeOrders].map(o => [o.id, o])).values()];
      return { ...groupProduction(unique, today, from, to), capacity: productionCapacity(setting.data?.value) };
    },
  });
  const renderDay = (day: ReturnType<typeof groupProduction>['days'][number]) => <section key={day.date} className="production-day border-t border-border py-5">
    <div className="mb-3 flex flex-wrap items-center gap-3"><h3 className="font-display text-xl font-bold text-espresso">{dateLabel(day.date)}</h3><span className="text-sm text-warm-gray">{day.prepare.length + day.ready.length} pedidos</span>{query.data?.capacity !== null && query.data?.capacity !== undefined && day.prepare.length + day.ready.length > query.data.capacity && <Badge variant="outline">Día cargado</Badge>}</div>
    <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-warm-gray">{day.times.map(t => <span key={t.time}>{t.time} · {t.count} {t.count === 1 ? 'pedido' : 'pedidos'}</span>)}</div>
    <h4 className="mb-2 font-semibold text-espresso">Para preparar ({day.prepare.length})</h4>
    {day.items.length > 0 && <ul className="mb-4 divide-y divide-border">{day.items.map(item => <li key={item.key} className="flex gap-3 py-2 text-sm"><strong className="w-12 shrink-0 text-right text-espresso">{item.quantity} ×</strong><span className="min-w-0 break-words">{item.name}{item.variant ? ` — ${item.variant}` : ''}</span></li>)}</ul>}
    {day.prepare.length ? <OrderList orders={day.prepare} /> : <p className="text-sm text-warm-gray">No hay pedidos para preparar.</p>}
    {day.ready.length > 0 && <div className="mt-5"><h4 className="mb-2 font-semibold text-espresso">Listos para retirar ({day.ready.length})</h4><OrderList orders={day.ready} /></div>}
    {day.unparsed.length > 0 && <div className="mt-4 border-l-2 border-destructive pl-3"><h4 className="font-semibold text-destructive">Items sin interpretar ({day.unparsed.length})</h4>{day.unparsed.map((item, i) => <p key={`${item.orderId}:${item.index}:${i}`} className="mt-2 break-words text-sm">Pedido {item.orderId} · {JSON.stringify(item.value)}</p>)}</div>}
  </section>;
  return <div className="production-page text-foreground"><style>{printStyles}</style>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h2 className="flex items-center gap-2 font-display text-2xl font-bold text-espresso"><ChefHat size={24} />Producción</h2><Button className="production-controls" variant="outline" disabled={!query.data || query.isFetching || !validRange} onClick={() => window.print()}><Printer size={16} />Imprimir</Button></div>
    <div className="production-controls mb-5 flex flex-wrap items-end gap-3"><label className="text-sm text-warm-gray">Desde<Input aria-label="Desde" type="date" value={from} onChange={e => setFrom(e.target.value)} className="mt-1 w-44" /></label><label className="text-sm text-warm-gray">Hasta<Input aria-label="Hasta" type="date" value={to} onChange={e => setTo(e.target.value)} className="mt-1 w-44" /></label><Button variant="outline" disabled={!validRange || query.isFetching} onClick={() => void query.refetch()}><RefreshCw size={16} />Actualizar</Button></div>
    {!validRange ? <p role="alert" className="text-destructive">Elegí un rango de fechas válido.</p> : query.isError ? <p role="alert" className="text-destructive">No pude cargar la producción. Intentá nuevamente con Actualizar.</p> : query.isLoading ? <p role="status" className="py-8 text-center text-warm-gray">Cargando producción…</p> : <>
      <h3 className="font-display text-xl font-bold text-espresso">Atrasados ({query.data?.overdue.reduce((n, d) => n + d.prepare.length, 0) || 0})</h3>
      {query.data?.overdue.length ? query.data.overdue.map(renderDay) : <p className="my-3 text-sm text-warm-gray">No hay pedidos atrasados para preparar.</p>}
      <h3 className="mt-5 font-display text-xl font-bold text-espresso">Retiros · {from} — {to}</h3>
      {query.data?.days.length ? query.data.days.map(renderDay) : <p className="my-3 text-sm text-warm-gray">No hay pedidos para estas fechas.</p>}
    </>}
  </div>;
}