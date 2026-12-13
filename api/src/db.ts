import { neon, Pool } from '@neondatabase/serverless';

export interface Q { text: string; params?: unknown[] }
type Row = Record<string, unknown>;

/** Única superficie de acceso a datos de la API. Todas las consultas pasan por acá. */
export interface Db {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Varias sentencias en UNA transacción y UN viaje a la base. Devuelve las filas de cada una. */
  tx(queries: Q[]): Promise<Row[][]>;
  /** Opcional: ejecuta `fn` con UNA conexión de pool (WebSocket) para operaciones con muchas consultas (evita el límite de subrequests). */
  session?<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

/**
 * Neon por HTTP: una consulta o una transacción = un request HTTPS, sin handshake ni pool.
 * Es lo más barato para Workers (sin sockets TCP ni conexiones que mantener).
 */
export function neonDb(connectionString: string): Db {
  const sql = neon(connectionString);
  return {
    query: async <T,>(text: string, params: unknown[] = []) => (await sql.query(text, params)) as T[],
    tx: async (queries) => (await sql.transaction((t) => queries.map((q) => t.query(q.text, q.params ?? [])))) as Row[][],
    session: async (fn) => {
      const pool = new Pool({ connectionString, max: 1 });
      try { return await fn(poolDb(pool)); } finally { await pool.end(); }
    },
  };
}

function poolDb(pool: Pool): Db {
  return {
    query: async <T,>(text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as T[],
    tx: async (queries) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out: Row[][] = [];
        for (const q of queries) out.push((await c.query(q.text, q.params ?? [])).rows);
        await c.query('COMMIT');
        return out;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
      finally { c.release(); }
    },
  };
}
