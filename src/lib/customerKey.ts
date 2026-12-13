import { validateArgentineMobile } from '@/lib/phoneValidation';

// Shared customer grouping key logic.
// Used by AdminClientes and insightEngine so grouping never diverges.

export const GENERIC_EMAILS = ['importado@lesucree.com', 'manual@lesucree.com'];

export const cleanEmail = (e?: string | null): string =>
  e && !GENERIC_EMAILS.includes(e.trim().toLowerCase()) ? e : '';

const norm = (s?: string | null) => (s || '').trim().toLowerCase();
const normPhone = (s?: string | null) => (s || '').replace(/\D/g, '');

/**
 * Groups orders by real customer: normalized phone → non-generic email → name → unique fallback.
 */
export function getCustomerKey(o: {
  id?: string | number;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_email?: string | null;
}): string {
  const p = normPhone(o.customer_phone);
  if (p) return `phone:${p}`;
  const e = norm(cleanEmail(o.customer_email));
  if (e) return `email:${e}`;
  const n = norm(o.customer_name);
  if (n) return `name:${n}`;
  return `unknown:${o.id}`;
}

export type AliasMap = Record<string, string>;
export type CustomerProfile = {
  canonical_key: string; display_name?: string | null; phone?: string | null;
  customer_type?: string; is_internal?: boolean; notes?: string | null;
};
export type ProfileMap = Record<string, CustomerProfile>;

/** Return only the first target, never a transitive target; reject cyclic maps. */
export function resolveCustomerKey(key: string, aliasMap: AliasMap = {}): string {
  let lookup = key;
  if (!aliasMap[lookup] && key.startsWith('phone:')) {
    const phone = validateArgentineMobile(key.slice(6)).normalized;
    if (phone && aliasMap[`phone:${phone}`]) lookup = `phone:${phone}`;
  }
  const target = aliasMap[lookup];
  if (!target || target === key) return key;
  const visited = new Set([key, lookup]);
  let current: string | undefined = target;
  while (current) {
    if (visited.has(current)) return key;
    visited.add(current);
    current = aliasMap[current];
  }
  return target;
}

export function customerPhone(orderPhone?: string | null, profilePhone?: string | null): string {
  return validateArgentineMobile(orderPhone || '').normalized || validateArgentineMobile(profilePhone || '').normalized || '';
}

export function customerOrderPhone(order: Parameters<typeof getCustomerKey>[0], aliasMap: AliasMap = {}, profileMap: ProfileMap = {}): string {
  return customerPhone(order.customer_phone, profileMap[resolveCustomerKey(getCustomerKey(order), aliasMap)]?.phone);
}

export type CustomerOrder = Parameters<typeof getCustomerKey>[0] & {
  id: string; created_at: string; status: string; total: number | string; items?: unknown;
};
export type GroupedCustomer = {
  key: string; keys: string[]; name: string; email: string; phone: string; invalidPhone: string;
  orders: CustomerOrder[]; totalSpent: number; lastOrder: string; firstOrder: string;
  isInternal: boolean; isWholesale: boolean;
};

export function groupCustomers(orders: CustomerOrder[], aliasMap: AliasMap = {}, profileMap: ProfileMap = {}, includeInternal = false): GroupedCustomer[] {
  const groups = new Map<string, GroupedCustomer>();
  for (const order of [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const raw = getCustomerKey(order);
    const key = resolveCustomerKey(raw, aliasMap);
    const profile = profileMap[key];
    if (!includeInternal && profile?.is_internal) continue;
    let customer = groups.get(key);
    if (!customer) {
      customer = { key, keys: [], name: profile?.display_name || order.customer_name || '', email: '', phone: '', invalidPhone: '', orders: [], totalSpent: 0, lastOrder: order.created_at, firstOrder: order.created_at, isInternal: !!profile?.is_internal, isWholesale: profile?.customer_type === 'wholesale' };
      groups.set(key, customer);
    }
    if (!customer.keys.includes(raw)) customer.keys.push(raw);
    if (!customer.name) customer.name = order.customer_name || '';
    if (!customer.email) customer.email = cleanEmail(order.customer_email);
    // Search valid order phones before falling back to the profile phone.
    if (!customer.phone) customer.phone = customerPhone(order.customer_phone);
    if (!customer.invalidPhone && order.customer_phone?.trim() && !customerPhone(order.customer_phone)) customer.invalidPhone = order.customer_phone;
    customer.orders.push(order);
    if (order.status !== 'cancelled') customer.totalSpent += Number(order.total);
    if (order.created_at < customer.firstOrder) customer.firstOrder = order.created_at;
  }
  for (const customer of groups.values()) {
    if (!customer.phone) customer.phone = customerPhone(null, profileMap[customer.key]?.phone);
    if (!customer.phone && !customer.invalidPhone) customer.invalidPhone = profileMap[customer.key]?.phone || '';
  }
  return [...groups.values()].sort((a, b) => b.totalSpent - a.totalSpent);
}

export function bulkRecipients<T extends { phone: string }>(customers: T[]): { recipients: T[]; skipped: number } {
  const recipients = customers.filter(customer => validateArgentineMobile(customer.phone).valid);
  return { recipients, skipped: customers.length - recipients.length };
}

export const normalizeCustomerName = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
export function possibleDuplicate(a: GroupedCustomer, b: GroupedCustomer): boolean {
  if (a.key === b.key || (a.phone && b.phone && a.phone !== b.phone)) return false;
  if (a.phone && a.phone === b.phone) return true;
  const left = normalizeCustomerName(a.name), right = normalizeCustomerName(b.name);
  if (!left || !right) return false;
  if (left === right) return true;
  const l = left.split(' '), r = right.split(' ');
  return l.length > 1 && r.length > 1 && l[l.length - 1] === r[r.length - 1] && Math.min(l[0].length, r[0].length) >= 3 && (l[0].startsWith(r[0]) || r[0].startsWith(l[0]));
}
