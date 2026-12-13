import { describe, it, expect } from 'vitest';
import { getCustomerKey, cleanEmail, resolveCustomerKey, groupCustomers, customerPhone, bulkRecipients, possibleDuplicate } from './customerKey';
import { generateRetentionInsights } from './insightEngine';

describe('getCustomerKey', () => {
  it('uses normalized phone first', () => {
    expect(getCustomerKey({ id: 1, customer_name: 'Ana', customer_phone: '+54 (341) 555-1234', customer_email: 'a@x.com' })).toBe('phone:543415551234');
  });
  it('falls back to non-generic email, lowercased', () => {
    expect(getCustomerKey({ id: 1, customer_name: 'Ana', customer_email: ' A@X.com ' })).toBe('email:a@x.com');
  });
  it('skips generic emails and uses lowercase name', () => {
    expect(getCustomerKey({ id: 1, customer_name: ' Ana Pérez ', customer_email: 'importado@lesucree.com' })).toBe('name:ana pérez');
  });
  it('uses unique id fallback when nothing else', () => {
    expect(getCustomerKey({ id: 'abc', customer_email: 'manual@lesucree.com' })).toBe('unknown:abc');
  });
  it('cleanEmail blanks generic emails', () => {
    expect(cleanEmail('manual@lesucree.com')).toBe('');
    expect(cleanEmail('real@x.com')).toBe('real@x.com');
  });
  it('ignores phone punctuation without digits before considering email', () => {
    expect(getCustomerKey({ id: 2, customer_phone: ' ()- ', customer_email: ' REAL@X.COM ', customer_name: 'Ana' })).toBe('email:real@x.com');
  });
  it.each([' IMPORTADO@LESUCREE.COM ', ' MANUAL@LESUCREE.COM '])('ignores normalized generic email %s', email => {
    expect(getCustomerKey({ id: 3, customer_email: email, customer_name: ' ANA ' })).toBe('name:ana');
  });
  it('keeps unidentified orders separate by their unique ids', () => {
    expect(getCustomerKey({ id: 'first', customer_name: ' ', customer_phone: null })).toBe('unknown:first');
    expect(getCustomerKey({ id: 'second', customer_email: null })).toBe('unknown:second');
  });
});

describe('customer profiles and aliases', () => {
  const orders = [
    { id: 'one', customer_name: 'Cecilia Cordoba', customer_phone: '', created_at: '2026-11-01', status: 'confirmed', total: 12000 },
    { id: 'two', customer_name: 'Cecilia Córdoba', customer_phone: '', created_at: '2026-11-02', status: 'confirmed', total: 8000 },
    { id: 'three', customer_name: 'Cecilia Córdoba', customer_phone: '', created_at: '2026-11-03', status: 'cancelled', total: 5000 },
  ];
  const aliases = { 'name:cecilia cordoba': 'name:cecilia córdoba' };
  it('returns an unchanged key when not aliased', () => expect(resolveCustomerKey('a', {})).toBe('a'));
  it('resolves only depth one', () => expect(resolveCustomerKey('a', { a: 'b', b: 'c' })).toBe('b'));
  it('does not resolve self aliases', () => expect(resolveCustomerKey('a', { a: 'a' })).toBe('a'));
  it('rejects cyclic aliases with a visited guard', () => expect(resolveCustomerKey('a', { a: 'b', b: 'c', c: 'a' })).toBe('a'));
  it('joins future local phone orders through the normalized saved phone alias', () => expect(resolveCustomerKey('phone:3413598778', { 'phone:5493413598778': 'name:ana' })).toBe('name:ana'));
  it('merges counts and spending without counting cancelled spending', () => {
    const customers = groupCustomers(orders, aliases);
    expect(customers).toHaveLength(1); expect(customers[0].orders).toHaveLength(3); expect(customers[0].totalSpent).toBe(20000);
    expect(groupCustomers(orders)).toHaveLength(2);
  });
  it('uses the main display name, otherwise the newest order name', () => {
    expect(groupCustomers(orders, aliases)[0].name).toBe('Cecilia Córdoba');
    expect(groupCustomers(orders, aliases, { 'name:cecilia córdoba': { canonical_key: 'name:cecilia córdoba', display_name: 'Cecilia' } })[0].name).toBe('Cecilia');
  });
  it('excludes internal customers from default totals but can show them', () => {
    const profiles = { 'name:cecilia córdoba': { canonical_key: 'name:cecilia córdoba', is_internal: true } };
    expect(groupCustomers(orders, aliases, profiles)).toHaveLength(0);
    expect(groupCustomers(orders, aliases, profiles, true)[0].totalSpent).toBe(20000);
  });
  it('excludes internal customers from retention insights', () => {
    expect(generateRetentionInsights(orders, [], new Date('2026-12-02'), aliases, { 'name:cecilia córdoba': { canonical_key: 'name:cecilia córdoba', is_internal: true } })).toHaveLength(0);
  });
  it('falls back from an invalid order phone to a valid profile phone', () => expect(customerPhone("'+549341628038", '3413598778')).toBe('5493413598778'));
  it('prefers a valid order phone over a valid profile phone', () => expect(customerPhone('3416589840', '3413598778')).toBe('5493416589840'));
  it('never uses invalid phones when neither source is valid', () => expect(customerPhone('123', '3598778')).toBe(''));
  it('counts only valid bulk recipients and counts both missing and incomplete skips', () => {
    const result = bulkRecipients([{ phone: '5493413598778' }, { phone: '' }, { phone: '549341628038' }]);
    expect(result.recipients).toEqual([{ phone: '5493413598778' }]); expect(result.skipped).toBe(2);
  });
  it('suggests accent/space duplicates but never different valid phones', () => {
    const [a, b] = groupCustomers(orders);
    expect(possibleDuplicate(a, b)).toBe(true);
    expect(possibleDuplicate({ ...a, phone: '5493413598778' }, { ...b, phone: '5493416589840' })).toBe(false);
    expect(possibleDuplicate({ ...a, name: 'Mer Pérez' }, { ...b, name: 'Mercedes Perez' })).toBe(true);
    expect(possibleDuplicate({ ...a, name: 'Me Pérez' }, { ...b, name: 'Mercedes Perez' })).toBe(false);
  });
});
