import { useState, useMemo, useRef, useEffect, lazy, Suspense } from 'react';
import { toCsv } from '@/lib/csv';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search, ChevronDown, ChevronUp, Download, MessageCircle, ShoppingBag, Trash2, ArrowUpDown, Check, Plus, Upload, Wallet } from 'lucide-react';
import ManualOrderModal from '@/components/admin/ManualOrderModal';
const ExcelImportModal = lazy(() => import('@/components/admin/ExcelImportModal'));
import PagosPedidoAdmin from '@/components/admin/PagosPedidoAdmin';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { FULFILLMENT_LABELS, FULFILLMENT_COLORS, FULFILLMENT_VALUES, type FulfillmentStatus } from '@/lib/orderFulfillment';
import { formatPrice } from '@/lib/formatPrice';
import { getTodayArgentina, daysUntilArgentina } from '@/lib/argentinaTimezone';
import { Checkbox } from '@/components/ui/checkbox';
import { useDebounce } from '@/hooks/useDebounce';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pendiente',
  confirmed: 'Confirmado',
  completed: 'Completado',
  picked_up: 'Retirado',
  cancelled: 'Cancelado',
};
const STATUS_COLORS: Record<string, string> = {
  pending: 'bg-[#FEF3C7] text-[#92400E]',
  confirmed: 'bg-[#D1FAE5] text-[#065F46]',
  completed: 'bg-green-100 text-green-800',
  picked_up: 'bg-emerald-100 text-emerald-800',
  cancelled: 'bg-red-100 text-red-800',
};
const PAYMENT_LABELS: Record<string, string> = {
  pendiente: 'Pago Pendiente',
  'seña_recibida': 'Seña Recibida',
  'pagado_completo': 'Pagado',
};
const PAYMENT_COLORS: Record<string, string> = {
  pendiente: 'bg-[#FEE2E2] text-[#991B1B]',
  'seña_recibida': 'bg-[#E0E7FF] text-[#3730A3]',
  'pagado_completo': 'bg-[#3B2617] text-white',
};

const SORT_OPTIONS = [
  { value: 'retiro-asc', label: 'Retiro (más próximo)' },
  { value: 'retiro-desc', label: 'Retiro (más lejano)' },
  { value: 'pedido-desc', label: 'Pedido (más reciente)' },
  { value: 'pedido-asc', label: 'Pedido (más antiguo)' },
  { value: 'monto-desc', label: 'Monto (mayor a menor)' },
  { value: 'monto-asc', label: 'Monto (menor a mayor)' },
  { value: 'cliente-asc', label: 'Cliente (A → Z)' },
];

const DATE_FILTERS = [
  { value: 'todos', label: 'Todos' },
  { value: 'hoy', label: 'Hoy' },
  { value: 'manana', label: 'Mañana' },
  { value: 'semana', label: 'Esta semana' },
  { value: 'vencidos', label: 'Vencidos' },
];
const PAGE_SIZE = 25;

const PAYMENT_SORT_ORDER: Record<string, number> = { pendiente: 0, 'seña_recibida': 1, 'pagado_completo': 2 };


function getStatusBorder(status: string): string {
  if (status === 'pending') return 'border-l-4 border-l-[#F59E0B]';
  if (status === 'confirmed') return 'border-l-4 border-l-[#10B981]';
  if (status === 'completed' || status === 'picked_up') return 'border-l-4 border-l-emerald-500';
  if (status === 'cancelled') return 'border-l-4 border-l-red-400';
  return '';
}

export default function AdminPedidos() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [showManualOrder, setShowManualOrder] = useState(false);
  const [showExcelImport, setShowExcelImport] = useState(false);
  const [paymentOrder, setPaymentOrder] = useState<any | null>(null);
  // Fetch site settings for WhatsApp templates
  const { data: siteConfig } = useQuery({
    queryKey: ['site-settings-config'],
    queryFn: async () => {
      const { data } = await supabase.from('site_settings').select('key, value');
      const map: Record<string, string> = {};
      data?.forEach((r: any) => { map[r.key] = r.value || ''; });
      return map;
    },
  });
  const [statusFilter, setStatusFilter] = useState('todos');
  const [paymentFilter, setPaymentFilter] = useState('todos');
  const [fulfillmentFilter, setFulfillmentFilter] = useState('todos');
  const [dateFilter, setDateFilter] = useState('todos');
  const [sortBy, setSortBy] = useState('retiro-asc');
  const [sortOpen, setSortOpen] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkActionKey, setBulkActionKey] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<{ ids: string[]; label: string } | null>(null);
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');

  const today = new Date();
  const todayStr = getTodayArgentina();
  const tomorrowStr = (() => { const [y, m, d] = todayStr.split('-').map(Number); const dt = new Date(y, m - 1, d + 1); return dt.toLocaleDateString('en-CA'); })();
  const weekEnd = (() => { const [y, m, d] = todayStr.split('-').map(Number); const dt = new Date(y, m - 1, d + 7); return dt.toLocaleDateString('en-CA'); })();

  // Close sort dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) setSortOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const { data: countsData } = useQuery({
    queryKey: ['admin-orders-counts'],
    queryFn: async () => {
      const { data, error } = await supabase.from('orders').select('id, status, desired_date, customer_name, items');
      if (error) throw error;
      return data as any[];
    },
  });

  const { data: ordersData, isLoading } = useQuery({
    queryKey: ['admin-orders', page, debouncedSearch, statusFilter, paymentFilter, fulfillmentFilter, dateFilter, sortBy],
    queryFn: async () => {
      let query = supabase.from('orders').select('*', { count: 'exact' });

      if (debouncedSearch.trim()) {
        const term = debouncedSearch.trim();
        query = query.or(`customer_name.ilike.%${term}%,id.ilike.%${term}%,items::text.ilike.%${term}%`);
      }
      if (statusFilter !== 'todos') {
        query = query.eq('status', statusFilter);
      }
      if (paymentFilter !== 'todos') {
        query = query.eq('payment_status', paymentFilter);
      }
      if (fulfillmentFilter !== 'todos') {
        query = query.eq('fulfillment_status', fulfillmentFilter);
      }
      if (dateFilter === 'hoy') {
        query = query.eq('desired_date', todayStr);
      } else if (dateFilter === 'manana') {
        query = query.eq('desired_date', tomorrowStr);
      } else if (dateFilter === 'semana') {
        query = query.gte('desired_date', todayStr).lte('desired_date', weekEnd);
      } else if (dateFilter === 'vencidos') {
        query = query.lt('desired_date', todayStr).neq('status', 'completed').neq('status', 'picked_up').neq('status', 'cancelled');
      }

      if (sortBy === 'retiro-asc') {
        query = query.order('desired_date', { ascending: true });
      } else if (sortBy === 'retiro-desc') {
        query = query.order('desired_date', { ascending: false });
      } else if (sortBy === 'pedido-desc') {
        query = query.order('created_at', { ascending: false });
      } else if (sortBy === 'pedido-asc') {
        query = query.order('created_at', { ascending: true });
      } else if (sortBy === 'monto-desc') {
        query = query.order('total', { ascending: false });
      } else if (sortBy === 'monto-asc') {
        query = query.order('total', { ascending: true });
      } else if (sortBy === 'cliente-asc') {
        query = query.order('customer_name', { ascending: true });
      }

      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      query = query.range(from, to);

      const { data, error, count } = await query;
      if (error) throw error;
      return { data: data as any[], count: count ?? 0 };
    },
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { error } = await supabase.from('orders').update({ status } as any).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success('Estado actualizado'); qc.invalidateQueries({ queryKey: ['admin-orders'] }); },
  });

  const updatePayment = useMutation({
    mutationFn: async ({ id, payment_status }: { id: string; payment_status: string }) => {
      const { error } = await supabase.from('orders').update({ payment_status } as any).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success('Estado de pago actualizado'); qc.invalidateQueries({ queryKey: ['admin-orders'] }); },
  });

  const updateFulfillment = useMutation({
    mutationFn: async ({ id, fulfillment_status }: { id: string; fulfillment_status: FulfillmentStatus }) => {
      const { error } = await supabase.from('orders').update({ fulfillment_status } as any).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success('Estado de preparación actualizado'); qc.invalidateQueries({ queryKey: ['admin-orders'] }); },
  });

  const deleteOrders = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await supabase.from('orders').delete().in('id', ids);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Pedido(s) eliminado(s) correctamente');
      setSelected(new Set());
      setDeleteTarget(null);
      setExpanded(null);
      qc.invalidateQueries({ queryKey: ['admin-orders'] });
    },
    onError: () => {
      toast.error('Error al eliminar. Intentá de nuevo.');
    },
  });


  const bulkUpdateStatus = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: string }) => {
      const { error } = await supabase.from('orders').update({ status } as any).in('id', ids);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Estado actualizado en todos los pedidos seleccionados');
      setBulkActionKey(k => k + 1);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ['admin-orders'] });
    },
    onError: () => {
      toast.error('Error al actualizar estados.');
    },
  });

  const bulkUpdatePayment = useMutation({
    mutationFn: async ({ ids, payment_status }: { ids: string[]; payment_status: string }) => {
      const { error } = await supabase.from('orders').update({ payment_status } as any).in('id', ids);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Estado de pago actualizado en todos los pedidos seleccionados');
      setBulkActionKey(k => k + 1);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ['admin-orders'] });
    },
    onError: () => {
      toast.error('Error al actualizar pagos.');
    },
  });

  const overdueCount = useMemo(() => {
    return countsData?.filter(o => o.desired_date < todayStr && o.status !== 'completed' && o.status !== 'picked_up' && o.status !== 'cancelled').length ?? 0;
  }, [countsData, todayStr]);

  const filtered = ordersData?.data ?? [];

  const statusCounts = useMemo(() => {
    if (!countsData) return {};
    const counts: Record<string, number> = {};
    countsData.forEach((o: any) => { counts[o.status] = (counts[o.status] || 0) + 1; });
    return counts;
  }, [countsData]);

  const totalPages = Math.ceil((ordersData?.count ?? 0) / PAGE_SIZE) || 1;
  const paginated = filtered;

  const formatDate = (d: string) => {
    if (!d) return '—';
    const dateObj = d.includes('T') ? new Date(d) : new Date(d + 'T12:00:00');
    if (isNaN(dateObj.getTime())) return '—';
    return dateObj.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };

  const getProductSummary = (items: any[]) => {
    if (!items?.length) return '';
    const first = items[0]?.productName || '';
    if (items.length === 1) return first;
    return `${first} + ${items.length - 1} más`;
  };

  const getDeliveryBadge = (desiredDate: string, status: string) => {
    if (status === 'completed' || status === 'picked_up' || status === 'cancelled') {
      return null;
    }
    const diffDays = daysUntilArgentina(desiredDate);

    if (diffDays < 0) return { text: `⚠ Hace ${Math.abs(diffDays)} día${Math.abs(diffDays) !== 1 ? 's' : ''}`, className: 'bg-[#FEE2E2] text-[#DC2626]' };
    if (diffDays === 0) return { text: '🔴 HOY', className: 'bg-[#FEF3C7] text-[#D97706]' };
    if (diffDays === 1) return { text: '🟡 Mañana', className: 'bg-[#FEF9C3] text-[#A16207]' };
    if (diffDays === 2) return { text: 'En 2 días', className: 'bg-[#F0FDF4] text-[#15803D]' };
    return { text: `En ${diffDays} días`, className: 'bg-[#F0FDF4] text-[#15803D]' };
  };

  const sortLabel = SORT_OPTIONS.find(s => s.value === sortBy)?.label ?? '';
  const subtitle = `${ordersData?.count ?? 0} ${(ordersData?.count ?? 0) === 1 ? 'pedido' : 'pedidos'} · Ordenados por ${sortLabel.toLowerCase()}`;

  const fetchAllFilteredOrders = async () => {
    let query = supabase.from('orders').select('*');
    if (debouncedSearch.trim()) {
      const term = debouncedSearch.trim();
      query = query.or(`customer_name.ilike.%${term}%,id.ilike.%${term}%,items::text.ilike.%${term}%`);
    }
    if (statusFilter !== 'todos') query = query.eq('status', statusFilter);
    if (paymentFilter !== 'todos') query = query.eq('payment_status', paymentFilter);
    if (fulfillmentFilter !== 'todos') query = query.eq('fulfillment_status', fulfillmentFilter);
    if (dateFilter === 'hoy') query = query.eq('desired_date', todayStr);
    else if (dateFilter === 'manana') query = query.eq('desired_date', tomorrowStr);
    else if (dateFilter === 'semana') query = query.gte('desired_date', todayStr).lte('desired_date', weekEnd);
    else if (dateFilter === 'vencidos') query = query.lt('desired_date', todayStr).neq('status', 'completed').neq('status', 'picked_up').neq('status', 'cancelled');
    if (sortBy === 'retiro-asc') query = query.order('desired_date', { ascending: true });
    else if (sortBy === 'retiro-desc') query = query.order('desired_date', { ascending: false });
    else if (sortBy === 'pedido-desc') query = query.order('created_at', { ascending: false });
    else if (sortBy === 'pedido-asc') query = query.order('created_at', { ascending: true });
    else if (sortBy === 'monto-desc') query = query.order('total', { ascending: false });
    else if (sortBy === 'monto-asc') query = query.order('total', { ascending: true });
    else if (sortBy === 'cliente-asc') query = query.order('customer_name', { ascending: true });
    const { data, error } = await query;
    if (error) throw error;
    return data as any[];
  };

  const exportCSV = async () => {
    const allFiltered = await fetchAllFilteredOrders();
    if (!allFiltered?.length) {
      toast.error('No hay pedidos para exportar');
      return;
    }
    const fromTs = exportFrom ? new Date(`${exportFrom}T00:00:00`).getTime() : null;
    const toTs = exportTo ? new Date(`${exportTo}T23:59:59.999`).getTime() : null;
    const rowsSource = allFiltered.filter(o => {
      if (!fromTs && !toTs) return true;
      const t = new Date(o.created_at).getTime();
      if (fromTs && t < fromTs) return false;
      if (toTs && t > toTs) return false;
      return true;
    });
    if (!rowsSource.length) {
      toast.error('No hay pedidos en el rango seleccionado');
      return;
    }
    const headers = ['ID', 'Cliente', 'Email', 'Teléfono', 'Fecha Pedido', 'Fecha Retiro', 'Horario', 'Productos', 'Total', 'Estado', 'Estado de Pago', 'Notas'];
    const rows = rowsSource.map(o => [
      o.id.slice(0, 8).toUpperCase(),
      o.customer_name,
      o.customer_email,
      o.customer_phone,
      formatDate(o.created_at),
      formatDate(o.desired_date),
      o.preferred_time,
      (o.items as any[]).map((i: any) => `${i.productName}${i.variantLabel ? ` (${i.variantLabel})` : ''} x${i.quantity}`).join('; '),
      o.total,
      STATUS_LABELS[o.status] || o.status,
      PAYMENT_LABELS[o.payment_status] || 'Pendiente',
      o.notes || '',
    ]);
    const csv = toCsv([headers, ...rows]);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const rangeSuffix = (exportFrom || exportTo)
      ? `-${exportFrom || 'inicio'}-a-${exportTo || 'hoy'}`
      : `_${todayStr}`;
    a.href = url;
    a.download = (exportFrom || exportTo) ? `pedidos${rangeSuffix}.csv` : `pedidos${rangeSuffix}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const getWhatsAppMessages = (o: any) => {
    const products = (o.items as any[]).map((i: any) => `• ${i.productName}${i.variantLabel ? ` (${i.variantLabel})` : ''} x${i.quantity}`).join('\n');
    const alias = siteConfig?.alias || '';
    const pickupAddress = siteConfig?.pickup_address || '';
    return {
      confirm: `¡Hola ${o.customer_name}! 🎂\nRecibimos tu pedido de Le Sucrée:\n\n📦 ${products}\n\n💰 Total: ${formatPrice(o.total)}\n💳 Seña (50%): ${formatPrice(o.total / 2)}\n\nPara reservar tu pedido, te pedimos una seña del 50% por transferencia:\n🔑 Alias: ${alias}\n\n📅 Retiro: ${formatDate(o.desired_date)} — ${o.preferred_time}\n📍 Rosario, Santa Fe\n\nUna vez realizada, envianos el comprobante 😊\n¡Gracias! 🤎`,
      remind: `¡Hola ${o.customer_name}! 💖\nRecibimos tu seña correctamente, ¡gracias!\n\nTu pedido ya quedó reservado 🙌\n\n📍 Dirección de retiro:\n${pickupAddress}\n\n📅 ${formatDate(o.desired_date)} — ${o.preferred_time}\n\n¡Te esperamos! 🤎`,
      ready: `¡Hola ${o.customer_name}! 🎉\nTu pedido de Le Sucrée está listo para retirar.\n\n📅 ${formatDate(o.desired_date)} — ${o.preferred_time}\n\n📍 ${pickupAddress}\n\n¡Te esperamos! 🤎`,
    };
  };

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (!paginated) return;
    if (selected.size === paginated.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(paginated.map(o => o.id)));
    }
  };

  const allPageSelected = (paginated?.length ?? 0) > 0 && paginated!.every(o => selected.has(o.id));

  const handleBulkDelete = () => {
    setDeleteTarget({
      ids: Array.from(selected),
      label: `${selected.size} pedido${selected.size > 1 ? 's' : ''}`,
    });
  };

  const handleDeleteOne = (o: any) => {
    setDeleteTarget({
      ids: [o.id],
      label: `el pedido #${o.id.slice(0, 8).toUpperCase()} de ${o.customer_name}`,
    });
  };

  const confirmDelete = () => {
    if (deleteTarget) deleteOrders.mutate(deleteTarget.ids);
  };

  return (
    <div>
      <h2 className="font-display text-2xl font-bold text-espresso">Pedidos</h2>
      <p className="text-xs text-[#9B8578] mb-5 mt-1">{subtitle}</p>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3 mb-3">
        <div className="relative">
          <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-warm-gray" />
          <input
            placeholder="Buscar por nombre, ID o producto..."
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(0); setSelected(new Set()); }}
            className="w-full sm:w-64 rounded-lg border border-[#E8DDD4] bg-white !pl-10 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
          />
        </div>
        <select
          value={statusFilter}
          onChange={e => { setStatusFilter(e.target.value); setPage(0); setSelected(new Set()); }}
          className="w-full sm:w-[160px] rounded-lg border border-[#E8DDD4] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30 min-h-[40px]"
        >
          <option value="todos">Todos los estados</option>
          <option value="pending">Pendiente ({statusCounts.pending || 0})</option>
          <option value="confirmed">Confirmado ({statusCounts.confirmed || 0})</option>
          <option value="completed">Completado ({statusCounts.completed || 0})</option>
          <option value="cancelled">Cancelado ({statusCounts.cancelled || 0})</option>
        </select>

        <select
          value={paymentFilter}
          onChange={e => { setPaymentFilter(e.target.value); setPage(0); setSelected(new Set()); }}
          className="w-full sm:w-[160px] rounded-lg border border-[#E8DDD4] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30 min-h-[40px]"
        >
          <option value="todos">Todos los pagos</option>
          <option value="pendiente">Pago Pendiente</option>
          <option value="seña_recibida">Seña Recibida</option>
          <option value="pagado_completo">Pagado</option>
        </select>
        <select
          value={fulfillmentFilter}
          onChange={e => { setFulfillmentFilter(e.target.value); setPage(0); setSelected(new Set()); }}
          className="w-full sm:w-[160px] rounded-lg border border-[#E8DDD4] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30 min-h-[40px]"
        >
          <option value="todos">Toda preparación</option>
          <option value="pendiente">Pendiente</option>
          <option value="confirmado">Confirmado</option>
          <option value="en_preparacion">En preparación</option>
          <option value="listo">Listo para retirar</option>
          <option value="retirado">Retirado</option>
          <option value="cancelado">Cancelado</option>
        </select>

        {/* Sort dropdown */}
        <div ref={sortRef} className="relative">
          <button
            onClick={() => setSortOpen(!sortOpen)}
            className="flex items-center gap-2 rounded-lg border border-[#E8DDD4] bg-white px-3 py-2 text-sm text-[#7C6354] hover:bg-[#FFFBF5] transition-colors w-full sm:w-auto"
          >
            <ArrowUpDown size={14} />
            <span className="truncate">{sortLabel}</span>
            <ChevronDown size={14} className={`transition-transform ${sortOpen ? 'rotate-180' : ''}`} />
          </button>
          {sortOpen && (
            <div className="absolute top-full left-0 mt-1 z-30 bg-white border border-[#E8DDD4] rounded-lg shadow-lg py-1 min-w-[220px] animate-in fade-in slide-in-from-top-1 duration-150">
              {SORT_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  onClick={() => { setSortBy(opt.value); setSortOpen(false); }}
                  className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between hover:bg-[#FFFBF5] transition-colors ${sortBy === opt.value ? 'text-[#3B2617] font-semibold' : 'text-[#7C6354]'}`}
                >
                  {opt.label}
                  {sortBy === opt.value && <Check size={14} className="text-[#3B2617]" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex gap-2 flex-wrap">
          {selected.size > 0 && (<>
            <div className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E8DDD4] bg-white text-sm">
              <span className="text-xs font-semibold text-[#9B8578] uppercase whitespace-nowrap">Estado:</span>
              <select key={bulkActionKey}
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    bulkUpdateStatus.mutate({ ids: Array.from(selected), status: e.target.value });
                  }
                }}
                className="rounded-lg border border-[#E8DDD4] bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
              >
                <option value="" disabled>Cambiar...</option>
                <option value="pending">Pendiente</option>
                <option value="confirmed">Confirmado</option>
                <option value="completed">Completado</option>
                <option value="picked_up">Retirado</option>
                <option value="cancelled">Cancelado</option>
              </select>
            </div>
            <div className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E8DDD4] bg-white text-sm">
              <span className="text-xs font-semibold text-[#9B8578] uppercase whitespace-nowrap">Pago:</span>
              <select key={bulkActionKey}
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    bulkUpdatePayment.mutate({ ids: Array.from(selected), payment_status: e.target.value });
                  }
                }}
                className="rounded-lg border border-[#E8DDD4] bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
              >
                <option value="" disabled>Cambiar...</option>
                <option value="pendiente">Pago Pendiente</option>
                <option value="seña_recibida">Seña Recibida</option>
                <option value="pagado_completo">Pagado Completo</option>
              </select>
            </div>
            <button onClick={handleBulkDelete} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-sm text-red-600 font-semibold hover:bg-red-100 transition-colors">
              <Trash2 size={14} /> Eliminar ({selected.size})
            </button>
          </>)}
          <button onClick={() => setShowManualOrder(true)} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#3B2617] text-sm text-white font-semibold hover:bg-[#3B2617]/90 transition-colors">
            <Plus size={14} /> Nuevo Pedido
          </button>
          <button onClick={() => setShowExcelImport(true)} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#E8DDD4] bg-white text-sm text-[#7C6354] hover:bg-[#FFFBF5] transition-colors">
            <Upload size={14} /> Importar Excel
          </button>
          <div className="flex items-center gap-2 px-2 py-1 rounded-lg border border-[#E8DDD4] bg-white">
            <label className="flex items-center gap-1 text-xs text-[#7C6354]">
              <span>Desde</span>
              <input
                type="date"
                value={exportFrom}
                onChange={e => setExportFrom(e.target.value)}
                className="text-xs px-1.5 py-1 rounded border border-[#E8DDD4] bg-white focus:outline-none focus:ring-1 focus:ring-dusty-pink"
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-[#7C6354]">
              <span>Hasta</span>
              <input
                type="date"
                value={exportTo}
                onChange={e => setExportTo(e.target.value)}
                className="text-xs px-1.5 py-1 rounded border border-[#E8DDD4] bg-white focus:outline-none focus:ring-1 focus:ring-dusty-pink"
              />
            </label>
          </div>
          <button onClick={exportCSV} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#E8DDD4] bg-white text-sm text-[#7C6354] hover:bg-[#FFFBF5] transition-colors">
            <Download size={14} /> Exportar CSV
          </button>
        </div>
      </div>

      {/* Date filter pills */}
      <div className="flex gap-2 mb-5 flex-wrap">
        {DATE_FILTERS.map(f => (
          <button
            key={f.value}
            onClick={() => { setDateFilter(f.value); setPage(0); setSelected(new Set()); }}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors flex items-center gap-1.5 ${
              dateFilter === f.value ? 'bg-espresso text-white' : 'bg-cream text-warm-gray hover:bg-blush'
            }`}
          >
            {f.label}
            {f.value === 'vencidos' && overdueCount > 0 && (
              <span className={`inline-flex items-center justify-center min-w-[18px] h-[18px] rounded-full text-[10px] font-bold ${dateFilter === 'vencidos' ? 'bg-white text-red-600' : 'bg-red-500 text-white'}`}>
                {overdueCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="bg-white rounded-xl border border-[#E8DDD4] p-4">
              <div className="flex gap-4">
                <div className="h-4 w-16 bg-gray-200 animate-pulse rounded" />
                <div className="h-4 w-32 bg-gray-200 animate-pulse rounded" />
                <div className="h-4 w-20 bg-gray-200 animate-pulse rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : !paginated?.length ? (
        <div className="text-center py-12">
          <ShoppingBag size={40} className="mx-auto text-warm-gray/30 mb-3" />
          <p className="text-warm-gray">No hay pedidos todavía.</p>
        </div>
      ) : (
        <>
          {/* Select all + column headers */}
          <div className="flex items-center gap-3 px-4 py-2 mb-1">
            <Checkbox checked={allPageSelected} onCheckedChange={toggleSelectAll} />
            <span className="text-xs text-warm-gray font-semibold">Seleccionar todos</span>
          </div>

          {/* Column headers */}
          <div className="hidden lg:grid grid-cols-[40px_80px_1fr_90px_100px_100px_1fr_100px_110px_60px] items-center gap-2 px-4 py-2 border-b border-[#E8DDD4] mb-2">
            <span />
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">ID</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Cliente</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Pedido</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Retiro</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Monto</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Producto</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Estado</span>
            <span className="text-[11px] uppercase tracking-wider text-[#9B8578] font-semibold">Pago</span>
            <span />
          </div>

          <div className="space-y-2">
            {paginated.map(o => {
              const msgs = getWhatsAppMessages(o);
              const deliveryBadge = getDeliveryBadge(o.desired_date, o.status);
              return (
                <div key={o.id} className={`bg-white rounded-[10px] shadow-sm border border-[#F0E8E0] overflow-hidden transition-all hover:shadow-md hover:-translate-y-[1px] ${getStatusBorder(o.status)}`}>
                  {/* Desktop grid row */}
                  <div className="hidden lg:grid grid-cols-[40px_80px_1fr_90px_100px_100px_1fr_100px_110px_60px] items-center gap-2 px-4 py-3">
                    <Checkbox
                      checked={selected.has(o.id)}
                      onCheckedChange={() => toggleSelect(o.id)}
                      onClick={e => e.stopPropagation()}
                    />
                    <span className="text-xs font-mono text-[#9B8578] cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>#{o.id.slice(0, 8).toUpperCase()}</span>
                    <span className="font-semibold text-sm text-[#3B2617] truncate cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>{o.customer_name}</span>
                    <span className="text-xs text-[#9B8578] cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>{formatDate(o.created_at)}</span>
                    <div className="flex flex-col gap-0.5 cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>
                      {deliveryBadge && (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold inline-block w-fit ${deliveryBadge.className}`}>{deliveryBadge.text}</span>
                      )}
                      <span className="text-[10px] text-[#9B8578]">{formatDate(o.desired_date)}</span>
                    </div>
                    <span className="font-semibold text-sm text-[#3B2617] cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>{formatPrice(o.total)}</span>
                    <span className="text-xs text-[#7C6354] truncate cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>{getProductSummary(o.items as any[])}</span>
                    <div className="flex flex-col gap-1 items-start">
                      <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold inline-block w-fit ${STATUS_COLORS[o.status] || ''}`}>
                        {STATUS_LABELS[o.status] || o.status}
                      </span>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold inline-block w-fit ${FULFILLMENT_COLORS[(o.fulfillment_status as FulfillmentStatus) || 'pendiente']}`} title="Preparación">
                        {FULFILLMENT_LABELS[(o.fulfillment_status as FulfillmentStatus) || 'pendiente']}
                      </span>
                    </div>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold inline-block w-fit ${PAYMENT_COLORS[o.payment_status] || PAYMENT_COLORS.pendiente}`}>
                      {PAYMENT_LABELS[o.payment_status] || 'Pago Pendiente'}
                    </span>
                    <div className="flex items-center gap-1">
                      <button aria-label="Eliminar pedido"
                        onClick={e => { e.stopPropagation(); handleDeleteOne(o); }}
                        className="p-1.5 rounded-lg text-red-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        title="Eliminar pedido"
                      >
                        <Trash2 size={14} />
                      </button>
                      <div className="cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>
                        {expanded === o.id ? <ChevronUp size={14} className="text-[#9B8578]" /> : <ChevronDown size={14} className="text-[#9B8578]" />}
                      </div>
                    </div>
                  </div>

                  {/* Mobile card layout */}
                  <div className="lg:hidden p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <Checkbox
                          checked={selected.has(o.id)}
                          onCheckedChange={() => toggleSelect(o.id)}
                          onClick={e => e.stopPropagation()}
                        />
                        <div className="cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-mono text-[#9B8578]">#{o.id.slice(0, 8).toUpperCase()}</span>
                            <span className="font-semibold text-sm text-[#3B2617]">{o.customer_name}</span>
                            <span className="font-semibold text-sm text-[#3B2617]">{formatPrice(o.total)}</span>
                          </div>
                          <div className="flex items-center gap-2 flex-wrap mt-1.5">
                            <span className="text-xs text-[#9B8578]">{formatDate(o.created_at)}</span>
                            <span className="text-xs text-[#9B8578]">→ {formatDate(o.desired_date)}</span>
                            {deliveryBadge && (
                              <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${deliveryBadge.className}`}>{deliveryBadge.text}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 flex-wrap mt-1.5">
                            <span className="text-xs text-[#7C6354]">{getProductSummary(o.items as any[])}</span>
                            <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${STATUS_COLORS[o.status] || ''}`}>
                              {STATUS_LABELS[o.status] || o.status}
                            </span>
                            <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${FULFILLMENT_COLORS[(o.fulfillment_status as FulfillmentStatus) || 'pendiente']}`}>
                              {FULFILLMENT_LABELS[(o.fulfillment_status as FulfillmentStatus) || 'pendiente']}
                            </span>
                            <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${PAYMENT_COLORS[o.payment_status] || PAYMENT_COLORS.pendiente}`}>
                              {PAYMENT_LABELS[o.payment_status] || 'Pago Pendiente'}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button aria-label="Eliminar"
                          onClick={e => { e.stopPropagation(); handleDeleteOne(o); }}
                          className="p-1.5 rounded-lg text-red-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        >
                          <Trash2 size={14} />
                        </button>
                        <div className="cursor-pointer" onClick={() => setExpanded(expanded === o.id ? null : o.id)}>
                          {expanded === o.id ? <ChevronUp size={14} className="text-[#9B8578]" /> : <ChevronDown size={14} className="text-[#9B8578]" />}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Expanded detail */}
                  {expanded === o.id && (
                    <div className="px-4 pb-4 border-t border-[#F0E8E0] pt-3 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                        <div><span className="text-[#9B8578]">Tel:</span> <span className="text-[#3B2617]">{o.customer_phone}</span></div>
                        <div><span className="text-[#9B8578]">Email:</span> <span className="text-[#3B2617]">{o.customer_email}</span></div>
                        <div><span className="text-[#9B8578]">Horario:</span> <span className="text-[#3B2617]">{o.preferred_time}</span></div>
                      </div>

                      {/* Payment summary strip */}
                      {(() => {
                        const filteredTotal = (o.items as any[])
                          .filter((item: any) => !item.isCustomizable)
                          .reduce((sum: number, item: any) => sum + (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0), 0);
                        const total = filteredTotal || Number(o.total) || 0;
                        const isBalancePaid = !!o.balance_paid_at;
                        const paid = isBalancePaid ? total : Math.min(total, Math.max(0, Number(o.deposit_amount) || 0));
                        const remaining = Math.max(0, total - paid);
                        const progress = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
                        return (
                          <div className="rounded-lg border border-[#F0E8E0] bg-[#FFFBF5] p-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                            <span className="text-[#9B8578]">Seña: <strong className="text-espresso">{formatPrice(paid)} / {formatPrice(total)}</strong></span>
                            <span className="text-[#9B8578]">Saldo: <strong className={remaining > 0 ? 'text-red-600' : 'text-emerald-700'}>{formatPrice(remaining)}</strong></span>
                            <div className="flex items-center gap-2 flex-1 min-w-[140px]">
                              <div className="flex-1 h-1.5 rounded-full bg-[#F0E8E0] overflow-hidden">
                                <div className={`h-full ${progress >= 100 ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: `${progress}%` }} />
                              </div>
                              <span className="font-semibold text-espresso">{progress}%</span>
                            </div>
                            <button
                              onClick={(e) => { e.stopPropagation(); setPaymentOrder(o); }}
                              className="flex items-center gap-1.5 rounded-lg bg-espresso text-white px-3 py-1.5 text-xs font-semibold hover:bg-espresso/90"
                            >
                              <Wallet size={13} /> Gestionar Pagos
                            </button>
                          </div>
                        );
                      })()}

                      {(o.items as any[]).some((item: any) => item.isCustomizable) && (
                        <div className="rounded-lg bg-blush/30 border border-dusty-pink/30 p-3 text-sm text-espresso/80">
                          <p>
                            ⚠️ Este pedido incluye productos personalizados. El presupuesto debe ser confirmado
                            y actualizado manualmente después de validar detalles con el cliente.
                          </p>
                        </div>
                      )}

                      {o.notes && <p className="text-sm text-[#7C6354] bg-[#FFFBF5] rounded-lg p-3">{o.notes}</p>}
                      {o.gift_message && (
                        <div className="rounded-lg border-l-4 border-dusty-pink bg-blush/30 p-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-dusty-pink mb-1">Mensaje del cliente:</p>
                          <p className="text-sm text-espresso italic">{o.gift_message}</p>
                        </div>
                      )}
                      <div className="space-y-1">
                        {(o.items as any[]).map((item: any, i: number) => (
                          <div key={i} className="flex items-center justify-between text-sm">
                            <span className="text-[#3B2617]">
                              {item.productName}{item.variantLabel ? ` — ${item.variantLabel}` : ''} x{item.quantity}
                            </span>
                            {item.isCustomizable ? (
                              <span className="text-[#9B8578] italic">Presupuesto a confirmar</span>
                            ) : (
                              <span className="text-[#3B2617] font-semibold">{formatPrice(item.unitPrice * item.quantity)}</span>
                            )}
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-4 pt-2">
                        <div className="flex items-center gap-2">
                          <label className="text-xs font-semibold text-[#9B8578] uppercase">Estado:</label>
                          <select
                            value={o.status}
                            onChange={e => updateStatus.mutate({ id: o.id, status: e.target.value })}
                            className="rounded-lg border border-[#E8DDD4] bg-white px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
                          >
                            <option value="pending">Pendiente</option>
                            <option value="confirmed">Confirmado</option>
                            <option value="completed">Completado</option>
                            <option value="picked_up">Retirado</option>
                            <option value="cancelled">Cancelado</option>
                          </select>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-xs font-semibold text-[#9B8578] uppercase">Pago:</label>
                          <select
                            value={o.payment_status || 'pendiente'}
                            onChange={e => updatePayment.mutate({ id: o.id, payment_status: e.target.value })}
                            className="rounded-lg border border-[#E8DDD4] bg-white px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
                          >
                            <option value="pendiente">Pendiente</option>
                            <option value="seña_recibida">Seña Recibida</option>
                            <option value="pagado_completo">Pagado Completo</option>
                          </select>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-xs font-semibold text-[#9B8578] uppercase">Preparación:</label>
                          <select
                            value={(o.fulfillment_status as FulfillmentStatus) || 'pendiente'}
                            onChange={e => updateFulfillment.mutate({ id: o.id, fulfillment_status: e.target.value as FulfillmentStatus })}
                            className="rounded-lg border border-[#E8DDD4] bg-white px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
                          >
                            {FULFILLMENT_VALUES.map(v => (
                              <option key={v} value={v}>{FULFILLMENT_LABELS[v]}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-4 mt-6">
              <button
                onClick={() => { setPage(p => Math.max(0, p - 1)); setSelected(new Set()); }}
                disabled={page === 0}
                className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                  page === 0 ? 'text-warm-gray/40 cursor-not-allowed' : 'text-espresso hover:bg-blush'
                }`}
              >
                ← Anterior
              </button>
              <span className="text-sm font-semibold text-[#9B8578]">
                Página {page + 1} de {totalPages}
              </span>
              <button
                onClick={() => { setPage(p => Math.min(totalPages - 1, p + 1)); setSelected(new Set()); }}
                disabled={page >= totalPages - 1}
                className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                  page >= totalPages - 1 ? 'text-warm-gray/40 cursor-not-allowed' : 'text-espresso hover:bg-blush'
                }`}
              >
                Siguiente →
              </button>
            </div>
          )}
        </>
      )}

      <ManualOrderModal open={showManualOrder} onOpenChange={setShowManualOrder} />
      <Suspense fallback={null}>
        <ExcelImportModal open={showExcelImport} onOpenChange={setShowExcelImport} existingOrders={countsData || []} />
      </Suspense>
      {paymentOrder && (
        <PagosPedidoAdmin order={paymentOrder} open={!!paymentOrder} onOpenChange={(v) => !v && setPaymentOrder(null)} />
      )}

      {/* Delete confirmation dialog */}
      <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget && deleteTarget.ids.length === 1
                ? '¿Eliminar este pedido?'
                : `¿Eliminar ${deleteTarget?.ids.length} pedidos?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.ids.length === 1
                ? `Se eliminará permanentemente ${deleteTarget.label}. Esta acción no se puede deshacer.`
                : `Se eliminarán permanentemente ${deleteTarget?.label}. Esta acción no se puede deshacer.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deleteOrders.isPending ? 'Eliminando...' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
