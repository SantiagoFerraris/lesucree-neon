import type { Db } from '../src/db';
import type { Source } from './source';

/** Orden que respeta las FKs. rate_limits se omite (efímera). */
export const TABLES: { name: string; pk: string }[] = [
  'categories', 'products', 'product_variants', 'promotions', 'promotion_products', 'coupons', 'zumbita_discount_requests',
  'orders', 'coupon_products', 'coupon_usage', 'order_payments', 'customer_profiles', 'customer_aliases', 'blocked_dates',
  'site_settings', 'faqs', 'legal_pages', 'instagram_posts', 'price_change_log', 'business_insights', 'advisor_run_log',
  'assistant_actions_log', 'contact_messages', 'client_errors', 'admin_audit_log',
].map((name) => ({ name, pk: name === 'site_settings' ? 'key' : name === 'customer_profiles' ? 'canonical_key' : 'id' }));

export interface TableReport { table: string; source: number; targetBefore: number; droppedColumns: string[]; copied: number; note?: string }
export interface MigrateOpts { apply: boolean; truncate?: boolean; /** agrega solo las filas que faltan (ON CONFLICT DO NOTHING); para el barrido final del corte */ merge?: boolean; tables?: string[]; log?: (s: string) => void }

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const CHUNK = 400;

export async function migrateData(src: Source, db: Db, o: MigrateOpts): Promise<TableReport[]> {
  const log = o.log ?? (() => {});
  const cols = await db.query<{ table_name: string; column_name: string }>(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND is_generated = 'NEVER' AND coalesce(identity_generation,'') <> 'ALWAYS'`);
  const known = new Map<string, Set<string>>();
  for (const c of cols) (known.get(c.table_name) ?? known.set(c.table_name, new Set()).get(c.table_name)!).add(c.column_name);
  const reports: TableReport[] = [];

  // 1) usuarios admin (mismos UUID; sin contraseña: la fijan con "¿Olvidaste tu contraseña?" o una invitación)
  const admins = await src.adminUsers().catch((e) => { log(`! no pude leer admins: ${e.message}`); return []; });
  const [{ n: haveUsers }] = await db.query<{ n: number }>(`SELECT count(*)::int n FROM auth.users`);
  log(`admins en origen: ${admins.length}; en destino: ${haveUsers}`);
  if (o.apply) {
    if (o.truncate) await db.query(`TRUNCATE auth.users CASCADE`);
    for (const a of admins) {
      await db.query(`INSERT INTO auth.users (id, email, created_at) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING`, [a.user_id, a.email.toLowerCase(), a.created_at]);
      // get_admin_users devuelve solo admins; user_roles no tiene política SELECT para el cliente, por eso se reconstruye desde acá.
      await db.tx([{ text: `ALTER TABLE public.user_roles DISABLE TRIGGER USER` }, { text: `INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, params: [a.user_id] }, { text: `ALTER TABLE public.user_roles ENABLE TRIGGER USER` }]);
    }
  }

  for (const t of TABLES.filter((t) => !o.tables || o.tables.includes(t.name))) {
    const target = known.get(t.name);
    if (!target) { reports.push({ table: t.name, source: 0, targetBefore: 0, droppedColumns: [], copied: 0, note: 'no existe en destino' }); continue; }
    const rows = await src.fetchTable(t.name, t.pk).catch((e) => { log(`! ${t.name}: ${e.message}`); return null; });
    if (!rows) { reports.push({ table: t.name, source: 0, targetBefore: 0, droppedColumns: [], copied: 0, note: 'ERROR de lectura en origen' }); continue; }
    const dropped = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => !target.has(c));
    const [{ n: before }] = await db.query<{ n: number }>(`SELECT count(*)::int n FROM public.${q(t.name)}`);
    const rep: TableReport = { table: t.name, source: rows.length, targetBefore: before, droppedColumns: dropped, copied: 0 };
    if (before > 0 && !o.truncate && !o.merge) rep.note = 'destino no vacío (usar --truncate para reemplazar)';
    if (o.apply && !(before > 0 && !o.truncate && !o.merge)) {
      if (before > 0 && !o.merge) await db.query(`TRUNCATE public.${q(t.name)} CASCADE`);
      const clean = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => target.has(k))));
      const colList = [...new Set(clean.flatMap((r) => Object.keys(r)))].map(q).join(', ');
      for (let i = 0; i < clean.length; i += CHUNK) {
        // Triggers de usuario apagados durante la carga: no se reescriben updated_at, no se llena admin_audit_log, no se regeneran slugs.
        await db.tx([
          { text: `ALTER TABLE public.${q(t.name)} DISABLE TRIGGER USER` },
          { text: `INSERT INTO public.${q(t.name)} (${colList}) SELECT ${colList} FROM jsonb_populate_recordset(null::public.${q(t.name)}, $1::jsonb)${o.merge ? ' ON CONFLICT DO NOTHING' : ''}`, params: [JSON.stringify(clean.slice(i, i + CHUNK))] },
          { text: `ALTER TABLE public.${q(t.name)} ENABLE TRIGGER USER` },
        ]);
        rep.copied += Math.min(CHUNK, clean.length - i); // con merge es lo enviado, no lo nuevo
      }
    }
    log(`${t.name}: origen ${rep.source}, destino previo ${before}${dropped.length ? `, columnas ignoradas: ${dropped.join(',')}` : ''}${o.apply ? `, copiadas ${rep.copied}` : ''}${rep.note ? ` — ${rep.note}` : ''}`);
    reports.push(rep);
  }

  if (o.apply) { // secuencias (identity/serial) al máximo copiado
    const seqs = await db.query<{ t: string; c: string; s: string }>(`SELECT c.table_name t, c.column_name c, pg_get_serial_sequence('public.'||quote_ident(c.table_name), c.column_name) s FROM information_schema.columns c WHERE c.table_schema='public' AND (c.is_identity='YES' OR c.column_default LIKE 'nextval%')`);
    for (const s of seqs) if (s.s) await db.query(`SELECT setval($1, GREATEST((SELECT coalesce(max(${q(s.c)}),0) FROM public.${q(s.t)}), 1))`, [s.s]);
  }
  return reports;
}
