import { useState, useMemo } from 'react';
import { toCsv } from '@/lib/csv';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search, Download, ChevronDown, ChevronUp, Users, Trash2, MessageCircle, TrendingUp, DollarSign, UserCheck, Crown } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { formatPrice } from '@/lib/formatPrice';
import { buildWhatsAppUrl } from '@/lib/insightEngine';
import { Checkbox } from '@/components/ui/checkbox';
import ActionConfirmModal from '@/components/admin/ActionConfirmModal';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useDebounce } from '@/hooks/useDebounce';
import { groupCustomers, bulkRecipients, possibleDuplicate, resolveCustomerKey } from '@/lib/customerKey';
import { useCustomerProfiles } from '@/hooks/useCustomerProfiles';
import { validateArgentineMobile } from '@/lib/phoneValidation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { fetchAll } from '@/lib/fetchAll';

const PAGE_SIZE = 10;

type Segment = 'all' | 'loyal' | 'recurring' | 'new' | 'inactive';
const SEGMENT_OPTIONS: { value: Segment; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'new', label: 'Nuevos' },
  { value: 'recurring', label: 'Frecuentes' },
  { value: 'loyal', label: 'Fieles' },
  { value: 'inactive', label: 'Inactivos' },
];
const SEGMENT_STYLES: Record<string, string> = {
  loyal: 'bg-amber-100 text-amber-700',
  recurring: 'bg-amber-100 text-amber-700',
  new: 'bg-green-100 text-green-700',
  inactive: 'bg-red-100 text-red-700',
};
const SEGMENT_LABELS: Record<string, string> = {
  loyal: '⭐ Fiel',
  recurring: '🔁 Frecuente',
  new: '🟢 Nuevo',
  inactive: '🔴 Inactivo',
};

const MSG_TEMPLATES = [
  { value: 'custom', label: 'Escribir libre' },
  { value: 'reactivation', label: 'Reactivación', text: '¡Hola! 🎂 Desde Le Sucrée te extrañamos. Tenemos novedades. ¡Esperamos tu próximo pedido! 🤎' },
  { value: 'news', label: 'Novedad', text: '¡Hola! 🆕 En Le Sucrée tenemos algo nuevo para vos. Consultanos. 🤎' },
  { value: 'thanks', label: 'Agradecimiento', text: '¡Hola! Desde Le Sucrée queremos agradecerte por elegirnos. ¡Sos parte de nuestra familia! 🤎' },
];

export default function AdminClientes() {
  const qc = useQueryClient();
  const profiles = useCustomerProfiles();
  const [showInternal, setShowInternal] = useState(false);
  const [noPhoneOnly, setNoPhoneOnly] = useState(false);
  const [sortSpent, setSortSpent] = useState('desc');
  const [phoneEdit, setPhoneEdit] = useState<string | null>(null);
  const [phoneValue, setPhoneValue] = useState('');
  const [busyProfile, setBusyProfile] = useState(false);
  const [mergeKeys, setMergeKeys] = useState<string[]>([]);
  const [mainKey, setMainKey] = useState('');
  const [mainName, setMainName] = useState('');
  const [undoKey, setUndoKey] = useState<string | null>(null);
  const [dismissedPairs, setDismissedPairs] = useState<string[]>(() => {
    try { const value = JSON.parse(localStorage.getItem('customer-duplicate-dismissals') || '[]'); return Array.isArray(value) ? value.filter(x => typeof x === 'string') : []; } catch { return []; }
  });
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [segmentFilter, setSegmentFilter] = useState<Segment>('all');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<{ keys: string[]; emails: string[]; names: string[]; orderIds: string[] } | null>(null);
  const [groupModal, setGroupModal] = useState(false);
  const [groupMessage, setGroupMessage] = useState('');
  const [groupTemplate, setGroupTemplate] = useState('custom');
  const [whatsappModal, setWhatsappModal] = useState<any>(null);

  const { data: orders, isLoading } = useQuery({
    queryKey: ['admin-customers-orders'],
    queryFn: async () => {
      return fetchAll<any>(() => supabase.from('orders').select('*').order('created_at', { ascending: false }).order('id'));
    },
  });

  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000).toISOString();

  const allCustomers = useMemo(() => groupCustomers(orders || [], profiles.aliasMap, profiles.profileMap, true), [orders, profiles.aliasMap, profiles.profileMap]);
  const customers = allCustomers.filter(c => !c.isInternal);
  const visibleCustomers = showInternal ? allCustomers : customers;
  const noPhoneCount = visibleCustomers.filter(c => !c.phone).length;
  const duplicatePairs = useMemo(() => {
    const pairs: { a: typeof allCustomers[0]; b: typeof allCustomers[0]; id: string }[] = [];
    for (let i = 0; i < allCustomers.length; i++) for (let j = i + 1; j < allCustomers.length; j++) {
      const a = allCustomers[i], b = allCustomers[j], id = JSON.stringify([a.key, b.key].sort());
      if (possibleDuplicate(a, b) && !dismissedPairs.includes(id)) pairs.push({ a, b, id });
    }
    return pairs;
  }, [allCustomers, dismissedPairs]);
  const openMerge = (keys: string[]) => {
    const candidates = allCustomers.filter(c => keys.includes(c.key));
    if (candidates.length < 2) return;
    setMergeKeys(candidates.map(c => c.key)); setMainKey(candidates[0].key); setMainName(candidates[0].name);
  };
  const mergeCustomers = allCustomers.filter(c => mergeKeys.includes(c.key));
  const saveFlag = async (key: string, changes: { isInternal?: boolean; isWholesale?: boolean }) => {
    setBusyProfile(true);
    try { await profiles.saveProfile(key, changes); toast.success('Cliente actualizado'); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'No pude guardar el cliente.'); }
    finally { setBusyProfile(false); }
  };
  const savePhone = async (customer: typeof allCustomers[0]) => {
    if (busyProfile) return;
    const result = validateArgentineMobile(phoneValue);
    if (!result.valid || !result.normalized) { toast.error(result.reason); return; }
    const key = resolveCustomerKey(`phone:${result.normalized}`, profiles.aliasMap);
    const other = allCustomers.find(c => c.key !== customer.key && (c.key === key || c.phone === result.normalized || c.keys.includes(`phone:${result.normalized}`)));
    if (other) { openMerge([customer.key, other.key]); toast.info('Este teléfono pertenece a otro cliente. Revisá la fusión.'); return; }
    setBusyProfile(true);
    try { await profiles.saveProfile(customer.key, { phone: result.normalized }); setPhoneEdit(null); toast.success('Teléfono guardado'); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'No pude guardar el teléfono.'); }
    finally { setBusyProfile(false); }
  };
  const confirmMerge = async () => {
    if (busyProfile || mergeCustomers.length < 2) return;
    const main = mergeCustomers.find(c => c.key === mainKey);
    if (!main) return;
    const keys = [...new Set(mergeCustomers.filter(c => c.key !== mainKey).flatMap(c => [c.key, ...c.keys]))].filter(k => k !== mainKey);
    setBusyProfile(true);
    try { await profiles.merge(mainKey, keys, mainName.trim() || main.name); setMergeKeys([]); setSelected(new Set()); setPage(0); toast.success('Clientes fusionados'); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'No pude fusionar los clientes.'); }
    finally { setBusyProfile(false); }
  };

  const getSegment = (c: typeof customers[0]): string => {
    if (c.orders.length >= 3) return 'loyal';
    if (c.orders.length === 2) return 'recurring';
    if (c.orders.length === 1 && c.firstOrder >= thirtyDaysAgo) return 'new';
    if (c.lastOrder < thirtyDaysAgo) return 'inactive';
    return 'new';
  };

  const getFrequency = (c: typeof customers[0]): string => {
    if (c.orders.length < 2) return c.orders.length === 1 ? `Primera compra el ${formatDate(c.firstOrder)}` : '';
    const dates = c.orders.map(o => new Date(o.created_at).getTime()).sort((a, b) => a - b);
    let totalDiff = 0;
    for (let i = 1; i < dates.length; i++) totalDiff += dates[i] - dates[i - 1];
    const avgDays = Math.round(totalDiff / (dates.length - 1) / 86400000);
    return `Frecuencia: Pide cada ~${avgDays} días`;
  };

  const filtered = visibleCustomers.filter(c => {
    const q = debouncedSearch.toLowerCase().trim();
    const matchSearch = !q ||
      (c.name || '').toLowerCase().includes(q) ||
      (c.phone || '').toLowerCase().includes(q) ||
      (c.email || '').toLowerCase().includes(q);
    const matchSegment = segmentFilter === 'all' || getSegment(c) === segmentFilter;
    return matchSearch && matchSegment && (!noPhoneOnly || !c.phone);
  }).sort((a, b) => sortSpent === 'desc' ? b.totalSpent - a.totalSpent : a.totalSpent - b.totalSpent);

  // KPIs
  const totalCustomers = customers.length;
  const retentionCount = customers.filter(c => c.orders.length > 1).length;
  const retentionRate = totalCustomers > 0 ? Math.round((retentionCount / totalCustomers) * 100) : 0;
  const avgTicket = totalCustomers > 0 ? Math.round(customers.reduce((s, c) => s + c.totalSpent, 0) / totalCustomers) : 0;
  const mostValuable = customers[0];

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paginated = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const formatDate = (d: string) => {
    if (!d) return '—';
    const dateObj = new Date(d);
    if (isNaN(dateObj.getTime())) return '—';
    return dateObj.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };

  const STATUS_LABELS: Record<string, string> = { pending: 'Pendiente', confirmed: 'Confirmado', completed: 'Completado', picked_up: 'Retirado', cancelled: 'Cancelado' };

  const exportCSV = () => {
    if (!filtered.length) return;
    const headers = ['Nombre', 'Email', 'Teléfono', 'Total Pedidos', 'Total Gastado', 'Último Pedido', 'Segmento'];
    const rows = filtered.map(c => [c.name, c.email, c.phone, c.orders.length, c.totalSpent, formatDate(c.lastOrder), SEGMENT_LABELS[getSegment(c)]]);
    const csv = toCsv([headers, ...rows]);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `clientes_${new Date().toISOString().split('T')[0]}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const deleteCustomers = useMutation({
    mutationFn: async (orderIds: string[]) => {
      for (let i = 0; i < orderIds.length; i += 200) {
        const { error } = await supabase.from('orders').delete().in('id', orderIds.slice(i, i + 200));
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success('Cliente(s) eliminado(s) correctamente');
      setSelected(new Set()); setDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ['admin-customers-orders'] });
    },
    onError: () => toast.error('Error al eliminar. Intentá de nuevo.'),
  });

  const clientKey = (c: { key: string }) => c.key;
  const handleDeleteClick = (customer: typeof customers[0]) => {
    const key = clientKey(customer);
    setDeleteTarget({ keys: [key], emails: [customer.email], names: [customer.name], orderIds: customer.orders.map(o => o.id) });
  };
  const handleBulkDelete = () => {
    const targets = filtered.filter(c => selected.has(clientKey(c)));
    setDeleteTarget({ keys: targets.map(c => clientKey(c)), emails: targets.map(c => c.email), names: targets.map(c => c.name), orderIds: targets.flatMap(c => c.orders.map(o => o.id)) });
  };
  const confirmDelete = () => { if (deleteTarget) deleteCustomers.mutate(deleteTarget.orderIds); };
  const toggleSelect = (key: string) => { setSelected(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; }); };
  const toggleSelectAll = () => { if (selected.size === paginated.length) setSelected(new Set()); else setSelected(new Set(paginated.map(c => clientKey(c)))); };
  const allPageSelected = paginated.length > 0 && paginated.every(c => selected.has(clientKey(c)));

  const selectedClients = filtered.filter(c => selected.has(clientKey(c)));
  const { recipients, skipped } = bulkRecipients(selectedClients);

  const handleGroupSend = () => {
    if (!recipients.length || !groupMessage.trim()) return;
    let opened = 0;
    recipients.forEach((c, i) => {
      setTimeout(() => {
        const chat = window.open(buildWhatsAppUrl(c.phone, groupMessage), '_blank');
        if (chat) { opened++; chat.opener = null; }
        if (i === recipients.length - 1) toast.success(`WhatsApp abierto para ${opened} clientes ✓`);
      }, i * 1000);
    });
    setGroupModal(false); setSelected(new Set());
  };

  return (
    <div>
      <h2 className="font-display text-2xl font-bold text-espresso mb-6">Clientes</h2>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <div className="flex items-center gap-2 mb-1">
            <Users size={16} className="text-espresso" />
            <span className="text-xs text-warm-gray font-semibold uppercase">Clientes totales</span>
          </div>
          <p className="text-2xl font-bold text-espresso font-display">{isLoading ? '—' : totalCustomers}</p>
        </div>
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <div className="flex items-center gap-2 mb-1">
            <UserCheck size={16} className="text-espresso" />
            <span className="text-xs text-warm-gray font-semibold uppercase">Tasa de retención</span>
          </div>
          <p className="text-2xl font-bold text-espresso font-display">{isLoading ? '—' : `${retentionRate}%`}</p>
          <div className="w-full h-1.5 bg-gray-100 rounded-full mt-1.5">
            <div className="h-full bg-espresso rounded-full transition-all" style={{ width: `${retentionRate}%` }} />
          </div>
        </div>
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <div className="flex items-center gap-2 mb-1">
            <DollarSign size={16} className="text-espresso" />
            <span className="text-xs text-warm-gray font-semibold uppercase">Ticket promedio</span>
          </div>
          <p className="text-2xl font-bold text-espresso font-display">{isLoading ? '—' : formatPrice(avgTicket)}</p>
        </div>
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <div className="flex items-center gap-2 mb-1">
            <Crown size={16} className="text-espresso" />
            <span className="text-xs text-warm-gray font-semibold uppercase">Cliente más valioso</span>
          </div>
          {mostValuable ? (
            <>
              <p className="text-lg font-bold text-espresso font-display truncate">{mostValuable.name}</p>
              <p className="text-xs text-warm-gray">{formatPrice(mostValuable.totalSpent)} en {mostValuable.orders.length} {mostValuable.orders.length === 1 ? 'pedido' : 'pedidos'}</p>
            </>
          ) : <p className="text-lg font-bold text-espresso">—</p>}
        </div>
      </div>

      {profiles.isError && <p role="status" className="mb-3 text-sm text-warm-gray">No pude cargar los perfiles. Muestro los clientes sin fusiones.</p>}
      {duplicatePairs.length > 0 && <section className="mb-4 border border-border rounded-lg p-3">
        <h3 className="font-semibold text-espresso">Posibles duplicados ({duplicatePairs.length})</h3>
        <div className="max-h-48 overflow-y-auto">{duplicatePairs.map(pair => <div key={pair.id} className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm">
          <span className="min-w-0 flex-1 break-words">{pair.a.name} / {pair.b.name}</span>
          <Button size="sm" variant="outline" onClick={() => openMerge([pair.a.key, pair.b.key])}>Revisar</Button>
          <Button size="sm" variant="ghost" onClick={() => { const next = [...dismissedPairs, pair.id]; setDismissedPairs(next); try { localStorage.setItem('customer-duplicate-dismissals', JSON.stringify(next)); } catch { toast.error('No pude guardar esta preferencia.'); } }}>No es el mismo</Button>
        </div>)}</div>
      </section>}
      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2"><Checkbox checked={showInternal} onCheckedChange={v => { setShowInternal(v === true); setPage(0); setSelected(new Set()); }} />Mostrar internos</label>
        <Button size="sm" variant={noPhoneOnly ? 'default' : 'outline'} onClick={() => { setNoPhoneOnly(!noPhoneOnly); setPage(0); setSelected(new Set()); }}>Sin teléfono ({noPhoneCount})</Button>
        <select aria-label="Ordenar por total gastado" className="rounded-lg border border-border bg-background px-3 py-2" value={sortSpent} onChange={e => { setSortSpent(e.target.value); setPage(0); }}><option value="desc">Mayor total gastado</option><option value="asc">Menor total gastado</option></select>
        {selected.size >= 2 && <Button size="sm" variant="outline" disabled={busyProfile} onClick={() => openMerge([...selected])}>Fusionar ({selected.size})</Button>}
      </div>
      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 mb-6">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-warm-gray" />
          <input placeholder="Buscar por nombre, teléfono o email..." value={search} onChange={e => { setSearch(e.target.value); setPage(0); setSelected(new Set()); }}
            className="w-full sm:w-80 rounded-lg border border-gray-200 bg-white pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30" />
        </div>
        <select value={segmentFilter} onChange={e => { setSegmentFilter(e.target.value as Segment); setPage(0); setSelected(new Set()); }}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30">
          {SEGMENT_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <div className="flex gap-2">
          {selected.size > 0 && (
            <button onClick={handleBulkDelete} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-sm text-red-600 font-semibold hover:bg-red-100 transition-colors">
              <Trash2 size={14} /> Eliminar ({selected.size})
            </button>
          )}
          <button onClick={exportCSV} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 bg-white text-sm text-warm-gray hover:bg-cream/50 transition-colors">
            <Download size={14} /> Exportar CSV
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <div key={i} className="h-14 bg-gray-200 animate-pulse rounded-xl" />)}</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12">
          <Users size={40} className="mx-auto text-warm-gray/30 mb-3" />
          <p className="text-warm-gray">Todavía no hay clientes registrados.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3 px-4 py-2 mb-1">
            <Checkbox checked={allPageSelected} onCheckedChange={toggleSelectAll} />
            <span className="text-xs text-warm-gray font-semibold">Seleccionar todos</span>
          </div>
          <div className="space-y-3">
            {paginated.map(c => {
              const key = clientKey(c);
              const isExpanded = expanded === key;
              const segment = getSegment(c);
              const lastOrder = c.orders[0] as any;
              const lastProduct = lastOrder ? (lastOrder.items as any[])?.[0]?.productName || '—' : '—';
              return (
                <div key={key} className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
                  <div className="flex items-center justify-between p-4 hover:bg-cream/30 transition-colors">
                    <div className="flex items-center gap-3 flex-wrap min-w-0">
                      <Checkbox checked={selected.has(key)} onCheckedChange={() => toggleSelect(key)} onClick={e => e.stopPropagation()} />
                       <div className="flex items-center gap-3 flex-wrap min-w-0 cursor-pointer" onClick={() => setExpanded(isExpanded ? null : key)}>
                         <span className="font-semibold text-sm text-espresso">{c.name || c.phone || c.email || 'Sin nombre'}</span>
                         <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${SEGMENT_STYLES[segment]}`}>{SEGMENT_LABELS[segment]}</span>
                         <span className="text-xs text-warm-gray">{c.email || c.phone || 'Sin contacto'}</span>
                         {c.isWholesale && <span className="text-xs rounded-full bg-cream px-2 py-0.5 text-espresso">Mayorista</span>}
                         {c.isInternal && <span className="text-xs text-warm-gray">Interno / prueba</span>}
                         {!c.phone && <span className="text-xs text-warm-gray">{c.invalidPhone ? 'Teléfono incompleto' : 'Sin teléfono'}</span>}
                         <span className="text-xs px-2 py-0.5 rounded-full bg-cream text-warm-gray font-semibold">
                           {c.orders.length} {c.orders.length === 1 ? 'pedido' : 'pedidos'}
                         </span>
                         <span className="font-semibold text-sm text-espresso">{formatPrice(c.totalSpent)}</span>
                         <span className="text-[10px] text-warm-gray/70">Última compra: {formatDate(c.lastOrder)}</span>
                       </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button aria-label="Eliminar cliente" onClick={e => { e.stopPropagation(); handleDeleteClick(c); }} className="p-1.5 rounded-lg text-red-400 hover:text-red-600 hover:bg-red-50 transition-colors" title="Eliminar cliente">
                        <Trash2 size={15} />
                      </button>
                      <div className="cursor-pointer" onClick={() => setExpanded(isExpanded ? null : key)}>
                        {isExpanded ? <ChevronUp size={16} className="text-warm-gray" /> : <ChevronDown size={16} className="text-warm-gray" />}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 px-4 pb-3 text-xs text-warm-gray">
                    <label className="flex items-center gap-2"><Checkbox disabled={busyProfile} checked={c.isInternal} onCheckedChange={v => void saveFlag(c.key, { isInternal: v === true })} />Interno / prueba</label>
                    <label className="flex items-center gap-2"><Checkbox disabled={busyProfile} checked={c.isWholesale} onCheckedChange={v => void saveFlag(c.key, { isWholesale: v === true })} />Mayorista</label>
                    {profiles.aliases.some(a => a.canonical_key === c.key && a.kind === 'merge') && <Button variant="link" size="sm" disabled={busyProfile} onClick={() => setUndoKey(c.key)}>Deshacer fusión</Button>}
                    {!c.phone && (phoneEdit === c.key ? <div className="flex flex-wrap items-center gap-2">
                      <Input autoFocus aria-label={`Teléfono de ${c.name}`} className="h-8 w-48" value={phoneValue} disabled={busyProfile} onChange={e => setPhoneValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void savePhone(c); } if (e.key === 'Escape') setPhoneEdit(null); }} />
                      <Button size="sm" variant="outline" disabled={busyProfile} onClick={() => void savePhone(c)}>Guardar</Button><Button size="sm" variant="ghost" onClick={() => setPhoneEdit(null)}>Cancelar</Button>
                    </div> : <Button variant="link" size="sm" onClick={() => { setPhoneEdit(c.key); setPhoneValue(c.invalidPhone); }}>Agregar teléfono</Button>)}
                  </div>
                  {isExpanded && (
                    <div className="px-4 pb-4 border-t border-gray-50 pt-3">
                      {/* Order history table */}
                      <p className="text-xs text-warm-gray mb-2 font-semibold">Historial de pedidos</p>
                      <div className="overflow-x-auto mb-3">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-xs text-warm-gray border-b">
                              <th className="text-left py-1 pr-3">Fecha</th>
                              <th className="text-left py-1 pr-3">Producto</th>
                              <th className="text-right py-1 pr-3">Monto</th>
                              <th className="text-left py-1">Estado</th>
                            </tr>
                          </thead>
                          <tbody>
                            {c.orders.map((o: any) => (
                              <tr key={o.id} className="border-b border-gray-50">
                                <td className="py-1.5 pr-3 text-xs text-warm-gray">{formatDate(o.created_at)}</td>
                                <td className="py-1.5 pr-3 text-xs text-espresso truncate max-w-[200px]">
                                  {(o.items as any[])?.map((i: any) => i.productName).join(', ')}
                                </td>
                                <td className="py-1.5 pr-3 text-xs text-espresso font-semibold text-right">{formatPrice(o.total)}</td>
                                <td className="py-1.5">
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                                    o.status === 'completed' || o.status === 'picked_up' ? 'bg-green-100 text-green-800' :
                                    o.status === 'cancelled' ? 'bg-red-100 text-red-800' :
                                    o.status === 'confirmed' ? 'bg-blue-100 text-blue-800' :
                                    'bg-yellow-100 text-yellow-800'
                                  }`}>{STATUS_LABELS[o.status] || o.status}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="text-xs text-warm-gray space-y-1 mb-3">
                        <p>Último pedido: {lastProduct} el {formatDate(c.lastOrder)} ({formatPrice(lastOrder?.total || 0)})</p>
                        <p>{getFrequency(c)}</p>
                        <p>Total gastado: <strong className="text-espresso">{formatPrice(c.totalSpent)}</strong></p>
                      </div>
                      <Button variant="outline" size="sm" disabled={!c.phone} onClick={() => setWhatsappModal({ clients: [{ name: c.name, phone: c.phone, email: c.email, lastProduct }] })}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 text-xs text-warm-gray hover:bg-cream/50 transition-colors">
                        <MessageCircle size={13} className="text-green-600" /> {c.phone ? 'Enviar mensaje WhatsApp' : 'Agregar teléfono'}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 mt-6">
              {Array.from({ length: totalPages }, (_, i) => (
                <button key={i} onClick={() => { setPage(i); setSelected(new Set()); }} className={`w-8 h-8 rounded-full text-sm font-semibold transition-colors ${page === i ? 'bg-dusty-pink text-white' : 'text-warm-gray hover:bg-blush'}`}>{i + 1}</button>
              ))}
            </div>
          )}
        </>
      )}

      {/* Floating group action bar */}
      {selected.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 bg-[#3C2A1A] text-white rounded-full shadow-2xl px-6 py-3 flex items-center gap-4">
          <span className="text-sm font-semibold">{selected.size} {selected.size === 1 ? 'cliente seleccionado' : 'clientes seleccionados'}</span>
          <button onClick={() => { setGroupModal(true); setGroupMessage(''); setGroupTemplate('custom'); }}
            className="px-4 py-1.5 rounded-full bg-white/20 text-sm font-semibold hover:bg-white/30 transition-colors flex items-center gap-1.5">
            <MessageCircle size={14} /> Enviar mensaje grupal
          </button>
        </div>
      )}

      {/* Group message modal */}
      {groupModal && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/50 animate-fade-in" onClick={() => setGroupModal(false)}>
          <div className="bg-white w-full max-w-lg md:rounded-xl rounded-t-xl shadow-2xl p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <h3 className="font-semibold text-espresso mb-4">Enviar mensaje grupal</h3>
            <div className="mb-3">
              <label className="text-xs font-semibold text-warm-gray uppercase">Plantilla</label>
              <select value={groupTemplate} onChange={e => {
                setGroupTemplate(e.target.value);
                const tpl = MSG_TEMPLATES.find(t => t.value === e.target.value);
                if (tpl?.text) setGroupMessage(tpl.text);
                else if (e.target.value === 'custom') setGroupMessage('');
              }} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm mt-1">
                {MSG_TEMPLATES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <textarea value={groupMessage} onChange={e => setGroupMessage(e.target.value)} rows={4} placeholder="Escribí tu mensaje..." className="w-full rounded-lg border border-gray-200 p-3 text-sm resize-none mb-3" />
            <div className="mb-3">
              <p className="text-xs font-semibold text-warm-gray mb-1">Destinatarios ({recipients.length}):</p>
              {skipped > 0 && <p className="text-xs text-warm-gray">{skipped} sin teléfono, se omiten</p>}
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {selectedClients.map(c => (
                  <div key={clientKey(c)} className="flex items-center justify-between text-xs">
                    <span className="text-espresso">{c.name} — {c.phone || (c.invalidPhone ? 'Teléfono incompleto' : 'Sin teléfono')}</span>
                    <button onClick={() => toggleSelect(clientKey(c))} className="text-red-400 hover:text-red-600">✕</button>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-xs text-warm-gray mb-4">⚠️ Cada mensaje se abre como conversación individual en WhatsApp. Vos decidís si lo enviás.</p>
            <div className="flex gap-3">
              <button onClick={() => setGroupModal(false)} className="flex-1 px-4 py-2.5 rounded-lg border border-gray-200 text-sm font-semibold text-warm-gray hover:bg-gray-50">Cancelar</button>
              <button onClick={handleGroupSend} disabled={!groupMessage.trim() || !recipients.length} className="flex-1 px-4 py-2.5 rounded-lg bg-[#8B6F4E] text-white text-sm font-semibold hover:bg-[#7A5F3E] disabled:opacity-50">
                Abrir WhatsApp para {recipients.length} {recipients.length === 1 ? 'cliente' : 'clientes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WhatsApp modal for individual client */}
      {whatsappModal && (
        <ActionConfirmModal open={true} onClose={() => setWhatsappModal(null)} variant="whatsapp" data={whatsappModal} />
      )}

      <Dialog open={mergeKeys.length > 0} onOpenChange={open => { if (!open && !busyProfile) setMergeKeys([]); }}>
        <DialogContent className="admin-modal bg-background text-foreground">
          <DialogTitle>Fusionar clientes</DialogTitle><DialogDescription>Elegí el cliente principal. Los pedidos no se modifican.</DialogDescription>
          <div className="space-y-2">{mergeCustomers.map(c => <label key={c.key} className="flex items-center gap-2 text-sm"><input type="radio" name="main-customer" checked={mainKey === c.key} disabled={busyProfile} onChange={() => { setMainKey(c.key); setMainName(c.name); }} />{c.name} · {c.orders.length} pedidos · {formatPrice(c.totalSpent)}</label>)}</div>
          <Input aria-label="Nombre del cliente principal" value={mainName} onChange={e => setMainName(e.target.value)} disabled={busyProfile} />
          <p className="text-sm">Total combinado: {mergeCustomers.reduce((n, c) => n + c.orders.length, 0)} pedidos · {formatPrice(mergeCustomers.reduce((n, c) => n + c.totalSpent, 0))}</p>
          <Button onClick={() => void confirmMerge()} disabled={busyProfile || mergeCustomers.length < 2}>{busyProfile ? 'Fusionando…' : 'Fusionar'}</Button>
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!undoKey} onOpenChange={open => { if (!open && !busyProfile) setUndoKey(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>¿Deshacer fusión?</AlertDialogTitle><AlertDialogDescription>Voy a separar las fusiones de este cliente. Los teléfonos agregados y los pedidos se conservan.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={busyProfile}>Cancelar</AlertDialogCancel><Button disabled={busyProfile} onClick={async () => { if (!undoKey) return; setBusyProfile(true); try { await profiles.undoMerge(undoKey); setUndoKey(null); setSelected(new Set()); toast.success('Fusión deshecha'); } catch (error) { toast.error(error instanceof Error ? error.message : 'No pude deshacer la fusión.'); } finally { setBusyProfile(false); } }}>Deshacer fusión</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget && deleteTarget.keys.length === 1 ? '¿Eliminar este cliente?' : `¿Eliminar ${deleteTarget?.keys.length} clientes?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.keys.length === 1
                ? `Se eliminará permanentemente a "${deleteTarget.names[0]}" y sus ${deleteTarget.orderIds.length} pedido(s), correspondientes a ${allCustomers.filter(c => deleteTarget.keys.includes(c.key)).reduce((n, c) => n + c.keys.length, 0)} cliente(s) originales. Esta acción no se puede deshacer.`
                : `Se eliminarán permanentemente ${allCustomers.filter(c => deleteTarget?.keys.includes(c.key)).reduce((n, c) => n + c.keys.length, 0)} clientes originales y sus ${deleteTarget?.orderIds.length ?? 0} pedido(s). Esta acción no se puede deshacer.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-red-600 hover:bg-red-700 text-white">
              {deleteCustomers.isPending ? 'Eliminando...' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
