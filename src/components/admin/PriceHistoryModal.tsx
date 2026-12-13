import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Download, Loader2, Search, Undo2 } from 'lucide-react';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';
import { formatPrice } from '@/lib/formatPrice';
import { toCsv } from '@/lib/csv';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

type PriceLog = Tables<'price_change_log'>;
const columns = 'id,batch_id,created_at,kind,product_id,variant_id,product_name,variant_label,old_price,new_price,old_label,new_label,source,reverted_at,note,actor';
const dateAR = (date: string | null) => date ? new Date(date).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short' }) : '—';
const sourceLabel = (source: string | null) => source === 'revert' ? 'Reversión' : source === 'sheet' ? 'Planilla' : '—';
const price = (value: number | null) => value === null ? '—' : formatPrice(value);
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export function selectablePriceHistoryRows(rows: PriceLog[], allRows: PriceLog[]) {
  const derivedKeys = new Set(allRows.filter(r => r.kind === 'variant').map(r => `${r.batch_id}:${r.product_id}`));
  return rows.filter(r => r.source === 'sheet' && !r.reverted_at && (r.kind === 'variant' || r.kind === 'product') &&
    !(r.kind === 'product' && derivedKeys.has(`${r.batch_id}:${r.product_id}`)));
}
const revertResultSchema = z.object({ batchId: z.string().uuid(), reverted: z.number().int().nonnegative(), skipped: z.array(z.object({ id: z.string(), reason: z.string() })) });
const skippedLabel = (reason: string) => reason === 'changed_since' ? 'el valor cambió después, no se revirtió' : reason === 'not_found' ? 'ya no existe' : 'ya fue revertido o no admite reversión';

export function ProductPriceHistory({ productId }: { productId: string }) {
  const [open, setOpen] = useState(false);
  const { data = [], isLoading, isError } = useQuery({
    queryKey: ['product-price-history', productId], enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.from('price_change_log').select(columns).eq('product_id', productId).order('created_at', { ascending: false }).order('id').limit(20);
      if (error) throw error;
      return data ?? [];
    },
  });
  return <Collapsible open={open} onOpenChange={setOpen} className="border-t border-border py-2">
    <CollapsibleTrigger asChild><Button type="button" variant="ghost" className="h-auto w-full justify-between px-0 text-espresso">Historial de precios<ChevronDown className="h-4 w-4" /></Button></CollapsibleTrigger>
    <CollapsibleContent className="space-y-2 pt-2 text-xs text-warm-gray">
      {isLoading ? <p>Cargando historial…</p> : isError ? <p role="alert">No pude cargar el historial.</p> : data.length === 0 ? <p>Sin cambios registrados.</p> : data.map(r => <div key={r.id} className="break-words border-b border-border pb-2">
        <p>{dateAR(r.created_at)} · {r.variant_label ?? 'Precio base'}</p>
        <p className="text-espresso">{price(r.old_price)} → {price(r.new_price)} · {sourceLabel(r.source)}</p>
        {r.note && <p>{r.note}</p>}
      </div>)}
    </CollapsibleContent>
  </Collapsible>;
}

export default function PriceHistoryModal({ onClose, onReverted, initialBatchId }: { onClose: () => void; onReverted: () => void | Promise<unknown>; initialBatchId?: string }) {
  const [rows, setRows] = useState<PriceLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(initialBatchId ? [initialBatchId] : []));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ batchId?: string; logIds?: string[]; count: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<z.infer<typeof revertResultSchema> | null>(null);
  const lock = useRef(false);
  const alive = useRef(true);
  const load = async () => {
    setLoading(true); setError('');
    try {
      const all: PriceLog[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from('price_change_log').select(columns).order('created_at', { ascending: false }).order('id').range(offset, offset + 999);
        if (error) throw error;
        all.push(...(data ?? []));
        if (!data || data.length < 1000) break;
      }
      if (alive.current) { setRows(all); setSelected(new Set()); }
    } catch { if (alive.current) setError('No pude cargar el historial. Intentá nuevamente.'); }
    finally { if (alive.current) setLoading(false); }
  };
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);
  const filtered = useMemo(() => rows.filter(r => normalize(r.product_name ?? '').includes(normalize(search))), [rows, search]);
  const groups = useMemo(() => {
    const map = new Map<string, PriceLog[]>();
    for (const row of filtered) map.set(row.batch_id, [...(map.get(row.batch_id) ?? []), row]);
    return [...map.entries()].sort((a, b) => new Date(b[1][0]?.created_at ?? 0).getTime() - new Date(a[1][0]?.created_at ?? 0).getTime());
  }, [filtered]);
  const eligibleIds = useMemo(() => new Set(selectablePriceHistoryRows(rows, rows).map(r => r.id)), [rows]);
  const exportHistory = () => {
    const csv = toCsv([
      ['Lote', 'Fecha y hora (Argentina)', 'Producto', 'Variante', 'Precio anterior', 'Precio nuevo', 'Nombre anterior', 'Nombre nuevo', 'Origen', 'Nota', 'Revertido'],
      ...filtered.map(r => [r.batch_id, dateAR(r.created_at), r.product_name, r.variant_label, r.old_price, r.new_price, r.old_label, r.new_label, sourceLabel(r.source), r.note, r.reverted_at ? dateAR(r.reverted_at) : 'No']),
    ]);
    const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a'); a.href = url; a.download = `historial_precios_${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const revert = async () => {
    if (!confirm || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    const request = confirm.batchId ? { batchId: confirm.batchId } : { logIds: confirm.logIds };
    setConfirm(null);
    try {
      const { data, error } = await supabase.functions.invoke('sync-prices-from-sheet', { body: { mode: 'revert', ...request } });
      if (error) throw error;
      const parsed = revertResultSchema.parse(data);
      if (alive.current) setResult(parsed);
      await onReverted();
      await load();
    } catch { if (alive.current) setError('No pude confirmar la reversión. Actualizá el historial y revisá los precios antes de intentarlo nuevamente.'); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  return <><Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent aria-describedby={undefined} className="admin-modal z-[10002] flex max-h-[90dvh] w-[calc(100%-1rem)] max-w-4xl flex-col overflow-hidden bg-background text-foreground [&>button.absolute]:!min-h-0 [&>button.absolute]:!h-8 [&>button.absolute]:!w-8" onEscapeKeyDown={e => { if (busy) e.preventDefault(); }} onPointerDownOutside={e => { if (busy) e.preventDefault(); }}>
      <DialogTitle className="admin-modal-title pr-8 font-display text-espresso">Historial de precios</DialogTitle>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-48"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Filtrar historial por producto" placeholder="Buscar por producto" className="pl-10" value={search} onChange={e => setSearch(e.target.value)} disabled={busy} /></div>
        <Button size="sm" variant="outline" onClick={exportHistory} disabled={loading || !filtered.length}><Download className="mr-2 h-4 w-4" />Exportar historial (CSV)</Button>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain">
        {error && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{error}</p><Button variant="outline" disabled={busy} onClick={() => void load()}>Actualizar historial</Button></div>}
        {busy && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Revirtiendo cambios…</p>}
        {result && <div role="status" className="space-y-2 border-b border-border pb-3 text-sm">
          <p className="font-semibold text-espresso">{result.reverted} {result.reverted === 1 ? 'cambio revertido' : 'cambios revertidos'}</p>
          {result.skipped.map(s => { const row = rows.find(r => r.id === s.id); return <p key={s.id} className="break-words">{row?.product_name ?? 'Cambio'}{row?.variant_label ? ` — ${row.variant_label}` : ''}: {skippedLabel(s.reason)}</p>; })}
        </div>}
        {loading ? <p role="status" className="py-6 text-center text-warm-gray">Cargando historial…</p> : groups.length === 0 ? <p className="py-6 text-center text-warm-gray">No hay cambios para esta búsqueda.</p> : groups.map(([batchId, changes]) => {
          const first = changes[0];
          const fullBatch = rows.filter(r => r.batch_id === batchId);
          const eligible = fullBatch.filter(r => eligibleIds.has(r.id));
          const checked = changes.filter(r => selected.has(r.id) && eligibleIds.has(r.id));
          return <Collapsible key={batchId} open={expanded.has(batchId)} onOpenChange={open => setExpanded(previous => { const next = new Set(previous); if (open) next.add(batchId); else next.delete(batchId); return next; })} className="border-b border-border pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CollapsibleTrigger asChild><Button variant="ghost" className="h-auto min-w-0 justify-start gap-2 whitespace-normal px-0 text-left text-espresso"><ChevronDown className="h-4 w-4 shrink-0" /><span>{dateAR(first?.created_at ?? null)} · {fullBatch.length} cambios · {sourceLabel(first?.source ?? null)}</span></Button></CollapsibleTrigger>
              {first?.source === 'sheet' && <Button size="sm" variant="outline" disabled={busy || eligible.length === 0} onClick={() => setConfirm({ batchId, count: eligible.length })}><Undo2 className="mr-2 h-4 w-4" />Revertir lote</Button>}
            </div>
            {[...new Set(changes.map(r => r.note).filter(Boolean))].map(note => <p key={note} className="break-words text-xs text-warm-gray">{note}</p>)}
            <CollapsibleContent className="space-y-2 pt-3">
              {changes.map(r => <div key={r.id} className="flex items-start gap-3 border-t border-border py-2 text-sm">
                <div className="w-4 shrink-0 pt-1">{eligibleIds.has(r.id) && <Checkbox className="!h-4 !w-4 !min-h-0" aria-label={`Seleccionar ${r.product_name ?? 'producto'} — ${r.variant_label ?? 'Precio base'}`} disabled={busy} checked={selected.has(r.id)} onCheckedChange={v => setSelected(previous => { const next = new Set(previous); if (v === true) next.add(r.id); else next.delete(r.id); return next; })} />}</div>
                <div className="min-w-0 flex-1 break-words"><p className="font-semibold text-espresso">{r.product_name ?? 'Producto'} — {r.variant_label ?? 'Precio base'}</p><p>{price(r.old_price)} → {price(r.new_price)}</p>
                  {r.old_label !== null && r.new_label !== null && r.old_label !== r.new_label && <p>{r.old_label} → {r.new_label}</p>}
                  <div className="mt-1 flex flex-wrap gap-1">{r.reverted_at && <Badge variant="outline">Revertido · {dateAR(r.reverted_at)}</Badge>}{r.source === 'revert' && <Badge variant="outline">Reversión</Badge>}{r.kind === 'product' && fullBatch.some(v => v.kind === 'variant' && v.product_id === r.product_id) && <Badge variant="outline">Precio base calculado</Badge>}</div>
                </div>
              </div>)}
              {first?.source === 'sheet' && <Button size="sm" variant="outline" disabled={busy || checked.length === 0} onClick={() => setConfirm({ logIds: checked.map(r => r.id), count: checked.length })}>Revertir seleccionados ({checked.length})</Button>}
            </CollapsibleContent>
          </Collapsible>;
        })}
      </div>
    </DialogContent>
  </Dialog>
  <AlertDialog open={Boolean(confirm)} onOpenChange={open => { if (!open) setConfirm(null); }}>
    <AlertDialogContent className="admin-modal z-[10003] bg-background text-foreground">
      <AlertDialogHeader><AlertDialogTitle>¿Revertir {confirm?.count} cambios?</AlertDialogTitle><AlertDialogDescription>Voy a restaurar los valores anteriores solo si no cambiaron después de la sincronización.</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction onClick={() => void revert()}>Confirmar reversión</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog></>;
}

let activeHistory: HTMLElement | null = null;
export function openPriceHistoryModal(onReverted: () => void | Promise<unknown>, initialBatchId?: string) {
  if (activeHistory) return;
  const host = document.createElement('div'); activeHistory = host; document.body.appendChild(host);
  const root = createRoot(host);
  const onClose = () => { root.unmount(); host.remove(); activeHistory = null; };
  root.render(<PriceHistoryModal onClose={onClose} onReverted={onReverted} initialBatchId={initialBatchId} />);
}