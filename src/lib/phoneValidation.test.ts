import { describe, expect, it } from 'vitest';
import { validateArgentineMobile } from './phoneValidation';
import { findSimilarOrder, groupCustomerHistory, repeatHistoryItems, type HistoryOrder } from '@/hooks/useCustomerHistory';

describe('Argentine mobile hints', () => {
  it.each([['5493454093785', '5493454093785'], ['3416589840', '5493416589840']])('accepts %s with thirteen normalized digits', (input, normalized) => {
    expect(validateArgentineMobile(input)).toEqual({ valid: true, normalized });
  });
  it.each(['341 3598778', '+549 341 3598778', "'+5493413598778", '(341) 359-8778'])('accepts %s', input => {
    expect(validateArgentineMobile(input)).toEqual({ valid: true, normalized: '5493413598778' });
  });
  it.each(['', '3598778', '0341 15 3598778', '123', "'+549341628038", 'abc3413598778'])('rejects %s without normalizing it for saving', input => {
    expect(validateArgentineMobile(input).valid).toBe(false);
    expect(validateArgentineMobile(input).normalized).toBeNull();
  });
});

const order = (patch: Partial<HistoryOrder> = {}): HistoryOrder => ({ id: 'one', customer_name: 'Ana', customer_phone: '3413598778', customer_email: 'manual@lesucree.com', items: [], desired_date: '2026-12-10', total: 1200, created_at: '2026-12-02T12:00:00Z', status: 'confirmed', ...patch });
const products = [{ id: 'cake', name: 'Torta Limón', category: 'tortas', price: 2000, variants: [{ label: 'Grande', price: 3000 }] }];

describe('Manual customer history', () => {
  it('groups with the existing key, keeps newest name and skips generic email', () => {
    const customers = groupCustomerHistory([order({ created_at: '2026-11-01', customer_email: 'real@example.com' }), order({ id: 'two', customer_phone: '(341) 359-8778', customer_name: 'Ana Pérez' })]);
    expect(customers).toHaveLength(1);
    expect(customers[0].orders.map(o => o.id)).toEqual(['two', 'one']);
    expect(customers[0].name).toBe('Ana Pérez');
    expect(customers[0].email).toBe('real@example.com');
  });
  it('matches web product IDs even when the name changed, keeping the original price', () => {
    const items = repeatHistoryItems([{ productId: 'cake', productName: 'Nombre viejo', variantLabel: ' grande ', quantity: 2, unitPrice: 1800 }], products);
    expect(items[0]).toMatchObject({ productName: 'Torta Limón', variantLabel: 'Grande', category: 'tortas', productPrice: 1800, currentPrice: 3000, quantity: 2, unmatched: false });
  });
  it('matches manual product and variant labels without accents, case or extra spaces', () => {
    expect(repeatHistoryItems([{ productName: ' TORTA  LIMON ', variantLabel: 'GRANDE', unitPrice: 1700 }], products)[0]).toMatchObject({ category: 'tortas', productPrice: 1700, currentPrice: 3000, unmatched: false });
  });
  it('never drops missing products, IDs or variants and preserves free text', () => {
    const items = repeatHistoryItems([{ productName: 'Retirado', unitPrice: 400 }, { productId: 'gone', productName: 'Torta Limón', unitPrice: 500 }, { productId: 'cake', productName: 'Torta Limón', variantLabel: 'Vieja', unitPrice: 600 }], products);
    expect(items).toHaveLength(3);
    expect(items.every(item => item.unmatched && item.currentPrice === undefined)).toBe(true);
    expect(items.map(item => item.productPrice)).toEqual([400, 500, 600]);
  });
  it('detects duplicates only when customer key, pickup date AND total match', () => {
    const orders = [order()];
    expect(findSimilarOrder(orders, { customer_phone: '(341) 3598778' }, '2026-12-10', 1200)?.id).toBe('one');
    expect(findSimilarOrder(orders, { customer_phone: '3410000000' }, '2026-12-10', 1200)).toBeUndefined();
    expect(findSimilarOrder(orders, { customer_phone: '3413598778' }, '2026-12-11', 1200)).toBeUndefined();
    expect(findSimilarOrder(orders, { customer_phone: '3413598778' }, '2026-12-10', 1201)).toBeUndefined();
  });
});