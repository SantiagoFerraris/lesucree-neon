import { describe, it, expect } from 'vitest';
import { groupProduction, parseProductionItems, productionState, productionCapacity, productionBalance, type ProductionOrder } from './AdminProduccion';

const order = (patch: Partial<ProductionOrder> = {}): ProductionOrder => ({ id: 'one', desired_date: '2026-12-02', status: 'confirmed', fulfillment_status: 'confirmado', items: [{ productId: 'cake', productName: 'Torta Limón', variantLabel: 'Grande', quantity: 2, unitPrice: 12000, hasPromo: false }], preferred_time: '10:00', customer_name: 'Ana', customer_phone: '', total: 24000, payment_status: 'pendiente', remaining_balance: null, ...patch });
describe('production aggregation', () => {
  it('aggregates web items by product ID and normalized variant', () => {
    const result = groupProduction([order(), order({ id: 'two', items: [{ productId: 'cake', productName: 'Nombre cambiado', variantLabel: ' grande ', quantity: 3, unitPrice: 15000 }] })], '2026-12-02', '2026-12-02', '2026-12-09');
    expect(result.days[0].items).toHaveLength(1); expect(result.days[0].items[0].quantity).toBe(5); expect(result.days[0].times).toEqual([{ time: '10:00', count: 2 }]);
  });
  it('aggregates manual items by normalized name and variant', () => {
    const result = groupProduction([order({ items: [{ productName: ' Torta  Limón ', variantLabel: 'Grande', quantity: 2, unitPrice: 12000 }] }), order({ id: 'two', items: [{ productName: 'torta limon', variantLabel: 'GRANDE', quantity: 4, unitPrice: 12000 }] })], '2026-12-02', '2026-12-02', '2026-12-09');
    expect(result.days[0].items).toHaveLength(1); expect(result.days[0].items[0].quantity).toBe(6);
  });
  it('does not combine different product IDs or different variants', () => {
    expect(parseProductionItems(order({ items: [{ productId: 'a', productName: 'Torta', quantity: 1 }, { productId: 'b', productName: 'Torta', quantity: 1 }, { productId: 'a', productName: 'Torta', variantLabel: 'Grande', quantity: 1 }] })).items.map(i => i.key)).toEqual(['["id:a",""]', '["id:b",""]', '["id:a","grande"]']);
  });
  it.each(['pendiente', 'confirmado', 'en_preparacion'])('includes %s in bake totals', fulfillment_status => expect(productionState(order({ fulfillment_status }))).toBe('prepare'));
  it.each(['cancelled', 'completed', 'picked_up'])('excludes legacy %s regardless of fulfillment state', status => expect(productionState(order({ status }))).toBeNull());
  it.each(['retirado', 'cancelado'])('excludes fulfillment %s', fulfillment_status => expect(productionState(order({ fulfillment_status }))).toBeNull());
  it('shows ready orders but never includes them in bake totals', () => {
    const result = groupProduction([order(), order({ id: 'ready', fulfillment_status: 'listo' })], '2026-12-02', '2026-12-02', '2026-12-09');
    expect(result.days[0].prepare).toHaveLength(1); expect(result.days[0].ready).toHaveLength(1); expect(result.days[0].items[0].quantity).toBe(2);
  });
  it('keeps pending overdue orders above the selected range and excludes overdue ready/completed orders', () => {
    const result = groupProduction([order({ desired_date: '2026-11-01' }), order({ id: 'done', desired_date: '2026-11-01', status: 'completed' }), order({ id: 'ready', desired_date: '2026-11-01', fulfillment_status: 'listo' }), order()], '2026-12-02', '2026-12-02', '2026-12-09');
    expect(result.overdue).toHaveLength(1); expect(result.overdue[0].prepare.map(o => o.id)).toEqual(['one']); expect(result.overdue[0].ready).toHaveLength(0); expect(result.days).toHaveLength(1);
  });
  it('does not include future orders outside the selected dates', () => expect(groupProduction([order({ desired_date: '2026-12-10' })], '2026-12-02', '2026-12-02', '2026-12-09').days).toHaveLength(0));
  it('never places past ready orders in Atrasados even when the selected range includes their date', () => {
    expect(groupProduction([order({ desired_date: '2026-11-01', fulfillment_status: 'listo' })], '2026-12-02', '2026-11-01', '2026-12-09').overdue).toHaveLength(0);
  });
  it('keeps invalid item shapes visible with their order ID', () => {
    const result = parseProductionItems(order({ items: [{ productName: 'Torta', quantity: 2 }, { name: 'legacy', count: 3 }, null, 'texto', { productName: 'Torta', quantity: 0 }] }));
    expect(result.items).toHaveLength(1); expect(result.unparsed).toHaveLength(4); expect(result.unparsed.every(i => i.orderId === 'one')).toBe(true);
    expect(parseProductionItems(order({ items: { unexpected: true } })).unparsed[0].value).toEqual({ unexpected: true });
  });
  it('shows an empty items array rather than silently dropping it', () => expect(parseProductionItems(order({ items: [] })).unparsed).toHaveLength(1));
  it('reads only numeric daily capacity and never defaults to a limit', () => {
    expect(productionCapacity(' 3 ')).toBe(3); expect(productionCapacity('0')).toBe(0); expect(productionCapacity('muchos')).toBeNull(); expect(productionCapacity('')).toBeNull(); expect(productionCapacity(null)).toBeNull();
  });
  it('shows balance only for a positive numeric remaining_balance', () => {
    expect(productionBalance(12000)).toBe(12000); expect(productionBalance(0)).toBeNull(); expect(productionBalance(-1)).toBeNull(); expect(productionBalance('12000')).toBeNull(); expect(productionBalance(null)).toBeNull();
  });
});