import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';
import { ChevronDown, Download, Loader2, Search, Undo2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { formatPrice } from '@/lib/formatPrice';
import { toCsv } from '@/lib/csv';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { TooltipProvider } from '@/components/ui/tooltip';

const proposalSchema = z.object({
  kind: z.enum(['product', 'variant']), id: z.string(), productId: z.string(), productName: z.string(),
  variantLabel: z.string().nullable(), newLabel: z.string().nullable(), oldPrice: z.number().finite(),
  newPrice: z.number().finite(), changePct: z.number().finite().nullable(), flags: z.array(z.string()),
});
const previewSchema = z.object({
  proposals: z.array(proposalSchema),
  rejected: z.array(z.object({ rowNum: z.number(), productName: z.string(), variantName: z.string(), reason: z.string(), availableLabels: z.array(z.string()).optional() })),
  notInSheet: z.array(z.object({ productId: z.string(), productName: z.string(), variantId: z.string(), label: z.string() })),
  unchanged: z.number(),
  derivedBasePrices: z.array(z.object({ productId: z.string(), productName: z.string(), oldPrice: z.number(), newPrice: z.number() })),
});
const resultSchema = z.object({
  batchId: z.string(), applied: z.array(proposalSchema),
  skipped: z.array(z.object({ id: z.string(), reason: z.string() })), errors: z.array(z.string()).optional(),
});
export type PriceSyncProposal = z.infer<typeof proposalSchema>;
type Preview = z.infer<typeof previewSchema>;
type ApplyResult = z.infer<typeof resultSchema>;

const flagLabels: Record<string, string> = {
  big_change: 'cambio grande', name_mismatch: 'el nombre de la planilla no coincide con el producto',
  renamed_by_position: 'renombrar variante', no_db_variants: 'el producto no tiene variantes en el sitio',
  matched_by_name: 'encontrado por nombre',
};
const rejectionLabels: Record<string, string> = {
  invalid_product_id: 'ID con formato inválido', unknown_product_id: 'el ID no existe', unknown_category: 'categoría desconocida',
  ambiguous_product: 'hay varios productos con ese nombre; agregá el ID', product_not_found: 'producto no encontrado',
  missing_variant_name: 'falta el nombre de la variante', variant_not_found: 'no existe una variante con ese nombre',
  ambiguous_variant: 'hay dos variantes con el mismo nombre en el sitio', duplicate_row: 'fila repetida en la planilla',
  invalid_price: 'precio con formato inválido', missing_product_id: 'falta el ID del producto',
};
const keyOf = (p: PriceSyncProposal) => `${p.kind}:${p.id}`;
export function defaultPriceSyncSelection(proposals: PriceSyncProposal[]): Set<string> {
  return new Set(proposals.filter(p => p.flags.every(f => f === 'matched_by_name')).map(keyOf));
}
export function selectedPriceSyncChanges(proposals: PriceSyncProposal[], selected: Set<string>) {
  return proposals.filter(p => selected.has(keyOf(p))).map(({ kind, id, newPrice, newLabel }) => ({ kind, id, newPrice, newLabel }));
}
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function FlagBadge({ flag }: { flag: string }) {
  const amber = flag === 'big_change' || flag === 'renamed_by_position';
  return <Badge variant="outline" className={`max-w-full whitespace-normal break-words text-left font-normal ${amber ? 'border-gold-accent bg-gold-accent/15 text-espresso' : flag === 'name_mismatch' ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-muted text-muted-foreground'}`}>
    {flagLabels[flag] ?? 'revisar cambio'}
  </Badge>;
}
function CollapsedSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <Collapsible className="border-t border-border py-2">
    <CollapsibleTrigger asChild><Button variant="ghost" className="h-auto w-full justify-between gap-2 whitespace-normal px-0 text-left text-espresso"><span>{title}</span><ChevronDown className="h-4 w-4 shrink-0" /></Button></CollapsibleTrigger>
    <CollapsibleContent className="pt-2">{children}</CollapsibleContent>
  </Collapsible>;
}

export default function PriceSyncModal({ onClose, onApplied }: { onClose: () => void; onApplied: () => void | Promise<unknown> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<ApplyResult | null>(null);
  const alive = useRef(true);
  const applyLock = useRef(false);
  const load = async () => {
    setLoading(true); setError('');
    try {
      const { data, error: requestError } = await supabase.functions.invoke('sync-prices-from-sheet', { body: { mode: 'preview' } });
      if (requestError) throw requestError;
      const parsed = previewSchema.parse(data);
      if (!alive.current) return;
      setPreview(parsed); setSelected(defaultPriceSyncSelection(parsed.proposals));
    } catch {
      if (alive.current) setError('No pude cargar la vista previa. Intentá nuevamente.');
    } finally { if (alive.current) setLoading(false); }
  };
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);
  const visible = useMemo(() => (preview?.proposals ?? []).filter(p => normalize(p.productName).includes(normalize(search)) && (!onlyFlagged || p.flags.length > 0)), [preview, search, onlyFlagged]);
  const groups = useMemo(() => {
    const map = new Map<string, PriceSyncProposal[]>();
    for (const p of visible) map.set(p.productId, [...(map.get(p.productId) ?? []), p]);
    return [...map.entries()];
  }, [visible]);
  const selectionCount = preview ? selectedPriceSyncChanges(preview.proposals, selected).length : 0;
  const toggle = (p: PriceSyncProposal, checked: boolean) => setSelected(previous => {
    const next = new Set(previous); if (checked) next.add(keyOf(p)); else next.delete(keyOf(p)); return next;
  });
  const exportList = () => {
    if (!preview) return;
    const csv = toCsv([
      ['Producto', 'Variante actual', 'Variante nueva', 'Precio anterior', 'Precio nuevo', 'Cambio (%)', 'Alertas'],
      ...preview.proposals.map(p => [p.productName, p.variantLabel ?? '', p.newLabel ?? '', p.oldPrice, p.newPrice, p.changePct ?? '', p.flags.map(f => flagLabels[f] ?? 'revisar cambio').join('; ')]),
    ]);
    const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a'); a.href = url; a.download = `sincronizacion_precios_${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })}.csv`; a.click();
    URL.revokeObjectURL(url);
  };
  const apply = async () => {
    if (!preview || applyLock.current || result) return;
    const changes = selectedPriceSyncChanges(preview.proposals, selected);
    if (!changes.length) return;
    applyLock.current = true; setApplying(true); setError('');
    try {
      const { data, error: requestError } = await supabase.functions.invoke('sync-prices-from-sheet', { body: { mode: 'apply', changes, note } });
      if (requestError) throw requestError;
      const parsed = resultSchema.parse(data);
      if (alive.current) setResult(parsed);
      await onApplied();
    } catch {
      if (alive.current) setError('No pude confirmar el resultado. Cerrá y volvé a abrir la vista previa antes de intentarlo otra vez.');
    } finally { applyLock.current = false; if (alive.current) setApplying(false); }
  };
  return <TooltipProvider><Dialog open onOpenChange={open => { if (!open && !applying) onClose(); }}>
    <DialogContent aria-describedby={undefined} className="admin-modal z-[10000] flex max-h-[90dvh] w-[calc(100%-1rem)] max-w-5xl flex-col gap-3 overflow-hidden rounded-lg bg-background text-foreground [&>button.absolute]:!min-h-0 [&>button.absolute]:!h-8 [&>button.absolute]:!w-8" onEscapeKeyDown={e => { if (applying) e.preventDefault(); }} onPointerDownOutside={e => { if (applying) e.preventDefault(); }}>
      <DialogTitle className="admin-modal-title shrink-0 pr-8 font-display text-espresso">Sincronizar precios</DialogTitle>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading ? <div role="status" className="flex items-center justify-center gap-2 py-12 text-warm-gray"><Loader2 className="h-5 w-5 animate-spin" /> Cargando vista previa…</div> : <>
          {error && <div role="alert" className="mb-3 space-y-2 text-sm text-destructive"><p>{error}</p>{!preview && <Button variant="outline" onClick={() => void load()}>Reintentar</Button>}</div>}
          {preview && <>
            {result ? <div role="status" className="space-y-3 py-4">
              <h3 className="font-semibold text-espresso">{result.applied.length} {result.applied.length === 1 ? 'cambio aplicado' : 'cambios aplicados'}</h3>
              {result.skipped.length > 0 && <><p>{result.skipped.length} {result.skipped.length === 1 ? 'cambio no se aplicó' : 'cambios no se aplicaron'}</p><ul className="space-y-2 text-sm">{result.skipped.map((s, i) => {
                const p = preview.proposals.find(p => p.id === s.id);
                return <li key={`${s.id}:${i}`} className="break-words">{p?.productName ?? 'Producto'}{p?.variantLabel ? ` — ${p.variantLabel}` : ''}: {s.reason === 'sheet_changed' ? 'la planilla o el precio cambiaron; revisá una nueva vista previa' : 'no se pudo guardar el cambio'}</li>;
              })}</ul></>}
              {result.errors?.length ? <p className="text-destructive">Hubo problemas al completar la sincronización. Revisá los precios antes de volver a intentarlo.</p> : null}
              <Button variant="outline" disabled={!result.applied.length || applying} onClick={() => { void import('./PriceHistoryModal').then(({ openPriceHistoryModal }) => openPriceHistoryModal(onApplied, result.batchId)).catch(() => setError('No pude abrir el historial. Intentá nuevamente.')); }}><Undo2 className="mr-2 h-4 w-4" /> Deshacer esta sincronización</Button>
            </div> : <>
              {preview.proposals.length === 0 ? <p className="py-6 text-center font-semibold text-espresso">Todo está al día</p> : <>
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <div className="relative min-w-0 flex-1 basis-48"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Buscar por producto" placeholder="Buscar por producto" value={search} onChange={e => setSearch(e.target.value)} className="pl-10" disabled={applying} /></div>
                  <label className="flex items-center gap-2 text-sm"><Checkbox className="!h-4 !w-4 !min-h-0 shrink-0" checked={onlyFlagged} onCheckedChange={v => setOnlyFlagged(v === true)} disabled={applying} /> Solo con alertas</label>
                </div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex gap-1"><Button size="sm" variant="ghost" disabled={applying} onClick={() => setSelected(prev => new Set([...prev, ...visible.map(keyOf)]))}>Seleccionar todos</Button><Button size="sm" variant="ghost" disabled={applying} onClick={() => setSelected(prev => new Set([...prev].filter(key => !visible.some(p => keyOf(p) === key))))}>Ninguno</Button></div>
                  <Button variant="outline" size="sm" onClick={exportList}><Download className="mr-2 h-4 w-4" /> Descargar lista (CSV)</Button>
                </div>
                <p aria-live="polite" className="mb-2 text-sm text-warm-gray">{selectionCount} seleccionados de {preview.proposals.length} cambios</p>
                <Table className="block w-full text-sm sm:table sm:min-w-[640px]">
                  <TableHeader className="hidden sm:table-header-group"><TableRow><TableHead className="w-10"><span className="sr-only">Seleccionar</span></TableHead><TableHead>Variante</TableHead><TableHead>Precio anterior → nuevo</TableHead><TableHead>Cambio</TableHead><TableHead className="w-56">Alertas</TableHead></TableRow></TableHeader>
                  <TableBody className="block sm:table-row-group">{groups.map(([pid, ps]) => <Fragment key={pid}>
                    <TableRow className="block bg-muted/60 hover:bg-muted/60 sm:table-row"><TableCell colSpan={5} className="block whitespace-normal break-words font-semibold text-espresso sm:table-cell">{ps[0]?.productName}</TableCell></TableRow>
                    {ps.map(p => <TableRow className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 py-2 sm:table-row sm:py-0" key={keyOf(p)}>
                      <TableCell className="row-start-1 p-2 sm:p-4"><Checkbox className="!h-4 !w-4 !min-h-0 shrink-0" aria-label={`Seleccionar ${p.productName}${p.variantLabel ? ` — ${p.variantLabel}` : ''}`} checked={selected.has(keyOf(p))} onCheckedChange={v => toggle(p, v === true)} disabled={applying} /></TableCell>
                      <TableCell className="col-start-2 row-start-1 whitespace-normal break-words p-2 sm:max-w-48 sm:p-4">{p.newLabel !== null ? `${p.variantLabel} → ${p.newLabel}` : p.variantLabel ?? 'Precio base'}</TableCell>
                      <TableCell className="col-start-2 p-2 sm:p-4"><div className="whitespace-nowrap text-warm-gray">{formatPrice(p.oldPrice)}</div><div className="whitespace-nowrap font-semibold text-espresso">→ {formatPrice(p.newPrice)}</div></TableCell>
                      <TableCell className="col-start-2 whitespace-nowrap p-2 sm:p-4">{p.changePct === null ? '—' : `${p.changePct > 0 ? '+' : ''}${p.changePct.toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`}</TableCell>
                      <TableCell className="col-start-2 p-2 sm:p-4"><div className="flex flex-wrap gap-1">{p.flags.map(flag => <FlagBadge key={flag} flag={flag} />)}</div></TableCell>
                    </TableRow>)}
                  </Fragment>)}{visible.length === 0 && <TableRow className="block sm:table-row"><TableCell colSpan={5} className="block py-6 text-center text-muted-foreground sm:table-cell">No hay cambios para esta búsqueda</TableCell></TableRow>}</TableBody>
                </Table>
              </>}
              {preview.derivedBasePrices.length > 0 && <CollapsedSection title="Precio base calculado (informativo)"><ul className="space-y-2 text-sm">{preview.derivedBasePrices.map(p => <li key={p.productId} className="break-words">{p.productName}: {formatPrice(p.oldPrice)} → {formatPrice(p.newPrice)}</li>)}</ul></CollapsedSection>}
            </>}
            <CollapsedSection title={`No se aplican (revisar planilla) · ${preview.rejected.length}`}>
              {preview.rejected.length === 0 ? <p className="text-sm text-muted-foreground">No hay filas rechazadas</p> : <ul className="space-y-3">{preview.rejected.map((r, i) => <li key={`${r.rowNum}:${i}`} className="break-words border-b border-border pb-2 text-sm"><strong>Fila {r.rowNum} · {r.productName || 'Sin nombre'}</strong>{r.variantName && <span> — {r.variantName}</span>}<p className="mt-1 text-warm-gray">{rejectionLabels[r.reason] ?? 'revisá esta fila en la planilla'}</p>{r.reason === 'variant_not_found' && r.availableLabels && <p className="mt-1 text-warm-gray">Variantes actuales: {r.availableLabels.join(', ') || 'ninguna'}</p>}</li>)}</ul>}
            </CollapsedSection>
            <CollapsedSection title={`Variantes que no están en la planilla · ${preview.notInSheet.length}`}>
              {preview.notInSheet.length === 0 ? <p className="text-sm text-muted-foreground">No hay variantes faltantes</p> : <ul className="space-y-2 text-sm">{preview.notInSheet.map(v => <li className="break-words" key={v.variantId}>{v.productName} — {v.label}</li>)}</ul>}
            </CollapsedSection>
          </>}
        </>}
      </div>
      {!loading && preview && !result && <div className="shrink-0 space-y-3 border-t border-border pt-3">
        <label className="block space-y-1 text-sm"><span>Nota (opcional)</span><Input value={note} onChange={e => setNote(e.target.value)} maxLength={200} disabled={applying} /></label>
        <div className="flex flex-wrap items-center justify-end gap-2"><Button variant="outline" disabled={applying} onClick={onClose}>Cancelar</Button><Button disabled={selectionCount === 0 || applying || Boolean(error)} onClick={() => void apply()} className="bg-espresso text-background hover:bg-espresso/90">{applying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{applying ? 'Aplicando cambios…' : `Aplicar ${selectionCount} cambios`}</Button></div>
      </div>}
    </DialogContent>
  </Dialog></TooltipProvider>;
}

// This entry point keeps the host page limited to its button handler.
let activeModal: HTMLElement | null = null;
export function openPriceSyncModal(onApplied: () => void | Promise<unknown>) {
  if (activeModal) return;
  const host = document.createElement('div'); activeModal = host; document.body.appendChild(host);
  const root = createRoot(host);
  const onClose = () => { root.unmount(); host.remove(); activeModal = null; };
  root.render(<PriceSyncModal onClose={onClose} onApplied={onApplied} />);
}
