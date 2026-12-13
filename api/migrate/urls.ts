import type { Db } from '../src/db';

/** Reemplaza el prefijo de storage viejo por el nuevo en toda columna de texto/json de `public` (productos, Instagram, hero_slides, etc.). */
export async function rewriteStorageUrls(db: Db, oldBase: string, newBase: string, apply: boolean, log: (s: string) => void = () => {}) {
  const from = `${oldBase.replace(/\/$/, '')}/storage/v1/`; const to = `${newBase.replace(/\/$/, '')}/storage/v1/`;
  const cols = await db.query<{ t: string; c: string; dt: string }>(`SELECT table_name t, column_name c, data_type dt FROM information_schema.columns WHERE table_schema='public' AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname='public') AND data_type IN ('text','character varying','jsonb','json')`);
  let total = 0;
  for (const { t, c, dt } of cols) {
    const expr = dt === 'jsonb' || dt === 'json' ? `"${c}"::text` : `"${c}"`;
    const [{ n }] = await db.query<{ n: number }>(`SELECT count(*)::int n FROM public."${t}" WHERE ${expr} LIKE $1`, [`%${from.replace(/[\\%_]/g, '\\$&')}%`]);
    if (!n) continue;
    total += n; log(`${t}.${c}: ${n} filas`);
    if (apply) await db.tx([
      { text: `ALTER TABLE public."${t}" DISABLE TRIGGER USER` },
      { text: `UPDATE public."${t}" SET "${c}" = ${dt === 'jsonb' ? `replace("${c}"::text, $1, $2)::jsonb` : dt === 'json' ? `replace("${c}"::text, $1, $2)::json` : `replace("${c}", $1, $2)`} WHERE ${expr} LIKE $3`, params: [from, to, `%${from.replace(/[\\%_]/g, '\\$&')}%`] },
      { text: `ALTER TABLE public."${t}" ENABLE TRIGGER USER` },
    ]);
  }
  return total;
}
