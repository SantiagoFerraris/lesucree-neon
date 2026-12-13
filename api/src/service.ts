import { PostgrestClient } from '@supabase/postgrest-js';
import type { Db } from './db';
import { handleRest, SERVICE } from './rest';

/**
 * Cliente de servicio en proceso: el mismo `postgrest-js` que usaba supabase-js dentro de las edge functions,
 * pero su fetch llama directo a handleRest (sin red). Corre como service_role (BYPASSRLS), igual que la service key de Supabase.
 * Así el código de las 11 funciones se porta casi sin cambios.
 */
export function serviceClient(db: Db) {
  return new PostgrestClient<any, any, any>('http://internal/rest/v1', {
    fetch: (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      return handleRest(db, req, new URL(req.url).pathname.replace(/^\/rest\/v1\//, ''), SERVICE);
    },
  });
}
