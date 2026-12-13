import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { z } from 'npm:zod@3';
import { corsFor } from '../_shared/cors.ts';
import { computeProposals, selectChanges, type ChangeRequest, type Proposal, type SheetRow } from '../_shared/sheetSync.ts';

const revertSchema = z.union([
  z.object({ mode: z.literal('revert'), logIds: z.array(z.string().uuid()).min(1).max(5000) }).strict(),
  z.object({ mode: z.literal('revert'), batchId: z.string().uuid() }).strict(),
]);
type PriceLog = {
  id: string; batch_id: string; kind: string | null; product_id: string | null;
  variant_id: string | null; product_name: string | null; variant_label: string | null;
  old_price: number | null; new_price: number | null; old_label: string | null;
  new_label: string | null; source: string | null; reverted_at: string | null; created_at: string | null;
};
const logColumns = 'id,batch_id,kind,product_id,variant_id,product_name,variant_label,old_price,new_price,old_label,new_label,source,reverted_at,created_at';
export function isDerived(row: PriceLog, batchRows: PriceLog[]) {
  return row.kind === 'product' && batchRows.some(v => v.batch_id === row.batch_id && v.kind === 'variant' && v.product_id === row.product_id);
}
export function canRestore(row: PriceLog, current: { price: number; label?: string }) {
  return row.source === 'sheet' && row.reverted_at === null && row.old_price !== null &&
    row.new_price !== null && Number(current.price) === Number(row.new_price) &&
    !(row.kind === 'variant' && row.old_label !== null && row.new_label !== row.old_label && current.label !== row.new_label);
}

const createServiceClient = (url: string, key: string) => createClient(url, key);
async function revertPrices(admin: ReturnType<typeof createServiceClient>, request: z.infer<typeof revertSchema>, actor: string) {
  // Pagination is important: derived rows must be identified against the WHOLE original batch.
  const loadLogs = async (field: 'id' | 'batch_id', ids: string[]) => {
    const rows: PriceLog[] = [];
    if (!ids.length) return rows;
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await admin.from('price_change_log').select(logColumns).in(field, ids).order('id').range(offset, offset + 999);
      if (error) throw error;
      rows.push(...(data ?? []));
      if (!data || data.length < 1000) return rows;
    }
  };
  const requestedRows = 'batchId' in request ? await loadLogs('batch_id', [request.batchId]) : await loadLogs('id', [...new Set(request.logIds)]);
  const batchRows = 'batchId' in request ? requestedRows : await loadLogs('batch_id', [...new Set(requestedRows.map(r => r.batch_id))]);
  const batchId = crypto.randomUUID();
  const skipped: { id: string; reason: string }[] = [];
  if ('logIds' in request) for (const id of new Set(request.logIds)) {
    if (!requestedRows.some(r => r.id === id)) skipped.push({ id, reason: 'not_found' });
  }
  const restored: PriceLog[] = [];
  const touched = new Map<string, PriceLog>();
  const logs: Record<string, unknown>[] = [];
  const noteFor = (r: PriceLog) => `Reversión de ${r.created_at ? new Date(r.created_at).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }) : r.batch_id}`;
  const newLog = (r: PriceLog, oldPrice: number, newPrice: number, oldLabel: string | null, newLabel: string | null) => ({
    batch_id: batchId, kind: r.kind, product_id: r.product_id, variant_id: r.variant_id,
    product_name: r.product_name, variant_label: newLabel ?? r.variant_label,
    old_price: oldPrice, new_price: newPrice, old_label: oldLabel, new_label: newLabel,
    source: 'revert', actor, note: noteFor(r),
  });
  for (const row of requestedRows) {
    if (isDerived(row, batchRows)) continue;
    if (row.source !== 'sheet' || row.reverted_at !== null || row.old_price === null || row.new_price === null) {
      skipped.push({ id: row.id, reason: 'not_revertible' }); continue;
    }
    const variant = row.kind === 'variant';
    const id = variant ? row.variant_id : row.product_id;
    if (!id || (row.kind !== 'product' && !variant)) { skipped.push({ id: row.id, reason: 'not_found' }); continue; }
    const table = variant ? 'product_variants' : 'products';
    // Select the two shapes separately so label is not read from a product row.
    const { data: current, error: readError } = variant
      ? await admin.from('product_variants').select('price,label').eq('id', id).maybeSingle()
      : await admin.from('products').select('price').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!current) { skipped.push({ id: row.id, reason: 'not_found' }); continue; }
    if (!canRestore(row, current)) { skipped.push({ id: row.id, reason: 'changed_since' }); continue; }
    const patch = variant && row.old_label !== null ? { price: row.old_price, label: row.old_label } : { price: row.old_price };
    // Compare-and-set also protects against changes between the read and write.
    let update = admin.from(table).update(patch).eq('id', id).eq('price', row.new_price);
    if (variant && row.old_label !== null && row.old_label !== row.new_label) {
      if (row.new_label === null) { skipped.push({ id: row.id, reason: 'changed_since' }); continue; }
      update = update.eq('label', row.new_label);
    }
    const { data: changed, error: updateError } = await update.select('id');
    if (updateError) throw updateError;
    if (!changed?.length) { skipped.push({ id: row.id, reason: 'changed_since' }); continue; }
    restored.push(row);
    const currentLabel = 'label' in current && typeof current.label === 'string' ? current.label : null;
    logs.push(newLog(row, Number(current.price), row.old_price, currentLabel, variant ? row.old_label ?? currentLabel : null));
    if (variant && row.product_id) touched.set(row.product_id, row);
  }
  for (const [productId, original] of touched) {
    const variants: { price: number }[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await admin.from('product_variants').select('price').eq('product_id', productId).order('id').range(offset, offset + 999);
      if (error) throw error;
      variants.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    const { data: product, error: pe } = await admin.from('products').select('price').eq('id', productId).maybeSingle();
    if (pe) throw pe;
    if (!variants?.length || !product) continue;
    const minimum = Math.min(...variants.map(v => Number(v.price)));
    if (Number(product.price) === minimum) continue;
    const { data: changed, error } = await admin.from('products').update({ price: minimum }).eq('id', productId).eq('price', product.price).select('id');
    if (error || !changed?.length) throw error ?? new Error('Product changed during recompute');
    logs.push(newLog({ ...original, kind: 'product', variant_id: null, variant_label: null }, Number(product.price), minimum, null, null));
  }
  if (logs.length) {
    const { error } = await admin.from('price_change_log').insert(logs);
    if (error) throw error;
    const { error: stampError } = await admin.from('price_change_log').update({ reverted_at: new Date().toISOString() }).in('id', restored.map(r => r.id)).is('reverted_at', null).eq('source', 'sheet');
    if (stampError) throw stampError;
  }
  return { batchId, reverted: restored.length, skipped };
}

// In-file regression checks preserve the requested four-file scope.
if (!import.meta.main) {
  const fixture: PriceLog = { id: 'a', batch_id: 'batch', kind: 'variant', product_id: 'product', variant_id: 'variant', product_name: 'Torta', variant_label: 'Grande', old_price: 100, new_price: 120, old_label: 'Chica', new_label: 'Grande', source: 'sheet', reverted_at: null, created_at: null };
  const assert = (value: boolean) => { if (!value) throw new Error('Revert rule failed'); };
  Deno.test('restore only when both current price and renamed label still match', () => {
    assert(canRestore(fixture, { price: 120, label: 'Grande' }));
    assert(!canRestore(fixture, { price: 121, label: 'Grande' }));
    assert(!canRestore(fixture, { price: 120, label: 'Otra' }));
  });
  Deno.test('price-only variants do not require a label match', () => assert(canRestore({ ...fixture, old_label: null, new_label: null }, { price: 120, label: 'Otra' })));
  Deno.test('only sheet rows not already reverted can restore', () => {
    assert(!canRestore({ ...fixture, source: 'revert' }, { price: 120, label: 'Grande' }));
    assert(!canRestore({ ...fixture, reverted_at: '2026-12-02' }, { price: 120, label: 'Grande' }));
  });
  Deno.test('derived base prices require a variant from the same batch AND product', () => {
    const product = { ...fixture, kind: 'product', variant_id: null };
    assert(isDerived(product, [fixture]));
    assert(!isDerived(product, [{ ...fixture, batch_id: 'other' }]));
    assert(!isDerived(product, [{ ...fixture, product_id: 'other' }]));
  });
  Deno.test('revert accepts only server-log identifiers and requires explicit mode', () => {
    const id = '550e8400-e29b-41d4-a716-446655440000';
    assert(revertSchema.safeParse({ mode: 'revert', batchId: id }).success);
    assert(!revertSchema.safeParse({ batchId: id }).success);
    assert(!revertSchema.safeParse({ mode: 'revert', logIds: [] }).success);
    assert(!revertSchema.safeParse({ mode: 'revert', logIds: [id], old_price: 1 }).success);
  });
  Deno.test('revert restores selected server values, logs and stamps originals, and recomputes from ALL variants', async () => {
    const variantId = '550e8400-e29b-41d4-a716-446655440000';
    const originalId = '550e8400-e29b-41d4-a716-446655440001';
    const batchId = '550e8400-e29b-41d4-a716-446655440002';
    const data: Record<string, Record<string, unknown>[]> = {
      products: [{ id: 'product', price: 120 }],
      product_variants: [{ id: variantId, product_id: 'product', label: 'Grande', price: 120 }, { id: 'untouched', product_id: 'product', label: 'Otra', price: 90 }],
      price_change_log: [
        { ...fixture, id: originalId, batch_id: batchId, variant_id: variantId, created_at: '2026-12-02T02:00:00Z' },
        { ...fixture, id: 'derived', batch_id: batchId, kind: 'product', variant_id: null, old_price: 100, new_price: 120 },
      ],
    };
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const table = url.pathname.split('/').pop() ?? '';
      const matches = (row: Record<string, unknown>) => [...url.searchParams.entries()].every(([key, value]) => {
        if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
        if (value === 'is.null') return row[key] === null;
        if (value.startsWith('in.')) return value.slice(4, -1).split(',').includes(String(row[key]));
        return true;
      });
      let output = (data[table] ?? []).filter(matches);
      if (init?.method === 'PATCH') {
        const patch = JSON.parse(String(init.body));
        for (const row of output) Object.assign(row, patch);
      } else if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        output = (Array.isArray(body) ? body : [body]).map(r => ({ id: crypto.randomUUID(), ...r }));
        data[table].push(...output);
      }
      const single = new Headers(init?.headers).get('Accept')?.includes('application/vnd.pgrst.object');
      return new Response(JSON.stringify(single ? output[0] ?? null : output), { headers: { 'Content-Type': 'application/json' } });
    };
    const client = createClient('http://localhost:9999', 'test-only', { global: { fetch: fakeFetch } });
    const result = await revertPrices(client, { mode: 'revert', logIds: [originalId] }, 'actor');
    assert(result.reverted === 1 && result.skipped.length === 0);
    assert(data.product_variants[0].price === 100 && data.product_variants[0].label === 'Chica');
    assert(data.product_variants[1].price === 90 && data.products[0].price === 90);
    assert(typeof data.price_change_log[0].reverted_at === 'string');
    assert(data.price_change_log[1].reverted_at === null);
    const added = data.price_change_log.filter(r => r.source === 'revert');
    assert(added.length === 2 && added.every(r => r.batch_id === result.batchId && String(r.note).startsWith('Reversión de ')));
    assert(added.some(r => r.kind === 'variant' && r.old_price === 120 && r.new_price === 100 && r.old_label === 'Grande' && r.new_label === 'Chica'));
    assert(added.some(r => r.kind === 'product' && r.old_price === 120 && r.new_price === 90));
    const again = await revertPrices(client, { mode: 'revert', logIds: [originalId] }, 'actor');
    assert(again.reverted === 0 && again.skipped[0]?.reason === 'not_revertible');
    const absent = await revertPrices(client, { mode: 'revert', logIds: ['550e8400-e29b-41d4-a716-446655440003'] }, 'actor');
    assert(absent.reverted === 0 && absent.skipped[0]?.reason === 'not_found');
    const changedId = '550e8400-e29b-41d4-a716-446655440004';
    data.price_change_log.push({ ...fixture, id: changedId, variant_id: variantId, batch_id: batchId });
    const changed = await revertPrices(client, { mode: 'revert', logIds: [changedId] }, 'actor');
    assert(changed.reverted === 0 && changed.skipped[0]?.reason === 'changed_since');
    assert(data.product_variants[0].price === 100 && data.price_change_log.length === 5);
  });
}

if (import.meta.main) Deno.serve(async (req) => {
  const corsHeaders = corsFor(req);
        if (req.method === 'OPTIONS') {
                  return new Response(null, { headers: corsHeaders });
        }

             try {
                       const authHeader = req.headers.get('Authorization');
                       if (!authHeader?.startsWith('Bearer ')) {
                                   return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                                                 status: 401,
                                                 headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                                   });
                       }

          const supabaseUrl = Deno.env.get('SUPABASE_URL');
                       const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
                       const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
          if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) throw new Error('Missing server configuration');

          const userClient = createClient(supabaseUrl, supabaseAnonKey, {
                      global: { headers: { Authorization: authHeader } },
          });
                       const {
                                   data: { user },
                                   error: userError,
                       } = await userClient.auth.getUser();
                       if (userError || !user) {
                                   return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                                                 status: 401,
                                                 headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                                   });
                       }

                       // Verify the user has admin role before allowing bulk price sync
                       const { data: isAdmin, error: adminError } = await userClient.rpc('is_admin');
                       if (adminError || !isAdmin) {
                                   return new Response(JSON.stringify({ error: 'Forbidden' }), {
                                                 status: 403,
                                                 headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                                   });
                       }

          const json = (body: unknown, status = 200) =>
                      new Response(JSON.stringify(body), {
                                    status,
                                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                      });

          // Require an explicit mode; reversals never depend on the sheet.
          let mode: 'preview' | 'apply' | 'revert';
          let revertRequest: z.infer<typeof revertSchema> | null = null;
          let requested: ChangeRequest[] = [];
          let note: string | null = null;
          try {
                      const raw = await req.text();
                      const body = raw ? JSON.parse(raw) : {};
                      if (body?.mode !== 'preview' && body.mode !== 'apply' && body.mode !== 'revert') {
                                    return json({ error: 'Invalid mode' }, 400);
                      }
                      mode = body.mode;
                      if (mode === 'revert') {
                                    const parsed = revertSchema.safeParse(body);
                                    if (!parsed.success) return json({ error: 'Invalid revert request' }, 400);
                                    revertRequest = parsed.data;
                      }
                      if (body?.note !== undefined) {
                                    if (typeof body.note !== 'string' || body.note.length > 200) return json({ error: 'Invalid note' }, 400);
                                    note = body.note;
                      }
                      if (mode === 'apply') {
                                    if (!Array.isArray(body.changes) || body.changes.length > 5000) return json({ error: 'Invalid changes' }, 400);
                                    for (const c of body.changes) {
                                                    if (!c || (c.kind !== 'product' && c.kind !== 'variant') || typeof c.id !== 'string' || typeof c.newPrice !== 'number' || !Number.isFinite(c.newPrice) || (c.newLabel !== null && typeof c.newLabel !== 'string')) {
                                                                      return json({ error: 'Invalid changes' }, 400);
                                                    }
                                    }
                                    requested = body.changes.map((c: ChangeRequest) => ({ kind: c.kind, id: c.id, newPrice: c.newPrice, newLabel: c.newLabel }));
                      }
          } catch {
                      return json({ error: 'Invalid JSON body' }, 400);
          }

          const admin = createServiceClient(supabaseUrl, supabaseServiceKey);
          if (mode === 'revert' && revertRequest) return json(await revertPrices(admin, revertRequest, user.id));

          const csvUrl = Deno.env.get('GOOGLE_SHEET_CSV_URL');
                       if (!csvUrl) {
                                   return new Response(
                                                 JSON.stringify({ error: 'GOOGLE_SHEET_CSV_URL not configured' }),
                                         {
                                                         status: 500,
                                                         headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                                         }
                                               );
                       }

          const csvResponse = await fetch(csvUrl);
                       if (!csvResponse.ok) {
                                   return new Response(
                                                 JSON.stringify({ error: 'Failed to fetch CSV' }),
                                         {
                                                         status: 500,
                                                         headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                                         }
                                               );
                       }

          const csvText = await csvResponse.text();
                       const lines = csvText
                         .split('\n')
                         .map((l) => l.trim())
                         .filter((l) => l.length > 0);

          if (lines.length < 2) {
                      return new Response(
                                    JSON.stringify({ updated: 0, skipped: 0, errors: ['CSV has no data rows'] }),
                            { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
                                  );
          }

          function parseCsvLine(line: string): string[] {
                      const result: string[] = [];
                      let current = '';
                      let inQuotes = false;
                      for (let i = 0; i < line.length; i++) {
                                    const ch = line[i];
                                    if (ch === '"') {
                                                    if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
                                                                      current += '"';
                                                                      i++;
                                                    } else {
                                                                      inQuotes = !inQuotes;
                                                    }
                                    } else if (ch === ',' && !inQuotes) {
                                                    result.push(current.trim());
                                                    current = '';
                                    } else {
                                                    current += ch;
                                    }
                      }
                      result.push(current.trim());
                      return result;
          }

          // Normalize a string: lowercase, trim, strip accents
          function norm(s: string): string {
                      return (s || '')
                        .normalize('NFD')
                        .replace(/[\u0300-\u036f]/g, '')
                        .toLowerCase()
                        .trim();
          }

          const headers = parseCsvLine(lines[0]).map((h) =>
                      norm(h).replace(/\s+/g, '_')
                                                         );
          const productIdIdx = headers.indexOf('product_id');
          const nameIdx = headers.indexOf('product_name');
          const categoryIdx = headers.indexOf('category');
          const priceIdx = headers.indexOf('price');
          const variantNameIdx = headers.indexOf('variant_name');
          const variantPriceIdx = headers.indexOf('variant_price');
          if (productIdIdx === -1 || priceIdx === -1) {
                      return json({ updated: 0, skipped: 0, errors: ['CSV missing required columns: product_id, price'] });
          }

          const cell = (cols: string[], idx: number) => (idx >= 0 ? cols[idx] ?? '' : '');
          const rows: SheetRow[] = lines.slice(1).map((line, i) => {
                      const cols = parseCsvLine(line);
                      return {
                                    rowNum: i + 2,
                                    productId: cell(cols, productIdIdx),
                                    productName: cell(cols, nameIdx),
                                    category: cell(cols, categoryIdx),
                                    price: cell(cols, priceIdx),
                                    variantName: cell(cols, variantNameIdx),
                                    variantPrice: cell(cols, variantPriceIdx),
                      };
          });

          const loadDb = async () => {
                      const [{ data: products, error: pe }, { data: variants, error: ve }, { data: categories, error: ce }] = await Promise.all([
                                    admin.from('products').select('id, name, price, category'),
                                    admin.from('product_variants').select('id, product_id, label, price, sort_order').order('sort_order'),
                                    admin.from('categories').select('value, label'),
                      ]);
                      if (pe || ve || ce || !products || !variants || !categories) throw new Error('Failed to fetch products');
                      return { products, variants, categories };
          };

          const { products, variants, categories } = await loadDb();
          const result = computeProposals(rows, products, variants, categories);

          if (mode === 'preview') {
                      return json({
                                    proposals: result.proposals,
                                    rejected: result.rejected,
                                    notInSheet: result.notInSheet,
                                    unchanged: result.unchanged,
                                    derivedBasePrices: result.derivedBasePrices,
                      });
          }

          const { selected, skipped } = selectChanges(result.proposals, requested);

          const batchId = crypto.randomUUID();
          const applied: Proposal[] = [];
          const errors: string[] = [];
          const touchedProducts = new Set<string>();
          const productNameById = new Map(products.map((p) => [p.id, p.name]));

          for (const p of selected) {
                      const table = p.kind === 'variant' ? 'product_variants' : 'products';
                      const patch = p.kind === 'variant' && p.newLabel !== null
                                    ? { price: p.newPrice, label: p.newLabel }
                                    : { price: p.newPrice };
                      const logId = crypto.randomUUID();
                      const { error: logError } = await admin.from('price_change_log').insert({
                                    id: logId,
                                    batch_id: batchId, kind: p.kind, product_id: p.productId,
                                    variant_id: p.kind === 'variant' ? p.id : null,
                                    product_name: p.productName, variant_label: p.variantLabel,
                                    old_price: p.oldPrice, new_price: p.newPrice, source: 'sheet', actor: user.id,
                                    old_label: p.variantLabel, new_label: p.newLabel ?? p.variantLabel, note,
                      });
                      if (logError) {
                                    errors.push(`price_change_log: ${logError.message}`);
                                    continue;
                      }
                      const { data: changed, error } = await admin.from(table).update(patch).eq('id', p.id).eq('price', p.oldPrice).select('id');
                      if (error || !changed?.length) {
                                    const { error: deleteError } = await admin.from('price_change_log').delete().eq('id', logId);
                                    if (deleteError) errors.push(`price_change_log: ${deleteError.message}`);
                                    if (error) errors.push(`${p.productName}${p.variantLabel ? ` (${p.variantLabel})` : ''}: ${error.message}`);
                                    skipped.push({ id: p.id, reason: error ? 'update_failed' : 'changed_since' });
                                    continue;
                      }
                      applied.push(p);
                      if (p.kind === 'variant') touchedProducts.add(p.productId);
          }

          // Recompute base price = min of ALL current variant prices
          for (const pid of touchedProducts) {
                      const [{ data: fresh }, { data: prod }] = await Promise.all([
                                    admin.from('product_variants').select('price').eq('product_id', pid),
                                    admin.from('products').select('price').eq('id', pid).single(),
                      ]);
                      if (!fresh || fresh.length === 0 || !prod) continue;
                      const minCents = Math.min(...fresh.map((v) => Math.round(Number(v.price) * 100)));
                      const oldCents = Math.round(Number(prod.price) * 100);
                      if (minCents === oldCents) continue;
                      const oldPrice = Number(prod.price);
                      const logId = crypto.randomUUID();
                      const { error: logError } = await admin.from('price_change_log').insert({
                                    id: logId,
                                    batch_id: batchId, kind: 'product', product_id: pid, variant_id: null,
                                    product_name: productNameById.get(pid) ?? null, variant_label: null,
                                    old_price: oldCents / 100, new_price: minCents / 100, source: 'sheet', actor: user.id,
                                    old_label: null, new_label: null, note,
                      });
                      if (logError) {
                                    errors.push(`price_change_log: ${logError.message}`);
                                    continue;
                      }
                      const { data: changed, error } = await admin.from('products').update({ price: minCents / 100 }).eq('id', pid).eq('price', oldPrice).select('id');
                      if (error || !changed?.length) {
                                    const { error: deleteError } = await admin.from('price_change_log').delete().eq('id', logId);
                                    if (deleteError) errors.push(`price_change_log: ${deleteError.message}`);
                                    if (error) errors.push(`${productNameById.get(pid)}: ${error.message}`);
                                    skipped.push({ id: pid, reason: error ? 'update_failed' : 'changed_since' });
                      }
          }

          if (result.sheetProductIds.length > 0) {
                      await admin.from('products').update({ last_price_sync: new Date().toISOString() }).in('id', result.sheetProductIds);
          }

          const cutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
          await admin.from('price_change_log').delete().lt('created_at', cutoff);

          const response: Record<string, unknown> = { batchId, applied, skipped };
          if (errors.length) response.errors = errors;
          return json(response);
             } catch (error) {
                       console.error('Sync error:', error);
                       return new Response(JSON.stringify({ error: 'Internal error' }), {
                                   status: 500,
                                   headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                       });
             }
});
