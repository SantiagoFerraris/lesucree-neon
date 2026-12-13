// Pure sync rules; no I/O. Run directly with Deno to execute the rule checks below.
export interface SheetRow { rowNum: number; productId: string; productName: string; category?: string; price: string; variantName: string; variantPrice: string }
export interface DbProduct { id: string; name: string; price: number; category?: string }
export interface DbVariant { id: string; product_id: string; label: string; price: number; sort_order?: number | null }
export interface DbCategory { value: string; label: string }
export type Kind = 'product' | 'variant';
export interface Proposal { kind: Kind; id: string; productId: string; productName: string; variantLabel: string | null; newLabel: string | null; oldPrice: number; newPrice: number; changePct: number | null; flags: string[] }
export interface Rejected { rowNum: number; productName: string; variantName: string; reason: string; availableLabels?: string[] }
export interface NotInSheet { productId: string; productName: string; variantId: string; label: string; reason: 'not_in_sheet' }
export interface DerivedBase { productId: string; productName: string; oldPrice: number; newPrice: number }
export interface ProposalResult { proposals: Proposal[]; rejected: Rejected[]; notInSheet: NotInSheet[]; unchanged: number; derivedBasePrices: DerivedBase[]; sheetProductIds: string[] }
export interface ChangeRequest { kind: Kind; id: string; newPrice: number; newLabel: string | null }
export function normLabel(s: string): string {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}
export function parsePriceCents(raw: string): number | null {
  const s = (raw ?? '').trim();
  if (!/^\d+([.,]\d{1,2})?$/.test(s)) return null;
  const [whole, decimal = ''] = s.replace(',', '.').split('.');
  const cents = Number(whole) * 100 + Number((decimal + '00').slice(0, 2));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}
const toCents = (n: number) => Math.round(Number(n) * 100);
interface MatchedRow { row: SheetRow; flags: string[] }
export function computeProposals(rows: SheetRow[], products: DbProduct[], variants: DbVariant[], categories: DbCategory[] = []): ProposalResult {
  const rejected: Rejected[] = [], proposals: Proposal[] = [], notInSheet: NotInSheet[] = [], derivedBasePrices: DerivedBase[] = [];
  let unchanged = 0;
  const reject = (r: SheetRow, reason: string, availableLabels?: string[]) => rejected.push({ rowNum: r.rowNum, productName: r.productName, variantName: r.variantName, reason, ...(availableLabels ? { availableLabels } : {}) });
  const groups = new Map<string, { product: DbProduct; rows: MatchedRow[] }>();
  for (const row of rows) {
    const pid = row.productId.trim().toLowerCase();
    let product: DbProduct | undefined;
    const flags: string[] = [];
    if (pid) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(pid)) { reject(row, 'invalid_product_id'); continue; }
      product = products.find(p => p.id.toLowerCase() === pid);
      if (!product) { reject(row, 'unknown_product_id'); continue; }
      if (row.productName.trim() && normLabel(row.productName) !== normLabel(product.name)) flags.push('name_mismatch');
    } else {
      let matches = products.filter(p => normLabel(p.name) === normLabel(row.productName));
      const category = normLabel(row.category ?? '');
      if (category) {
        const cat = categories.find(c => normLabel(c.value) === category || normLabel(c.label) === category);
        if (!cat) { reject(row, 'unknown_category'); continue; }
        matches = matches.filter(p => p.category === cat.value);
      }
      if (matches.length > 1) { reject(row, 'ambiguous_product'); continue; }
      product = matches[0];
      if (!product) { reject(row, 'product_not_found'); continue; }
      flags.push('matched_by_name');
    }
    const group = groups.get(product.id) ?? { product, rows: [] };
    group.rows.push({ row, flags }); groups.set(product.id, group);
  }
  function propose(product: DbProduct, m: MatchedRow, cents: number, variant?: DbVariant, newLabel: string | null = null, extra: string[] = []) {
    const old = toCents(variant?.price ?? product.price);
    if (old === cents && newLabel === null) { unchanged++; return; }
    const changePct = old > 0 ? ((cents - old) / old) * 100 : null;
    const flags = [...m.flags, ...extra];
    if (changePct !== null && Math.abs(changePct) >= 30) flags.push('big_change');
    proposals.push({ kind: variant ? 'variant' : 'product', id: variant?.id ?? product.id, productId: product.id, productName: product.name, variantLabel: variant?.label ?? null, newLabel, oldPrice: old / 100, newPrice: cents / 100, changePct, flags });
  }
  for (const { product, rows: group } of groups.values()) {
    const dbVars = variants.filter(v => v.product_id.toLowerCase() === product.id.toLowerCase())
      .sort((a, b) => (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity));
    if (!dbVars.length) {
      const empty = group.filter(m => !normLabel(m.row.variantName));
      if (empty.length > 1) empty.forEach(m => reject(m.row, 'duplicate_row'));
      const first = group[0];
      if (!first || (empty.length > 1 && !normLabel(first.row.variantName))) continue;
      const cents = parsePriceCents(first.row.price);
      if (cents === null) { reject(first.row, 'invalid_price'); continue; }
      propose(product, first, cents, undefined, null, group.some(m => normLabel(m.row.variantName)) ? ['no_db_variants'] : []);
      continue;
    }
    const valid: { matched: MatchedRow; cents: number }[] = [];
    for (const m of group) {
      if (!normLabel(m.row.variantName)) { reject(m.row, 'missing_variant_name'); continue; }
      const cents = parsePriceCents(m.row.variantPrice);
      if (cents === null) { reject(m.row, 'invalid_price'); continue; }
      valid.push({ matched: m, cents });
    }
    const used = new Set<string>();
    const leftovers: typeof valid = [];
    for (const item of valid) {
      const key = normLabel(item.matched.row.variantName);
      if (valid.filter(v => normLabel(v.matched.row.variantName) === key).length > 1) { reject(item.matched.row, 'duplicate_row'); continue; }
      const matches = dbVars.filter(v => normLabel(v.label) === key);
      if (matches.length > 1) { reject(item.matched.row, 'ambiguous_variant'); continue; }
      const variant = matches[0];
      if (!variant) { leftovers.push(item); continue; }
      used.add(variant.id); propose(product, item.matched, item.cents, variant);
    }
    const unpaired = dbVars.filter(v => !used.has(v.id));
    if (leftovers.length > 0 && leftovers.length === unpaired.length) {
      leftovers.forEach((item, i) => {
        const variant = unpaired[i];
        if (!variant) return;
        used.add(variant.id);
        propose(product, item.matched, item.cents, variant, item.matched.row.variantName, ['renamed_by_position']);
      });
    } else {
      leftovers.forEach(item => reject(item.matched.row, 'variant_not_found', dbVars.map(v => v.label)));
    }
    for (const v of dbVars) if (!used.has(v.id)) notInSheet.push({ productId: product.id, productName: product.name, variantId: v.id, label: v.label, reason: 'not_in_sheet' });
    const min = Math.min(...dbVars.map(v => proposals.find(p => p.kind === 'variant' && p.id === v.id)?.newPrice ?? Number(v.price)));
    if (min !== Number(product.price)) derivedBasePrices.push({ productId: product.id, productName: product.name, oldPrice: Number(product.price), newPrice: min });
  }
  rejected.sort((a, b) => a.rowNum - b.rowNum);
  return { proposals, rejected, notInSheet, unchanged, derivedBasePrices, sheetProductIds: [...groups.keys()] };
}
export function selectChanges(proposals: Proposal[], requested: ChangeRequest[]) {
  const selected: Proposal[] = [], skipped: { id: string; reason: string }[] = [], seen = new Set<string>();
  for (const c of requested) {
    const key = `${c.kind}:${c.id}`;
    const p = proposals.find(p => p.kind === c.kind && p.id === c.id && p.newPrice === c.newPrice && p.newLabel === c.newLabel);
    if (!p || seen.has(key)) { skipped.push({ id: c.id, reason: 'sheet_changed' }); continue; }
    seen.add(key); selected.push(p);
  }
  return { selected, skipped };
}
export function selectTransitional(proposals: Proposal[]) {
  return { selected: proposals.filter(p => p.flags.every(f => f === 'matched_by_name')), skipped: proposals.filter(p => p.flags.some(f => f !== 'matched_by_name')).map(p => ({ id: p.id, reason: 'flagged', flags: p.flags })) };
}

// Scope-local regression checks, executed only when this helper is run directly.
if (import.meta.main) {
  const assert = (ok: boolean, rule: string) => { if (!ok) throw new Error(rule); };
  const id = '11111111-1111-1111-1111-111111111111';
  const other = '22222222-2222-2222-2222-222222222222';
  const product: DbProduct = { id, name: 'Tórta  Rica', price: 100, category: 'cakes' };
  const vs: DbVariant[] = [{ id: 'a', product_id: id, label: 'Chica', price: 100, sort_order: 1 }, { id: 'b', product_id: id, label: 'Grande', price: 200, sort_order: 2 }];
  const row = (overrides: Partial<SheetRow> = {}): SheetRow => ({ rowNum: 2, productId: id, productName: 'torta rica', category: '', price: '110', variantName: 'CHÍCA', variantPrice: '110', ...overrides });
  const run = (rs: SheetRow[], vars = vs, ps = [product]) => computeProposals(rs, ps, vars, [{ value: 'cakes', label: 'Tortas' }]);
  assert(parsePriceCents(' 12,50 ') === 1250 && parsePriceCents('12.5') === 1250, 'Decimal dot/comma accepted');
  for (const invalid of ['0', '0,00', '', '1.000', '1,000', '$10', '-1', '1e2', 'NaN']) assert(parsePriceCents(invalid) === null, `Invalid price: ${invalid}`);
  assert(run([row({ productId: 'bad' })]).rejected[0]?.reason === 'invalid_product_id', 'Invalid ID never falls back');
  assert(run([row({ productId: other })]).rejected[0]?.reason === 'unknown_product_id', 'Unknown ID never falls back');
  assert(run([row({ productId: '', category: 'TÓRTAS' })]).proposals[0]?.flags.includes('matched_by_name') === true, 'Category label fallback');
  assert(run([row({ productId: '', category: 'bad' })]).rejected[0]?.reason === 'unknown_category', 'Unknown category rejected');
  assert(run([row({ productId: '', productName: 'bad' })]).rejected[0]?.reason === 'product_not_found', 'Missing name match');
  assert(run([row({ productId: '' })], vs, [product, { ...product, id: other }]).rejected[0]?.reason === 'ambiguous_product', 'Ambiguous name rejected');
  assert(!run([row({ productName: '' })]).proposals[0]?.flags.includes('name_mismatch'), 'Empty ID-matched name not mismatch');
  assert(run([row({ productName: 'different' })]).proposals[0]?.flags.includes('name_mismatch') === true, 'ID name mismatch flagged');
  assert(run([row({ variantName: '' })]).rejected[0]?.reason === 'missing_variant_name', 'Variant name required');
  assert(run([row(), row({ rowNum: 3 })]).rejected.filter(r => r.reason === 'duplicate_row').length === 2, 'All duplicate rows rejected');
  assert(run([row()], [...vs, { ...vs[0], id: 'c', label: ' chíca ' }]).rejected[0]?.reason === 'ambiguous_variant', 'Ambiguous DB label rejected');
  const rename = run([row(), row({ rowNum: 3, variantName: 'Familiar', variantPrice: '200' })]);
  assert(rename.proposals.find(p => p.id === 'b')?.newLabel === 'Familiar', 'Leftover paired by sort_order, label-only change included');
  assert(rename.proposals.find(p => p.id === 'b')?.flags.includes('renamed_by_position') === true, 'Rename flagged');
  const unequal = run([row({ variantName: 'New' })]);
  assert(unequal.rejected[0]?.availableLabels?.length === 2 && unequal.notInSheet.length === 2, 'Unequal leftovers rejected and listed');
  const invalidPair = run([row({ variantPrice: 'invalid' }), row({ rowNum: 3, variantName: 'New' })]);
  assert(invalidPair.proposals.length === 0, 'Invalid price row never participates in pairing');
  assert(run([row({ variantName: '', price: '125,50' })], []).proposals[0]?.newPrice === 125.5, 'No-variant base price');
  assert(run([row(), row({ rowNum: 3, price: '500', variantName: 'Grande' })], []).proposals[0]?.newPrice === 110, 'No-variant first row base price');
  assert(run([row()], []).proposals[0]?.flags.includes('no_db_variants') === true, 'No-variant named rows flagged');
  assert(run([row({ variantName: '' }), row({ rowNum: 3, variantName: '' })], []).rejected.length === 2, 'Duplicate empty base rows');
  assert(run([row({ variantPrice: '100' })]).unchanged === 1, 'Unchanged target count');
  assert(run([row({ variantPrice: '70' })]).proposals[0]?.flags.includes('big_change') === true, '30 percent boundary');
  assert(!run([row({ variantPrice: '70.01' })]).proposals[0]?.flags.includes('big_change'), 'Under 30 percent not flagged');
  assert(run([row({ variantPrice: '80' })]).derivedBasePrices[0]?.newPrice === 80, 'Derived minimum considers all variants');
  const p = rename.proposals.find(p => p.id === 'b');
  if (!p) throw new Error('Missing rename proposal');
  assert(selectChanges([p], [{ kind: p.kind, id: p.id, newPrice: p.newPrice, newLabel: 'wrong' }]).selected.length === 0, 'Apply rejects changed label');
  assert(selectChanges([p], [{ kind: p.kind, id: p.id, newPrice: p.newPrice, newLabel: p.newLabel }]).selected.length === 1, 'Apply exact label/price accepted');
  assert(selectTransitional(rename.proposals).selected.length === 1, 'Transitional rename skipped');
  assert(selectTransitional(run([row({ productId: '' })]).proposals).selected.length === 1, 'Transitional matched_by_name allowed');
  console.log('Sheet sync regression checks passed');
}
