import { createApp } from './app';
import { neonDb } from './db';

// Un Worker por request: neon() HTTP no mantiene estado, crear el cliente es barato.
export default createApp((env) => {
  if (!env.DATABASE_URL) throw new Error('Falta el secret DATABASE_URL (connection string de Neon)');
  return neonDb(env.DATABASE_URL);
});
