// CLI de migración Supabase → Neon/R2. Corre en TU máquina. Por defecto es ENSAYO (no escribe nada); agregá --apply para escribir.
//   npm run migrate -- data [--apply] [--truncate | --merge] [--tables a,b]
//   npm run migrate -- storage [--apply]
//   npm run migrate -- urls --old https://<ref>.supabase.co --new https://<worker>.workers.dev [--apply]
//   npm run migrate -- verify
//   npm run migrate -- schema-check [--live live.json]     (sin --live imprime la consulta para pegar en Supabase)
// Variables: SUPABASE_URL, SUPABASE_ANON_KEY, (SUPABASE_SERVICE_ROLE_KEY | SUPABASE_ADMIN_EMAIL + SUPABASE_ADMIN_PASSWORD),
//            NEON_DATABASE_URL, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
import { readFileSync } from 'node:fs';
import { neonDb } from '../src/db';
import { migrateData } from '../migrate/data';
import { makeSource } from '../migrate/source';
import { migrateStorage, neonSink, r2Sink } from '../migrate/storage';
import { LIVE_SCHEMA_QUERY, schemaCheck } from '../migrate/schemaCheck';
import { rewriteStorageUrls } from '../migrate/urls';
import { verify } from '../migrate/verify';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n: string) => rest.includes(`--${n}`);
const opt = (n: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const need = (n: string) => { const v = process.env[n]; if (!v) { console.error(`Falta la variable ${n}`); process.exit(1); } return v; };
const apply = flag('apply');
console.log(apply ? '== MODO APLICAR (escribe en destino) ==' : '== ENSAYO: no se escribe nada (agregá --apply para aplicar) ==');

const source = () => makeSource({ url: need('SUPABASE_URL'), anonKey: process.env.SUPABASE_ANON_KEY, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY, adminEmail: process.env.SUPABASE_ADMIN_EMAIL, adminPassword: process.env.SUPABASE_ADMIN_PASSWORD });
const target = () => neonDb(need('NEON_DATABASE_URL'));

if (cmd === 'data') {
  const r = await migrateData(await source(), target(), { apply, truncate: flag('truncate'), merge: flag('merge'), tables: opt('tables')?.split(','), log: console.log });
  console.table(r.map((x) => ({ tabla: x.table, origen: x.source, destino_previo: x.targetBefore, copiadas: x.copied, ignoradas: x.droppedColumns.join(','), nota: x.note ?? '' })));
} else if (cmd === 'storage') {
  const sink = !apply ? null : process.env.R2_ACCESS_KEY_ID ? await r2Sink() : neonSink(target());
  const r = await migrateStorage(await source(), sink, console.log);
  console.table(r.map((x) => ({ bucket: x.bucket, objetos: x.objects, MB: +(x.bytes / 1048576).toFixed(1), subidos: x.uploaded, variantes: x.variants, omitidos: x.skipped.length })));
  r.forEach((x) => x.skipped.forEach((s) => console.log(`omitido ${x.bucket}/${s.path}: ${s.reason}`)));
} else if (cmd === 'urls') {
  const n = await rewriteStorageUrls(target(), opt('old') ?? need('SUPABASE_URL'), opt('new') ?? need('NEW_API_URL'), apply, console.log);
  console.log(`${n} filas ${apply ? 'reescritas' : 'a reescribir'}`);
} else if (cmd === 'verify') {
  const r = await verify(await source(), target(), console.log);
  console.log(r.ok ? '\nTODO COINCIDE' : '\nHAY DIFERENCIAS (ver MAL arriba)'); process.exit(r.ok ? 0 : 2);
} else if (cmd === 'schema-check') {
  const f = opt('live');
  if (!f) { console.log('Pegá esta consulta en el SQL Editor de Supabase, copiá el resultado a un archivo live.json y volvé a correr con --live live.json:\n\n' + LIVE_SCHEMA_QUERY); }
  else console.log(JSON.stringify(await schemaCheck(target(), JSON.parse(readFileSync(f, 'utf8'))), null, 1));
} else console.log('Comandos: data | storage | urls | verify | schema-check');
