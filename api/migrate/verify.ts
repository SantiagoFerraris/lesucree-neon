import type { Db } from '../src/db';
import type { Source } from './source';
import { TABLES } from './data';

export interface VerifyRow { table: string; source: number; target: number; missingIds: number; extraIds: number; ok: boolean }

/** Compara conteos y conjuntos de claves por tabla, más sumas de importes (pedidos y precios). */
export async function verify(src: Source, db: Db, log: (s: string) => void = () => {}): Promise<{ rows: VerifyRow[]; sums: Record<string, [number, number]>; ok: boolean }> {
  const rows: VerifyRow[] = [];
  const srcData = new Map<string, Record<string, unknown>[]>();
  for (const t of TABLES) {
    const s = await src.fetchTable(t.name, t.pk).catch(() => [] as Record<string, unknown>[]);
    srcData.set(t.name, s);
    const tgt = await db.query<{ k: string }>(`SELECT ${`"${t.pk}"`}::text k FROM public."${t.name}"`);
    const sIds = new Set(s.map((r) => String(r[t.pk]))); const tIds = new Set(tgt.map((r) => r.k));
    const missing = [...sIds].filter((x) => !tIds.has(x)).length; const extra = [...tIds].filter((x) => !sIds.has(x)).length;
    const row = { table: t.name, source: s.length, target: tgt.length, missingIds: missing, extraIds: extra, ok: missing === 0 && extra === 0 };
    rows.push(row); log(`${row.ok ? 'OK ' : 'MAL'} ${t.name}: ${row.source} → ${row.target}${missing ? ` faltan ${missing}` : ''}${extra ? ` sobran ${extra}` : ''}`);
  }
  const sum = (name: string, col: string) => (srcData.get(name) ?? []).reduce((a, r) => a + Number(r[col] ?? 0), 0);
  const [o] = await db.query<{ s: string }>(`SELECT coalesce(sum(total),0)::text s FROM orders`);
  const [p] = await db.query<{ s: string }>(`SELECT coalesce(sum(price),0)::text s FROM products`);
  const [v] = await db.query<{ s: string }>(`SELECT coalesce(sum(price),0)::text s FROM product_variants`);
  const sums: Record<string, [number, number]> = { 'orders.total': [sum('orders', 'total'), Number(o.s)], 'products.price': [sum('products', 'price'), Number(p.s)], 'product_variants.price': [sum('product_variants', 'price'), Number(v.s)] };
  for (const [k, [a, b]] of Object.entries(sums)) log(`${a === b ? 'OK ' : 'MAL'} suma ${k}: ${a} → ${b}`);
  return { rows, sums, ok: rows.every((r) => r.ok) && Object.values(sums).every(([a, b]) => a === b) };
}
