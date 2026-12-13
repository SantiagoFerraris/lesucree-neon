// Lectura de la base y el storage ORIGEN (Supabase) solo por HTTPS, sin acceso directo a Postgres.
// Credenciales por variables de entorno en TU máquina (nunca en el chat ni en el repo):
//   SUPABASE_URL, SUPABASE_ANON_KEY  +  (SUPABASE_SERVICE_ROLE_KEY  o  SUPABASE_ADMIN_EMAIL + SUPABASE_ADMIN_PASSWORD)
// Con el login de un admin alcanza: las políticas RLS le dan lectura de las tablas. Solo se hacen GET/POST de lectura.
export interface Source {
  url: string;
  fetchTable(table: string, pk?: string): Promise<Record<string, unknown>[]>;
  adminUsers(): Promise<{ user_id: string; email: string; created_at: string }[]>;
  listStorage(bucket: string, prefix?: string): Promise<{ path: string; size: number; mimetype: string | null }[]>;
  download(bucket: string, path: string): Promise<{ data: ArrayBuffer; contentType: string }>;
}

export interface SourceOpts { url: string; anonKey?: string; serviceKey?: string; adminEmail?: string; adminPassword?: string; fetch?: typeof fetch }

export async function makeSource(o: SourceOpts): Promise<Source> {
  const f = o.fetch ?? fetch;
  const base = o.url.replace(/\/$/, '');
  let bearer = o.serviceKey || '';
  const apikey = o.serviceKey || o.anonKey || 'anon';
  if (!bearer) {
    if (!o.adminEmail || !o.adminPassword) throw new Error('Falta SUPABASE_SERVICE_ROLE_KEY o SUPABASE_ADMIN_EMAIL + SUPABASE_ADMIN_PASSWORD');
    const r = await f(`${base}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey, 'content-type': 'application/json' }, body: JSON.stringify({ email: o.adminEmail, password: o.adminPassword }) });
    if (!r.ok) throw new Error(`Login de admin en el origen falló (${r.status})`);
    bearer = ((await r.json()) as { access_token: string }).access_token;
  }
  const headers = { apikey, Authorization: `Bearer ${bearer}` };
  const get = async (path: string, init: RequestInit = {}) => {
    const r = await f(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
    return r;
  };

  return {
    url: base,
    async fetchTable(table, pk = 'id') {
      const out: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += 1000) {
        const r = await get(`/rest/v1/${table}?select=*&order=${pk}.asc&limit=1000&offset=${offset}`);
        if (!r.ok) throw new Error(`Leer ${table}: HTTP ${r.status} ${(await r.text()).slice(0, 120)}`);
        const rows = (await r.json()) as Record<string, unknown>[];
        out.push(...rows);
        if (rows.length < 1000) return out;
      }
    },
    async adminUsers() {
      const r = await get('/rest/v1/rpc/get_admin_users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (!r.ok) throw new Error(`get_admin_users: HTTP ${r.status}`);
      return (await r.json()) as { user_id: string; email: string; created_at: string }[];
    },
    async listStorage(bucket, prefix = '') {
      const out: { path: string; size: number; mimetype: string | null }[] = [];
      const walk = async (p: string) => {
        for (let offset = 0; ; offset += 1000) {
          const r = await get(`/storage/v1/object/list/${bucket}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefix: p, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }) });
          if (!r.ok) throw new Error(`Listar ${bucket}/${p}: HTTP ${r.status}`);
          const items = (await r.json()) as { name: string; id: string | null; metadata: { size?: number; mimetype?: string } | null }[];
          for (const it of items) {
            const full = p ? `${p}/${it.name}` : it.name;
            if (it.id === null) await walk(full); else out.push({ path: full, size: it.metadata?.size ?? 0, mimetype: it.metadata?.mimetype ?? null });
          }
          if (items.length < 1000) return;
        }
      };
      await walk(prefix);
      return out;
    },
    async download(bucket, path) {
      const r = await f(`${base}/storage/v1/object/public/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`);
      if (!r.ok) throw new Error(`Descargar ${bucket}/${path}: HTTP ${r.status}`);
      return { data: await r.arrayBuffer(), contentType: r.headers.get('content-type') || 'application/octet-stream' };
    },
  };
}
