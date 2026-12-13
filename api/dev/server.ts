import { serve } from '@hono/node-server';
import { createApp } from '../src/app';
import { makePgliteDb } from './pglite-db';

const db = await makePgliteDb();
const app = createApp(() => db);
const port = Number(process.env.PORT || 8787);
serve({ fetch: (req) => app.fetch(req, { ALLOWED_ORIGIN: process.env.ALLOWED_ORIGIN }), port, hostname: '127.0.0.1' });
console.log(`API local (PGlite en memoria, con seed) en http://localhost:${port}/api/products`);
