import { describe, expect, it } from 'vitest';
import { formatScheduleAR, isoToLocalInput, localInputToIso, sortByField } from './helpers';

describe('productos helpers', () => {
  it('sorts by field, nulls last, ties by creation date', () => {
    const list = [
      { id: 'c', sort_order: null, created_at: '2026-01-03' },
      { id: 'b', sort_order: 2, created_at: '2026-01-02' },
      { id: 'a', sort_order: 1, created_at: '2026-01-01' },
      { id: 'd', sort_order: 2, created_at: '2026-01-01' },
    ];
    expect(sortByField(list, 'sort_order').map(p => p.id)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('handles empty and invalid dates', () => {
    expect(isoToLocalInput(null)).toBe('');
    expect(isoToLocalInput('nope')).toBe('');
    expect(localInputToIso('')).toBeNull();
    expect(localInputToIso('nope')).toBeNull();
    expect(formatScheduleAR(undefined)).toBe('—');
  });

  it('round-trips a local datetime value', () => {
    const iso = localInputToIso('2026-06-01T10:30');
    expect(iso).not.toBeNull();
    expect(isoToLocalInput(iso)).toBe('2026-06-01T10:30');
  });
});
