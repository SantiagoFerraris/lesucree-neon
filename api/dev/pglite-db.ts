import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import type { Db } from '../src/db';

const read = (f: string) => readFileSync(new URL(`../../db/${f}`, import.meta.url), 'utf8');

/** Postgres real en memoria (WASM) con el mismo schema/funciones/seed que va a Neon. */
export async function makePgliteDb(seed = true): Promise<Db & { raw: PGlite }> {
  const pg = new PGlite();
  await pg.exec(read('schema.sql'));
  await pg.exec(read('functions.sql'));
  if (seed) await pg.exec(read('seed.sql'));
  return { raw: pg, query: async <T,>(sql: string, params: unknown[] = []) => (await pg.query(sql, params as any[])).rows as T[] };
}
