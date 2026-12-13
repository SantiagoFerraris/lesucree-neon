import { describe, expect, it, vi } from 'vitest';
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() } } }));
import { defaultPriceSyncSelection, selectedPriceSyncChanges, type PriceSyncProposal } from './PriceSyncModal';

const proposal = (id: string, flags: string[]): PriceSyncProposal => ({
  kind: 'variant', id, productId: 'p', productName: 'Torta', variantLabel: 'Chica',
  newLabel: null, oldPrice: 100, newPrice: 110, changePct: 10, flags,
});
describe('price sync explicit approval', () => {
  it('preselects unflagged changes', () => {
    expect(defaultPriceSyncSelection([proposal('a', [])]).has('variant:a')).toBe(true);
  });
  it('preselects only matched_by_name changes', () => {
    expect(defaultPriceSyncSelection([proposal('a', ['matched_by_name'])]).has('variant:a')).toBe(true);
  });
  for (const flag of ['big_change', 'name_mismatch', 'renamed_by_position', 'no_db_variants']) {
    it(`requires explicit selection for ${flag}`, () => {
      expect(defaultPriceSyncSelection([proposal('a', ['matched_by_name', flag])]).size).toBe(0);
    });
  }
  it('submits only selected targets and exact proposed price and rename', () => {
    const renamed = { ...proposal('b', ['renamed_by_position']), newLabel: 'Familiar' };
    expect(selectedPriceSyncChanges([proposal('a', []), renamed], new Set(['variant:b']))).toEqual([
      { kind: 'variant', id: 'b', newPrice: 110, newLabel: 'Familiar' },
    ]);
  });
});