import type { PostgrestClient } from '@supabase/postgrest-js';
import type { Db } from '../db';

export interface Env {
  DATABASE_URL?: string; JWT_SECRET?: string; ALLOWED_ORIGIN?: string;
  RESEND_API_KEY?: string; ORDER_NOTIFICATION_EMAIL?: string; MAIL_FROM?: string;
  GOOGLE_SHEET_CSV_URL?: string; SITE_URL?: string; PUBLIC_API_URL?: string;
  IMAGES?: R2Bucket;
}
export interface Waiter { waitUntil(p: Promise<unknown>): void }
/** Lo que reciben las funciones portadas: cliente de servicio (bypass RLS, como service_role), db cruda, env, IP y waitUntil. */
export interface FnCtx {
  admin: PostgrestClient<any, any, any>;
  db: Db; env: Env; ip: string; waiter: Waiter;
  /** Usuario autenticado por JWT de sesión (null si anónimo). */
  user: { id: string; email?: string } | null;
}
export type FnHandler = (req: Request, c: FnCtx) => Promise<Response>;
