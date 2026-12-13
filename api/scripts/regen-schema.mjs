// Regenera db/neon/01_schema.sql y api/src/meta.generated.ts repitiendo las migraciones de supabase/ y drizzle/
// sobre PGlite (Postgres en WASM) con un stub mínimo de Supabase. Uso: cd api && node scripts/regen-schema.mjs
import { PGlite } from '@electric-sql/pglite';
import { pgDump } from '@electric-sql/pglite-tools/pg_dump';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../db/neon/tools');
const root = path.resolve(here, '../../..');
const read = (f) => fs.readFileSync(f, 'utf8');
const db = new PGlite();

// Stub de Supabase solo para poder repetir las migraciones (storage/realtime no existen en Neon).
await db.exec(read(path.join(root, 'db/neon/00_compat.sql')).replace(/CREATE EXTENSION[^;]*;/g, '').replace(/DO \$\$ BEGIN EXECUTE format\('GRANT anon[^;]*;[^;]*;/, ''));
await db.exec(`create schema storage; create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now(), metadata jsonb);
create schema realtime; create table realtime.messages(id uuid default gen_random_uuid(), topic text, extension text); create publication supabase_realtime;`);

function split(sql) { // separa sentencias respetando $$ y comentarios --
  const out = []; let cur = '', i = 0, dq = null;
  while (i < sql.length) {
    const m = sql.slice(i).match(/^\$[A-Za-z_]*\$/);
    if (!dq && m) { dq = m[0]; cur += m[0]; i += m[0].length; continue; }
    if (dq && sql.startsWith(dq, i)) { cur += dq; i += dq.length; dq = null; continue; }
    if (!dq && sql[i] === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); i = e < 0 ? sql.length : e; continue; }
    if (!dq && sql[i] === ';') { out.push(cur); cur = ''; i++; continue; }
    cur += sql[i]; i++;
  }
  if (cur.trim()) out.push(cur);
  return out.filter((x) => x.trim());
}
let failed = 0;
async function run(f) {
  for (const st of split(read(f))) {
    try { await db.exec(st); } catch (e) { failed++; console.log('  sentencia ignorada', path.basename(f).slice(0, 22), '|', e.message.slice(0, 80)); }
  }
}
const legacy = read(path.join(here, 'legacy_pre.sql'));
const mig = path.join(root, 'supabase/migrations');
for (const f of fs.readdirSync(mig).sort()) {
  if (f.includes('20260525002308')) await db.exec(legacy); // order_payments y vistas: no están en las migraciones del repo
  await run(path.join(mig, f));
}
const dr = path.join(root, 'drizzle/migrations');
for (const f of fs.readdirSync(dr).filter((x) => x.endsWith('.sql')).sort()) await run(path.join(dr, f));
await db.exec(read(path.join(here, 'legacy_post.sql')));
console.log('sentencias ignoradas:', failed);

const dump = await (await pgDump({ pg: db, args: ['--schema-only', '--schema=public', '--no-owner'] })).text();
const clean = dump.split('\n').filter((l) => !(l.startsWith('\\') || l.startsWith('SET ') || l.startsWith('SELECT pg_catalog') || l.startsWith('CREATE SCHEMA public') || l.startsWith('COMMENT ON SCHEMA'))).join('\n').replace(/\n{3,}/g, '\n\n');
const hdr = `SET check_function_bodies = false;
-- Esquema completo de Le Sucrée para Neon. GENERADO por db/neon/tools/regen-schema.mjs (no editar a mano).
-- Sale de repetir supabase/migrations + drizzle/migrations. Incluye RLS, GRANTs, funciones y triggers originales.
-- order_payments, vistas de deuda y obtener_deuda_pedido NO están en las migraciones del repo: se reconstruyeron desde
-- src/integrations/supabase/types.ts (SUPUESTO; verificar contra la base viva con scripts/compare-schema.mjs).
`;
fs.writeFileSync(path.join(root, 'db/neon/01_schema.sql'), hdr + clean);

// Metadatos para la API (tablas, PK, relaciones por FK, funciones RPC).
const q = async (s) => (await db.query(s)).rows;
const tables = (await q(`select c.relname n, c.relkind k from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','v') order by 1`));
const pks = await q(`select c.relname t, array_agg(a.attname order by array_position(i.indkey::int[], a.attnum::int)) cols from pg_index i join pg_class c on c.oid=i.indrelid join pg_attribute a on a.attrelid=c.oid and a.attnum=any(i.indkey) where i.indisprimary and c.relnamespace='public'::regnamespace group by 1`);
const fks = await q(`select c.relname t, a.attname col, rc.relname rt, ra.attname rcol from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_class rc on rc.oid=k.confrelid join pg_attribute a on a.attrelid=c.oid and a.attnum=k.conkey[1] join pg_attribute ra on ra.attrelid=rc.oid and ra.attnum=k.confkey[1] where k.contype='f' and c.relnamespace='public'::regnamespace and array_length(k.conkey,1)=1`);
const fns = await q(`select distinct p.proname n from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and p.prorettype<>'trigger'::regtype order by 1`);
const meta = {
  tables: Object.fromEntries(tables.map((t) => [t.n, t.k])),
  pk: Object.fromEntries(pks.map((p) => [p.t, p.cols])),
  fks: fks.map((f) => ({ table: f.t, col: f.col, refTable: f.rt, refCol: f.rcol })),
  functions: fns.map((f) => f.n),
};
fs.writeFileSync(path.join(root, 'api/src/meta.generated.ts'), `// GENERADO por db/neon/tools/regen-schema.mjs. No editar.\nexport const META = ${JSON.stringify(meta, null, 1)} as const;\n`);
console.log('ok:', tables.length, 'tablas/vistas,', fks.length, 'FKs,', fns.length, 'funciones');
