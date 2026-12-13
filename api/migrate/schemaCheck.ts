import type { Db } from '../src/db';

/**
 * Consulta para pegar en el SQL Editor de Supabase (base ORIGEN, solo lectura). Devuelve un JSON con lo que hay en la base viva.
 * Guardá el resultado en un archivo y pasalo a `npm run migrate -- schema-check --live live.json`.
 */
export const LIVE_SCHEMA_QUERY = `select jsonb_pretty(jsonb_build_object(
 'columns', (select jsonb_agg(table_name||'.'||column_name order by 1) from information_schema.columns where table_schema='public'),
 'functions', (select jsonb_agg(p.proname order by 1) from pg_proc p where p.pronamespace='public'::regnamespace),
 'triggers', (select jsonb_agg(c.relname||'.'||t.tgname order by 1) from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and c.relnamespace='public'::regnamespace),
 'policies', (select jsonb_agg(tablename||'|'||policyname||'|'||cmd order by 1) from pg_policies where schemaname='public'),
 'views', (select jsonb_agg(viewname order by 1) from pg_views where schemaname='public')
));`;

export interface Live { columns: string[]; functions: string[]; triggers: string[]; policies: string[]; views: string[] }

/** Diferencias entre la base viva (JSON) y el esquema que armamos en Neon. */
export async function schemaCheck(db: Db, live: Live) {
  const set = (xs: { v: string }[]) => new Set(xs.map((x) => x.v));
  const mine = {
    columns: set(await db.query(`SELECT table_name||'.'||column_name v FROM information_schema.columns WHERE table_schema='public'`)),
    functions: set(await db.query(`SELECT proname v FROM pg_proc WHERE pronamespace='public'::regnamespace`)),
    triggers: set(await db.query(`SELECT c.relname||'.'||t.tgname v FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace='public'::regnamespace`)),
    policies: set(await db.query(`SELECT tablename||'|'||policyname||'|'||cmd v FROM pg_policies WHERE schemaname='public'`)),
    views: set(await db.query(`SELECT viewname v FROM pg_views WHERE schemaname='public'`)),
  };
  const res: Record<string, { soloEnViva: string[]; soloEnNeon: string[] }> = {};
  for (const k of Object.keys(mine) as (keyof typeof mine)[]) {
    const l = new Set(live[k] ?? []);
    res[k] = { soloEnViva: [...l].filter((x) => !mine[k].has(x)), soloEnNeon: [...mine[k]].filter((x) => !l.has(x)) };
  }
  return res;
}
