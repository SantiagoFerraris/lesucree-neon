// Mide latencia de create-order contra un Worker desplegado.
// Uso: API=https://lesucree-api.<tu-subdominio>.workers.dev N=8 node dev/bench.mjs
// Cada corrida usa un email distinto y una fecha distinta para no chocar con cupo diario ni rate limit.
const API = process.env.API; const N = Number(process.env.N || 8);
if (!API) { console.error('Falta API=https://...'); process.exit(1); }
const t = async (label, fn) => { const s = performance.now(); const r = await fn(); console.log(label.padEnd(28), Math.round(performance.now() - s) + ' ms', r?.status ?? ''); return r; };
const H = { apikey: 'anon', authorization: 'Bearer anon' };
const products = await (await fetch(`${API}/rest/v1/products?select=id&limit=5`, { headers: H })).json();
if (!products.length) { console.error('Sin productos'); process.exit(1); }
for (let i = 0; i < 3; i++) await t('GET catálogo (REST)', () => fetch(`${API}/rest/v1/products?select=*&x=${i}`, { headers: H }));
const times = [];
for (let i = 0; i < N; i++) {
  const d = new Date(Date.now() + (30 + i) * 864e5).toISOString().slice(0, 10);
  const s = performance.now();
  const r = await fetch(`${API}/functions/v1/create-order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    customerName: 'Bench', customerPhone: '3415550000', customerEmail: `bench${Date.now()}${i}@example.com`,
    desiredDate: d, preferredTime: '10:00', items: [{ productId: products[0].id, quantity: 1 }] }) });
  const ms = Math.round(performance.now() - s); times.push(ms);
  console.log(`create-order #${i + 1}`.padEnd(28), ms + ' ms', r.status, i === 0 ? '(1.º puede incluir cold start de Neon/Worker)' : '');
}
times.sort((a, b) => a - b);
console.log(`mediana ${times[Math.floor(times.length / 2)]} ms · mín ${times[0]} ms · máx ${times.at(-1)} ms`);
console.log('ATENCIÓN: crea pedidos reales de prueba en la base de Neon (email bench…@example.com). Borrarlos después.');
