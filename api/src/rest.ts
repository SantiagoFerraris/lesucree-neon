// Subconjunto de PostgREST que usa @supabase/postgrest-js (el cliente que ya usa el front).
// Cada request corre en UNA transacción: set_config('role', ...) + claims JWT + la consulta, así que las
// políticas RLS, GRANTs y funciones SECURITY DEFINER de las migraciones originales se aplican sin reescribirlas.
import type { Db, Q } from './db';
import { META } from './meta.generated';

export type DbRole = 'anon' | 'authenticated' | 'service_role';
export interface Principal { role: DbRole; claims: Record<string, unknown> }
export const ANON: Principal = { role: 'anon', claims: { role: 'anon' } };
export const SERVICE: Principal = { role: 'service_role', claims: { role: 'service_role' } };

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const q = (id: string) => { if (!IDENT.test(id)) throw new RestError(400, 'PGRST100', `identificador inválido: ${id}`); return `"${id}"`; };
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

export class RestError extends Error {
  constructor(public status: number, public code: string, message: string, public details: string | null = null, public hint: string | null = null) { super(message); }
}

// ---------- relaciones (embeds) a partir de las FKs ----------
interface Rel { kind: 'one' | 'many'; table: string; col: string; refCol: string }
const RELS: Record<string, Record<string, Rel>> = {};
for (const f of META.fks) {
  // tabla con la FK -> "one" hacia la referenciada; la referenciada -> "many" hacia esta
  (RELS[f.table] ??= {})[f.refTable] = { kind: 'one', table: f.refTable, col: f.col, refCol: f.refCol };
  (RELS[f.refTable] ??= {})[f.table] = { kind: 'many', table: f.table, col: f.col, refCol: f.refCol };
}

// ---------- select ----------
interface SelNode { alias?: string; name: string; inner: boolean; children?: SelNode[] }
function parseSelect(s: string): SelNode[] {
  let i = 0;
  const parseList = (): SelNode[] => {
    const out: SelNode[] = [];
    while (i < s.length) {
      while (s[i] === ' ' || s[i] === ',') i++;
      if (i >= s.length || s[i] === ')') break;
      let tok = '';
      while (i < s.length && !',()'.includes(s[i])) tok += s[i++];
      tok = tok.trim();
      let alias: string | undefined; let inner = false;
      const ci = tok.indexOf(':');
      if (ci > 0 && tok[ci + 1] !== ':') { alias = tok.slice(0, ci); tok = tok.slice(ci + 1); }
      if (tok.includes('::')) tok = tok.split('::')[0]; // casts: se ignoran
      if (tok.includes('!')) { const [n, hint] = tok.split('!'); tok = n; inner = hint === 'inner'; }
      const node: SelNode = { alias, name: tok, inner };
      if (s[i] === '(') { i++; node.children = parseList(); if (s[i] === ')') i++; }
      if (tok) out.push(node);
    }
    return out;
  };
  return parseList();
}

function selectList(table: string, nodes: SelNode[], alias: string, depth = 0): string {
  if (depth > 3) throw new RestError(400, 'PGRST100', 'embeds demasiado profundos');
  if (!nodes.length) nodes = [{ name: '*', inner: false }];
  return nodes.map((n, idx) => {
    if (n.children) {
      const rel = RELS[table]?.[n.name];
      if (!rel) throw new RestError(400, 'PGRST200', `No hay relación entre ${table} y ${n.name}`);
      const a = `${alias}_e${depth}${idx}`;
      const inner = selectList(rel.table, n.children, a, depth + 1);
      const cond = rel.kind === 'one' ? `${q(a)}.${q(rel.refCol)} = ${q(alias)}.${q(rel.col)}` : `${q(a)}.${q(rel.col)} = ${q(alias)}.${q(rel.refCol)}`;
      const sub = `SELECT ${inner} FROM public.${q(rel.table)} ${q(a)} WHERE ${cond}`;
      const out = n.alias || n.name;
      return rel.kind === 'one'
        ? `(SELECT to_jsonb(x) FROM (${sub} LIMIT 1) x) AS ${q(out)}`
        : `COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (${sub}) x), '[]'::jsonb) AS ${q(out)}`;
    }
    if (n.name === '*') return `${q(alias)}.*`;
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n.name)) return n.alias ? `${q(alias)}.${q(n.name)} AS ${q(n.alias)}` : `${q(alias)}.${q(n.name)}`;
    throw new RestError(400, 'PGRST100', `columna inválida: ${n.name}`);
  }).join(', ');
}

// ---------- filtros ----------
class Params {
  values: unknown[] = [];
  add(v: unknown) { this.values.push(v); return `$${this.values.length}`; }
}
const pgArray = (xs: string[]) => '{' + xs.map((x) => '"' + x.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + '}';

function splitTop(s: string): string[] { // separa por comas fuera de paréntesis y comillas
  const out: string[] = []; let cur = '', depth = 0, inq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && s[i - 1] !== '\\') inq = !inq;
    if (!inq) { if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; } }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}
const unq = (v: string) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v);
function colRef(col: string, alias: string): string {
  if (col.includes('->')) { // col->>key (jsonb)
    const m = col.match(/^([A-Za-z_][A-Za-z0-9_]*)(->>?)([A-Za-z0-9_]+)$/);
    if (!m) throw new RestError(400, 'PGRST100', `columna inválida: ${col}`);
    return `${q(alias)}.${q(m[1])}${m[2]}'${m[3]}'`;
  }
  return `${q(alias)}.${q(col)}`;
}

function leaf(col: string, rest: string, alias: string, p: Params): string {
  let negate = false; let r = rest;
  while (r.startsWith('not.')) { negate = !negate; r = r.slice(4); }
  const dot = r.indexOf('.');
  const op = dot < 0 ? r : r.slice(0, dot); const val = dot < 0 ? '' : r.slice(dot + 1);
  const c = colRef(col, alias);
  let sql: string;
  switch (op) {
    case 'eq': sql = `${c} = ${p.add(unq(val))}`; break;
    case 'neq': sql = `${c} <> ${p.add(unq(val))}`; break;
    case 'gt': sql = `${c} > ${p.add(unq(val))}`; break;
    case 'gte': sql = `${c} >= ${p.add(unq(val))}`; break;
    case 'lt': sql = `${c} < ${p.add(unq(val))}`; break;
    case 'lte': sql = `${c} <= ${p.add(unq(val))}`; break;
    case 'like': sql = `${c} LIKE ${p.add(unq(val).replace(/\*/g, '%'))}`; break;
    case 'ilike': sql = `${c} ILIKE ${p.add(unq(val).replace(/\*/g, '%'))}`; break;
    case 'is': {
      const v = val.toLowerCase();
      if (!['null', 'true', 'false', 'unknown'].includes(v)) throw new RestError(400, 'PGRST100', 'is: valor inválido');
      sql = `${c} IS ${v === 'null' ? 'NULL' : v === 'unknown' ? 'UNKNOWN' : v.toUpperCase()}`; break;
    }
    case 'in': {
      const inner = val.replace(/^\(/, '').replace(/\)$/, '');
      sql = `${c} = ANY(${p.add(pgArray(splitTop(inner).map((x) => unq(x.trim()))))})`; break;
    }
    case 'cs': sql = `${c} @> ${p.add(unq(val))}`; break;
    case 'cd': sql = `${c} <@ ${p.add(unq(val))}`; break;
    case 'ov': sql = `${c} && ${p.add(unq(val))}`; break;
    default: throw new RestError(400, 'PGRST100', `operador no soportado: ${op}`);
  }
  return negate ? `NOT (${sql})` : sql;
}

function logicTree(expr: string, op: 'and' | 'or', alias: string, p: Params): string {
  const inner = expr.replace(/^\(/, '').replace(/\)$/, '');
  const parts = splitTop(inner).map((t) => {
    t = t.trim();
    let neg = false; let m = t;
    if (m.startsWith('not.')) { neg = true; m = m.slice(4); }
    const lg = m.match(/^(and|or)(\(.*\))$/s);
    if (lg) { const s = `(${logicTree(lg[2], lg[1] as 'and' | 'or', alias, p)})`; return neg ? `NOT ${s}` : s; }
    const d = m.indexOf('.');
    if (d < 0) throw new RestError(400, 'PGRST100', `filtro inválido: ${t}`);
    return (neg ? 'NOT ' : '') + `(${leaf(m.slice(0, d), m.slice(d + 1), alias, p)})`;
  });
  return parts.join(op === 'and' ? ' AND ' : ' OR ');
}

function whereClause(sp: URLSearchParams, alias: string, p: Params): string {
  const conds: string[] = [];
  for (const [k, v] of sp.entries()) {
    if (RESERVED.has(k)) continue;
    if (k === 'or' || k === 'and') { conds.push(`(${logicTree(v, k, alias, p)})`); continue; }
    if (k === 'not.or' || k === 'not.and') { conds.push(`NOT (${logicTree(v, k.slice(4) as 'and' | 'or', alias, p)})`); continue; }
    if (k.includes('.')) throw new RestError(400, 'PGRST100', `filtro sobre embed no soportado: ${k}`);
    conds.push(leaf(k, v, alias, p));
  }
  return conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
}

function orderClause(sp: URLSearchParams, alias: string): string {
  const o = sp.get('order'); if (!o) return '';
  return ' ORDER BY ' + o.split(',').map((t) => {
    const [col, ...mods] = t.trim().split('.');
    let s = colRef(col, alias);
    for (const m of mods) { if (m === 'asc') s += ' ASC'; else if (m === 'desc') s += ' DESC'; else if (m === 'nullsfirst') s += ' NULLS FIRST'; else if (m === 'nullslast') s += ' NULLS LAST'; else throw new RestError(400, 'PGRST100', `order inválido: ${t}`); }
    return s;
  }).join(', ');
}

// ---------- ejecución ----------
function claimQueries(pr: Principal): Q {
  const sub = typeof pr.claims.sub === 'string' ? pr.claims.sub : '';
  return {
    text: `SELECT set_config('role', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.jwt.claim.sub', $3, true), set_config('request.jwt.claim.role', $1, true)`,
    params: [pr.role, JSON.stringify(pr.claims), sub],
  };
}

const JSON_H = { 'Content-Type': 'application/json; charset=utf-8' };
export function errorResponse(e: unknown, pr: Principal): Response {
  let status = 500; let body: Record<string, unknown>;
  if (e instanceof RestError) { status = e.status; body = { code: e.code, message: e.message, details: e.details, hint: e.hint }; }
  else {
    const err = e as { code?: string; message?: string; detail?: string; hint?: string };
    const code = err.code || 'PGRST000';
    if (code === '42501') status = pr.role === 'anon' ? 401 : 403;
    else if (code === '23505' || code === '23503' || code === '40001') status = 409;
    else if (/^(22|23|42|P0|2B|0A)/.test(code)) status = code === '42P01' ? 404 : 400;
    else status = 500;
    if (status === 500) console.error('rest error', code, err.message);
    body = { code, message: status === 500 ? 'Internal error' : (err.message ?? 'error'), details: status === 500 ? null : (err.detail ?? null), hint: err.hint ?? null };
  }
  return new Response(JSON.stringify(body), { status, headers: JSON_H });
}

function preferOf(req: Request) {
  const raw = (req.headers.get('Prefer') || '').split(',').map((s) => s.trim());
  const get = (k: string) => raw.find((x) => x.startsWith(k + '='))?.slice(k.length + 1);
  return { ret: get('return') ?? 'minimal', count: get('count'), resolution: get('resolution'), missing: get('missing') };
}

function checkTable(t: string) { if (!IDENT.test(t) || !(t in META.tables)) throw new RestError(404, '42P01', `relation "public.${t}" does not exist`); }

/** Maneja /rest/v1/<tabla> y /rest/v1/rpc/<fn>. `path` es lo que sigue a /rest/v1/. */
export async function handleRest(db: Db, req: Request, path: string, pr: Principal): Promise<Response> {
  try {
    const url = new URL(req.url);
    if (path.startsWith('rpc/')) return await rpc(db, req, path.slice(4), url, pr);
    const table = path.split('/')[0];
    checkTable(table);
    const sp = url.searchParams;
    const pref = preferOf(req);
    const wantObject = (req.headers.get('Accept') || '').includes('application/vnd.pgrst.object+json');
    const p = new Params();
    const sel = parseSelect(sp.get('select') || '*');
    const method = req.method;

    if (method === 'GET' || method === 'HEAD') {
      const where = whereClause(sp, 't', p);
      const list = selectList(table, sel, 't');
      const lim = sp.get('limit'), off = sp.get('offset');
      const paging = (lim && /^\d+$/.test(lim) ? ` LIMIT ${lim}` : '') + (off && /^\d+$/.test(off) ? ` OFFSET ${off}` : '');
      const inner = `SELECT ${list} FROM public.${q(table)} t${where}${orderClause(sp, 't')}${paging}`;
      const needCount = !!pref.count;
      const text = method === 'HEAD'
        ? `SELECT (SELECT count(*) FROM public.${q(table)} t${where})::int AS total`
        : `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text AS body, count(*)::int AS n, (jsonb_agg(to_jsonb(r)) -> 0)::text AS first${needCount ? `, (SELECT count(*) FROM public.${q(table)} t${where})::int AS total` : ''} FROM (${inner}) r`;
      const [, rows] = await db.tx([claimQueries(pr), { text, params: p.values }]);
      return shape(rows[0] as Row1, { method, wantObject, count: needCount || method === 'HEAD', offset: Number(off) || 0, status: 200 });
    }

    if (method === 'POST') {
      const raw = await req.json().catch(() => null);
      if (raw === null || typeof raw !== 'object') throw new RestError(400, 'PGRST102', 'Cuerpo inválido');
      const rows = Array.isArray(raw) ? raw : [raw];
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r as object)))];
      cols.forEach((c) => q(c));
      const pk = (META.pk as Record<string, readonly string[]>)[table] ?? [];
      const onConflict = (sp.get('on_conflict')?.split(',') ?? (pref.resolution ? [...pk] : [])).filter(Boolean);
      let conflict = '';
      if (pref.resolution === 'merge-duplicates') {
        const sets = cols.filter((c) => !onConflict.includes(c)).map((c) => `${q(c)} = EXCLUDED.${q(c)}`);
        conflict = ` ON CONFLICT (${onConflict.map(q).join(', ')}) ${sets.length ? `DO UPDATE SET ${sets.join(', ')}` : 'DO NOTHING'}`;
      } else if (pref.resolution === 'ignore-duplicates') {
        conflict = ` ON CONFLICT ${onConflict.length ? `(${onConflict.map(q).join(', ')})` : ''} DO NOTHING`;
      }
      if (!cols.length) throw new RestError(400, 'PGRST102', 'Cuerpo vacío');
      const colList = cols.map(q).join(', ');
      const ins = `INSERT INTO public.${q(table)} (${colList}) SELECT ${colList} FROM jsonb_populate_recordset(null::public.${q(table)}, $1::jsonb)${conflict}`;
      return await mutate(db, pr, ins, [JSON.stringify(rows)], table, sel, pref.ret, wantObject, 201, Array.isArray(raw));
    }

    if (method === 'PATCH') {
      const raw = await req.json().catch(() => null) as Record<string, unknown> | null;
      if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw new RestError(400, 'PGRST102', 'Cuerpo inválido');
      const cols = Object.keys(raw); cols.forEach((c) => q(c));
      if (!cols.length) throw new RestError(400, 'PGRST102', 'Cuerpo vacío');
      p.add(JSON.stringify(raw));
      const where = whereClause(sp, 't', p);
      const upd = `UPDATE public.${q(table)} AS t SET ${cols.map((c) => `${q(c)} = v.${q(c)}`).join(', ')} FROM jsonb_populate_record(null::public.${q(table)}, $1::jsonb) v${where}`;
      return await mutate(db, pr, upd, p.values, table, sel, pref.ret, wantObject, 200, true);
    }

    if (method === 'DELETE') {
      const where = whereClause(sp, 't', p);
      return await mutate(db, pr, `DELETE FROM public.${q(table)} AS t${where}`, p.values, table, sel, pref.ret, wantObject, 200, true);
    }
    throw new RestError(405, 'PGRST117', 'Método no soportado');
  } catch (e) { return errorResponse(e, pr); }
}

interface Row1 { body?: string; n?: number; first?: string; total?: number }
function shape(r: Row1, o: { method: string; wantObject: boolean; count: boolean; offset: number; status: number }): Response {
  const headers: Record<string, string> = { ...JSON_H };
  const n = r.n ?? 0;
  if (o.count) headers['Content-Range'] = `${n ? `${o.offset}-${o.offset + n - 1}` : '*'}/${r.total ?? n}`;
  if (o.method === 'HEAD') return new Response(null, { status: 200, headers });
  if (o.wantObject) {
    if (n !== 1) return new Response(JSON.stringify({ code: 'PGRST116', details: `The result contains ${n} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned' }), { status: 406, headers: JSON_H });
    return new Response(r.first!, { status: o.status, headers });
  }
  return new Response(r.body!, { status: o.status, headers });
}

async function mutate(db: Db, pr: Principal, core: string, params: unknown[], table: string, sel: SelNode[], ret: string, wantObject: boolean, status: number, _arr: boolean): Promise<Response> {
  // Sin return=representation no se pide RETURNING: así no se exige una política SELECT para insertar (igual que PostgREST).
  if (ret !== 'representation') {
    await db.tx([claimQueries(pr), { text: core, params }]);
    return new Response(null, { status: status === 201 ? 201 : 204, headers: {} });
  }
  const list = selectList(table, sel, 't');
  const text = `WITH m AS (${core} RETURNING ${core.startsWith('INSERT') ? '*' : 't.*'}) SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text AS body, count(*)::int AS n, (jsonb_agg(to_jsonb(r)) -> 0)::text AS first FROM (SELECT ${list} FROM m t) r`;
  const [, rows] = await db.tx([claimQueries(pr), { text, params }]);
  return shape(rows[0] as Row1, { method: 'POST', wantObject, count: false, offset: 0, status });
}

async function rpc(db: Db, req: Request, fn: string, url: URL, pr: Principal): Promise<Response> {
  if (!IDENT.test(fn) || !(META.functions as readonly string[]).includes(fn)) throw new RestError(404, 'PGRST202', `Could not find the function public.${fn}`);
  const args: Record<string, unknown> = {};
  if (req.method === 'POST') Object.assign(args, (await req.json().catch(() => ({}))) ?? {});
  else for (const [k, v] of url.searchParams.entries()) args[k] = v;
  const keys = Object.keys(args);
  const p = new Params();
  const call = keys.map((k) => {
    const v = args[k];
    const val = Array.isArray(v) ? (v.every((x) => x === null || typeof x !== 'object') ? pgArray(v.map(String)) : JSON.stringify(v)) : v !== null && typeof v === 'object' ? JSON.stringify(v) : v === null ? null : String(v);
    return `${q(k)} := ${p.add(val)}`;
  }).join(', ');
  const text = `SELECT * FROM public.${q(fn)}(${call})`;
  const [, rows] = await db.tx([claimQueries(pr), { text, params: p.values }]);
  const first = rows[0] as Record<string, unknown> | undefined;
  // función escalar: una sola columna con el nombre de la función; void: valor vacío
  if (rows.length <= 1 && first && Object.keys(first).length === 1 && fn in first) {
    const v = first[fn];
    return new Response(v === '' || v === undefined ? 'null' : JSON.stringify(v), { status: 200, headers: JSON_H });
  }
  if (!first && rows.length === 0 && false) return new Response('null', { headers: JSON_H });
  return new Response(JSON.stringify(rows), { status: 200, headers: JSON_H });
}
