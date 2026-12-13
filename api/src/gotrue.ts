// Subconjunto de GoTrue (Supabase Auth) que usa supabase-js en el front del admin:
// signInWithPassword, refresh, getUser, updateUser(password), signOut, resetPasswordForEmail + enlace de recuperación/invitación.
// Usuarios en auth.users de Neon (misma tabla que Supabase); contraseñas con bcrypt de pgcrypto (crypt/gen_salt),
// que es el mismo formato ($2a$) que usa Supabase: los hashes se pueden importar si se consiguen.
import type { Db } from './db';
import type { Env } from './fns/types';
import { isAllowedOrigin } from './cors';
import { randomToken, sha256Hex, signJwt, verifyJwt, type Claims } from './jwt';
import { esc, sendMail } from './mail';

const ACCESS_TTL = 3600;
const REFRESH_TTL = 60 * 60 * 24 * 30;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const authError = (status: number, msg: string, code: string) => json({ code: status, error_code: code, msg, error: code, error_description: msg }, status);

interface UserRow { id: string; email: string; created_at: string; last_sign_in_at: string | null }
const userObj = (u: UserRow) => ({
  id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: u.created_at,
  phone: '', confirmed_at: u.created_at, last_sign_in_at: u.last_sign_in_at, app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {}, identities: [], created_at: u.created_at, updated_at: u.created_at,
});

async function session(u: UserRow, secret: string) {
  const access = await signJwt({ sub: u.id, email: u.email, role: 'authenticated' }, secret, ACCESS_TTL);
  const refresh = await signJwt({ sub: u.id, typ: 'refresh' }, secret, REFRESH_TTL);
  return { access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL, expires_at: Math.floor(Date.now() / 1000) + ACCESS_TTL, refresh_token: refresh, user: userObj(u) };
}

export async function userFromBearer(req: Request, env: Env): Promise<Claims | null> {
  const h = req.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ') || !env.JWT_SECRET) return null;
  const c = await verifyJwt(h.slice(7), env.JWT_SECRET);
  return c && c.role === 'authenticated' && c.sub ? c : null;
}

const getUser = async (db: Db, id: string) =>
  (await db.query<UserRow>(`SELECT id, email, created_at, last_sign_in_at FROM auth.users WHERE id = $1`, [id]))[0] ?? null;

export async function handleAuth(db: Db, env: Env, req: Request, path: string): Promise<Response> {
  const url = new URL(req.url);
  const secret = env.JWT_SECRET;
  if (!secret) return authError(500, 'JWT_SECRET no configurado', 'server_misconfigured');

  if (path === 'token' && req.method === 'POST') {
    const grant = url.searchParams.get('grant_type');
    const body = (await req.json().catch(() => ({}))) as Record<string, string>;
    if (grant === 'password') {
      const email = String(body.email || '').trim().toLowerCase(); const password = String(body.password || '');
      if (!email || !password || password.length > 200) return authError(400, 'Invalid login credentials', 'invalid_credentials');
      // La verificación bcrypt corre en la base (pgcrypto), no en el CPU del Worker.
      const [u] = await db.query<UserRow>(
        `UPDATE auth.users SET last_sign_in_at = now() WHERE lower(email) = $1 AND encrypted_password IS NOT NULL AND encrypted_password = crypt($2, encrypted_password)
         RETURNING id, email, created_at, last_sign_in_at`, [email, password]);
      if (!u) return authError(400, 'Invalid login credentials', 'invalid_credentials');
      return json(await session(u, secret));
    }
    if (grant === 'refresh_token') {
      const c = await verifyJwt(String(body.refresh_token || ''), secret);
      if (!c || c.typ !== 'refresh' || !c.sub) return authError(400, 'Invalid Refresh Token: Refresh Token Not Found', 'refresh_token_not_found');
      const u = await getUser(db, c.sub);
      if (!u) return authError(400, 'Invalid Refresh Token: Refresh Token Not Found', 'refresh_token_not_found');
      return json(await session(u, secret));
    }
    return authError(400, 'unsupported grant_type', 'validation_failed');
  }

  if (path === 'user') {
    const c = await userFromBearer(req, env);
    if (!c) return authError(401, 'invalid JWT: unable to parse or verify signature, token is malformed or expired', 'bad_jwt');
    const u = await getUser(db, c.sub!);
    if (!u) return authError(401, 'User from sub claim in JWT does not exist', 'user_not_found');
    if (req.method === 'GET') return json(userObj(u));
    if (req.method === 'PUT') {
      const body = (await req.json().catch(() => ({}))) as Record<string, string>;
      if (typeof body.password === 'string') {
        if (body.password.length < 12 || body.password.length > 200) return authError(422, 'Password should be at least 12 characters.', 'weak_password');
        await db.query(`UPDATE auth.users SET encrypted_password = crypt($2, gen_salt('bf', 10)), recovery_token = NULL WHERE id = $1`, [u.id, body.password]);
      }
      return json(userObj(u));
    }
  }

  if (path === 'logout' && req.method === 'POST') return new Response(null, { status: 204 }); // tokens sin estado: expiran solos (acceso 1 h)

  if (path === 'recover' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { email?: string };
    const email = String(body.email || '').trim().toLowerCase();
    const redirect = url.searchParams.get('redirect_to') || '';
    // Siempre 200 (no revela si el email existe).
    if (email && validRedirect(redirect, env)) await issueLink(db, env, req, email, redirect, 'recovery').catch((e) => console.error('recover', e));
    return json({});
  }

  if (path === 'verify' && req.method === 'GET') {
    const token = url.searchParams.get('token') || ''; const redirect = url.searchParams.get('redirect_to') || '';
    const type = url.searchParams.get('type') === 'invite' ? 'invite' : 'recovery';
    if (!token || !validRedirect(redirect, env)) return new Response('Enlace inválido', { status: 400 });
    const hash = await sha256Hex(token);
    const [u] = await db.query<UserRow>(
      `UPDATE auth.users SET recovery_token = NULL, last_sign_in_at = now()
       WHERE recovery_token = $1 AND recovery_sent_at > now() - (coalesce((raw_app_meta_data->>'token_ttl_hours')::int, 1) * interval '1 hour')
       RETURNING id, email, created_at, last_sign_in_at`, [hash]);
    const dest = new URL(redirect);
    if (!u) { dest.hash = 'error=access_denied&error_code=otp_expired&error_description=El+enlace+venci%C3%B3+o+ya+fue+usado'; return new Response(null, { status: 302, headers: { Location: dest.toString(), 'Cache-Control': 'no-store' } }); }
    const s = await session(u, secret);
    dest.hash = `access_token=${s.access_token}&expires_at=${s.expires_at}&expires_in=${ACCESS_TTL}&refresh_token=${s.refresh_token}&token_type=bearer&type=${type}`;
    return new Response(null, { status: 302, headers: { Location: dest.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }

  return authError(404, 'Not found', 'not_found');
}

function validRedirect(redirect: string, env: Env): boolean {
  try { const u = new URL(redirect); return isAllowedOrigin(u.origin, [env.ALLOWED_ORIGIN, env.SITE_URL].filter(Boolean).join(',')); } catch { return false; }
}

/** Crea un enlace de un solo uso (hash en auth.users.recovery_token) y lo envía por mail. */
export async function issueLink(db: Db, env: Env, req: Request, email: string, redirect: string, type: 'recovery' | 'invite'): Promise<boolean> {
  const token = randomToken(32);
  const ttl = type === 'invite' ? 168 : 1;
  const [u] = await db.query<{ id: string }>(
    `UPDATE auth.users SET recovery_token = $2, recovery_sent_at = now(), raw_app_meta_data = coalesce(raw_app_meta_data,'{}'::jsonb) || jsonb_build_object('token_ttl_hours', $3::int)
     WHERE lower(email) = $1 RETURNING id`, [email, await sha256Hex(token), ttl]);
  if (!u) return false;
  const base = (env.PUBLIC_API_URL || new URL(req.url).origin).replace(/\/$/, '');
  const link = `${base}/auth/v1/verify?token=${token}&type=${type}&redirect_to=${encodeURIComponent(redirect)}`;
  const title = type === 'invite' ? 'Te invitaron al panel de Le Sucrée' : 'Restablecer contraseña';
  const lead = type === 'invite' ? 'Te dieron acceso al panel de administración. Elegí tu contraseña con este enlace:' : 'Pediste restablecer tu contraseña. Usá este enlace (vale 1 hora):';
  await sendMail(env, { to: email, subject: `${title} - Le Sucrée`, html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px"><h2 style="color:#3E2723">${esc(title)}</h2><p>${esc(lead)}</p><p><a href="${esc(link)}" style="display:inline-block;background:#3E2723;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">Continuar</a></p><p style="color:#888;font-size:12px">Si no lo pediste, ignorá este correo.</p></div>` });
  return true;
}
