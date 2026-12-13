import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
const types = fs.readFileSync('/home/user/lesucree-neon/src/integrations/supabase/types.ts','utf8');
const tables = {};
const re = /^      (\w+): \{\n        Row: \{\n([\s\S]*?)\n        \}/gm; let m;
while ((m = re.exec(types))) { tables[m[1]] = Object.fromEntries([...m[2].matchAll(/^          (\w+)(\??): ([^\n]+)$/gm)].map(x=>[x[1], x[3]])); }
const db = new PGlite();
await db.exec('SET check_function_bodies=false;'); 
await db.exec(fs.readFileSync('/home/user/lesucree-neon/db/neon/00_compat.sql','utf8').replace(/CREATE EXTENSION[^;]*;/g,'').replace(/DO \$\$ BEGIN EXECUTE format\('GRANT anon[^;]*;[^;]*;/,''));
await db.exec(fs.readFileSync('/home/user/lesucree-neon/db/neon/01_schema.sql','utf8'));
const cols = (await db.query(`select table_name t, column_name c, data_type d from information_schema.columns where table_schema='public'`)).rows;
const have = {}; for (const r of cols) (have[r.t] ??= {})[r.c] = r.d;
for (const [t, cs] of Object.entries(tables)) {
  if (!have[t]) { console.log('FALTA TABLA', t); continue; }
  for (const [c, ty] of Object.entries(cs)) if (!have[t][c]) console.log('FALTA COL', t, c, ty);
  for (const c of Object.keys(have[t])) if (!(c in cs)) console.log('EXTRA (no en types)', t, c);
}
