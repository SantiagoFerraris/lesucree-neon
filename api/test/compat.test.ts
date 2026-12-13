import { beforeAll, describe, expect, it } from 'vitest';
import { makeEnv } from './helpers';

let t: Awaited<ReturnType<typeof makeEnv>>;
beforeAll(async () => { t = await makeEnv(); }, 60000);

describe('PostgREST con el cliente real de supabase-js (RLS original)', () => {
  it('anon lee catálogo público y solo lo visible', async () => {
    const { data, error } = await t.client().from('products').select('id, name, price').order('name');
    expect(error).toBeNull();
    expect(data!.map((p) => p.name)).toContain('Torta Oreo');
    expect(data!.map((p) => p.name)).not.toContain('Producto inactivo');
    expect(typeof data![0].price).toBe('number');
  });
  it('embeds, in, not, or, ilike, count head, range, single y maybeSingle', async () => {
    const c = t.client();
    const e = await c.from('products').select('id, name, product_variants(label, price)').eq('name', 'Torta Oreo').single();
    expect(e.error).toBeNull(); expect((e.data as any).product_variants).toHaveLength(2);
    const i = await c.from('products').select('name').in('category', ['cookies', 'boxes']).order('name');
    expect(i.data!.map((p) => p.name)).toEqual(['Box x6 cookies', 'Cookie XL']);
    const n = await c.from('products').select('name').not('category', 'in', '(cookies,boxes)');
    expect(n.data!.every((p) => !['Cookie XL'].includes(p.name))).toBe(true);
    const o = await c.from('products').select('name').or('name.ilike.%cookie%,category.eq.boxes').order('name');
    expect(o.data!.map((p) => p.name)).toEqual(['Box x6 cookies', 'Cookie XL']);
    const h = await c.from('products').select('*', { count: 'exact', head: true });
    expect(h.error).toBeNull(); expect(h.count).toBeGreaterThan(2);
    const r = await c.from('products').select('name').order('name').range(0, 0);
    expect(r.data).toHaveLength(1);
    const none = await c.from('products').select('id').eq('name', 'no existe').maybeSingle();
    expect(none.error).toBeNull(); expect(none.data).toBeNull();
    const s = await c.from('products').select('id').eq('name', 'no existe').single();
    expect(s.error?.code).toBe('PGRST116');
  });
  it('anon NO puede leer pedidos, mensajes ni usuarios, ni escribir catálogo', async () => {
    const c = t.client();
    for (const tbl of ['orders', 'contact_messages', 'user_roles', 'customer_profiles', 'rate_limits', 'order_payments', 'admin_audit_log']) {
      const r = await c.from(tbl as any).select('*');
      expect(r.data ?? []).toHaveLength(0);
    }
    const w = await c.from('products').insert({ name: 'hack', price: 1, category: 'tortas' });
    expect(w.error).toBeTruthy();
    const u = await c.from('products').update({ price: 1 }).eq('name', 'Torta Oreo').select();
    expect(u.data ?? []).toHaveLength(0);
    const rpc = await c.rpc('get_admin_users');
    expect(rpc.error).toBeTruthy();
    const orig = await t.db.query<{ price: string }>(`SELECT price FROM products WHERE name='Torta Oreo'`);
    expect(Number(orig[0].price)).toBe(18000);
  });
  it('anon inserta solicitud Zumbita sin leerla (sin RETURNING); con restricciones WITH CHECK', async () => {
    const c = t.client();
    expect((await c.from('zumbita_discount_requests').insert({ customer_name: 'Ana', whatsapp: '341', status: 'pending', verified_alumna: false })).error).toBeNull();
    expect((await c.from('zumbita_discount_requests').insert({ customer_name: 'Ana', whatsapp: '341', status: 'approved' })).error).toBeTruthy();
    expect((await c.from('zumbita_discount_requests').select('*')).data ?? []).toHaveLength(0);
  });
  it('login admin, is_admin, CRUD, upsert y borrado; contraseña mala falla', async () => {
    const bad = await t.client().auth.signInWithPassword({ email: 'nadie@example.com', password: 'x' });
    expect(bad.error).toBeTruthy();
    const { c, a } = await t.adminClient();
    expect((await c.auth.getUser()).data.user?.email).toBe(a.email);
    expect((await c.rpc('is_admin')).data).toBe(true);
    const ins = await c.from('products').insert({ name: 'Brownie', price: 3000, category: 'cookies' }).select('id, slug').single();
    expect(ins.error).toBeNull(); expect(ins.data!.slug).toMatch(/^brownie-/);
    const up = await c.from('products').update({ price: 3500 }).eq('id', ins.data!.id).select('price').single();
    expect(up.data!.price).toBe(3500);
    const ups = await c.from('site_settings').upsert({ key: 'hero_title', value: 'Hola' }, { onConflict: 'key' });
    expect(ups.error).toBeNull();
    const ups2 = await c.from('site_settings').upsert({ key: 'hero_title', value: 'Chau' }, { onConflict: 'key' });
    expect(ups2.error).toBeNull();
    expect((await c.from('site_settings').select('value').eq('key', 'hero_title')).data).toEqual([{ value: 'Chau' }]);
    const dup = await c.from('blocked_dates').insert({ date: '2099-01-01', reason: 'x' });
    expect(dup.error?.code).toBe('23505');
    expect((await c.from('products').delete().eq('id', ins.data!.id)).error).toBeNull();
    const orders = await c.from('orders').select('id').limit(5);
    expect(orders.error).toBeNull();
    expect((await c.rpc('get_admin_users')).data).toHaveLength(1);
    // refresh token
    const { data } = await c.auth.refreshSession();
    expect(data.session?.access_token).toBeTruthy();
  });
  it('is_date_full (rpc anónimo) y bulk insert con return=representation', async () => {
    const c = t.client();
    expect((await c.rpc('is_date_full', { _date: '2099-01-01' })).error).toBeNull();
    const { c: a } = await t.adminClient().catch(async () => ({ c: (await t.adminClient()).c }));
    const r = await a.from('faqs').insert([{ question: 'a?', answer: 'x', sort_order: 1 }, { question: 'b?', answer: 'y', sort_order: 2 }]).select('question').order('sort_order');
    expect(r.data!.map((x: any) => x.question)).toEqual(['a?', 'b?']);
  });
});
