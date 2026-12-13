import { neon } from '@neondatabase/serverless';

/** Única superficie de acceso a datos de la API. Todas las consultas pasan por acá. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/**
 * Neon por HTTP: una consulta = un request HTTPS, sin handshake de conexión ni pool.
 * Es lo más barato para Workers (cada pedido hace 2 consultas). Alternativa: Hyperdrive + `pg`.
 */
export function neonDb(connectionString: string): Db {
  const sql = neon(connectionString);
  return { query: async <T,>(text: string, params: unknown[] = []) => (await sql.query(text, params)) as T[] };
}
