import type { FnCtx } from './types';
import { issueLink } from '../gotrue';

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Port de supabase/functions/invite-admin: solo un admin puede invitar; crea el usuario en auth.users,
// le asigna el rol y le manda por mail un enlace de un solo uso para elegir su contraseña.
export default async function handler(req: Request, c: FnCtx): Promise<Response> {
  try {
    if (!c.user) return jsonRes({ error: 'Unauthorized' }, 401);
    const { data: isAdmin, error: roleErr } = await c.admin.rpc('has_role', { _user_id: c.user.id, _role: 'admin' });
    if (roleErr || !isAdmin) return jsonRes({ error: 'Forbidden' }, 403);

    const body = (await req.json().catch(() => null)) as { email?: unknown } | null;
    const email = (body?.email ?? '').toString().trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonRes({ error: 'Email inválido' }, 400);

    // Crea el usuario si no existe (contraseña aleatoria inutilizable hasta que use el enlace).
    const [created] = await c.db.query<{ id: string }>(
      `INSERT INTO auth.users (email, encrypted_password) VALUES ($1, crypt(gen_random_uuid()::text, gen_salt('bf', 10)))
       ON CONFLICT (email) DO NOTHING RETURNING id`, [email]);
    const userId = created?.id ?? (await c.db.query<{ id: string }>(`SELECT id FROM auth.users WHERE lower(email) = $1`, [email]))[0]?.id;
    if (!userId) return jsonRes({ error: 'No se pudo obtener el usuario' }, 500);

    const { error: insertErr } = await c.admin.from('user_roles').insert({ user_id: userId, role: 'admin' });
    if (insertErr && !insertErr.message.toLowerCase().includes('duplicate')) return jsonRes({ error: insertErr.message }, 500);

    const origin = req.headers.get('Origin') || c.env.SITE_URL || 'https://lesucreepasteleria.com.ar';
    await issueLink(c.db, c.env, req, email, `${origin}/admin/reset-password`, 'invite');
    return jsonRes({ success: true, user_id: userId });
  } catch (e) {
    return jsonRes({ error: (e as Error).message }, 500);
  }
}
