// Pages no interpola variables en _headers: después del build reemplazamos __API_ORIGIN__ (CSP: connect-src / img-src)
// por el origen de VITE_SUPABASE_URL (la URL del Worker). Corre como parte de `npm run build`.
import fs from 'node:fs';
const url = process.env.VITE_SUPABASE_URL || '';
let origin = '';
try { origin = new URL(url).origin; } catch { /* sin URL válida: build local sin API */ }
if (!origin) console.warn('[fill-headers] VITE_SUPABASE_URL vacío o inválido: la CSP quedará sin el origen de la API.');
const f = 'dist/_headers';
if (fs.existsSync(f)) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll('__API_ORIGIN__', origin));
