import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../src/db';

const read = (f: string) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../db', f), 'utf8');

/** Postgres real en memoria (WASM) con el mismo schema/RLS/funciones que va a Neon. */
// PGlite serializa los parámetros según el tipo inferido (Neon HTTP los manda como texto): 'true'/'false' → boolean.
const fix = (ps: unknown[] = []) => ps.map((p) => (p === 'true' ? true : p === 'false' ? false : p)) as any[];

export async function makePgliteDb(seed = true): Promise<Db & { raw: PGlite }> {
  const pg = new PGlite({ extensions: { pgcrypto } });
  await pg.exec(read('neon/00_compat.sql'));
  await pg.exec(read('neon/01_schema.sql'));
  await pg.exec(read('neon/02_create_order.sql'));
  await pg.exec(read('neon/04_images.sql'));
  if (seed) await pg.exec(read('seed.sql'));
  const query = async <T,>(sql: string, params: unknown[] = []) => (await pg.query(sql, fix(params))).rows as T[];
  return {
    raw: pg,
    query,
    tx: (qs) => pg.transaction(async (t) => {
      const out: Record<string, unknown>[][] = [];
      for (const x of qs) out.push((await t.query(x.text, fix(x.params))).rows as Record<string, unknown>[]);
      return out;
    }),
  };
}
