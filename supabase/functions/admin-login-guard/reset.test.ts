const source = await Deno.readTextFile(new URL('./index.ts', import.meta.url));
const start = source.indexOf("    if (action === 'reset') {");
const end = source.indexOf("    if (action === 'fail')", start);
const block = source.slice(start, end);
const execute = new Function('req', 'admin', 'email', 'identifier', 'json', `return (async () => { const action = 'reset'; ${block} })()`);
async function reset(token: string | null, user: { id: string; email: string } | null, isAdmin: boolean, requestedEmail = 'admin@example.com') {
  let deleted = false;
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: isAdmin ? { id: 'role' } : null, error: null }),
    delete: () => { deleted = true; return query; } };
  const admin = { auth: { getUser: async () => ({ data: { user }, error: user ? null : new Error('invalid token') }) }, from: () => query };
  const req = new Request('http://localhost', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const result = await execute(req, admin, requestedEmail, 'ip|email', (body: unknown, status = 200) => ({ body, status }));
  return { deleted, status: result.status };
}
const check = (condition: boolean) => { if (!condition) throw new Error('Reset authorization failed'); };
Deno.test('anonymous callers cannot clear login failures', async () => { const result = await reset(null, null, false); check(result.status === 401 && !result.deleted); });
Deno.test('invalid token cannot clear login failures', async () => { const result = await reset('invalid', null, false); check(result.status === 401 && !result.deleted); });
Deno.test('signed-in non-admin cannot clear login failures', async () => { const result = await reset('valid', { id: 'user', email: 'admin@example.com' }, false); check(result.status === 403 && !result.deleted); });
Deno.test('administrator cannot clear another email failures', async () => { const result = await reset('valid', { id: 'admin', email: 'admin@example.com' }, true, 'other@example.com'); check(result.status === 403 && !result.deleted); });
Deno.test('verified administrator can clear only their own failures', async () => { const result = await reset('valid', { id: 'admin', email: 'Admin@Example.com' }, true); check(result.status === 200 && result.deleted); });