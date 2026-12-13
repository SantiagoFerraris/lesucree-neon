import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAll } from '@/lib/fetchAll';
import { cleanEmail, getCustomerKey } from '@/lib/customerKey';
import type { Tables } from '@/integrations/supabase/types';

export type HistoryOrder = Pick<Tables<'orders'>, 'id' | 'customer_name' | 'customer_phone' | 'customer_email' | 'items' | 'desired_date' | 'total' | 'created_at' | 'status'>;
export interface HistoryCustomer {
  key: string;
  name: string;
  phone: string;
  email: string;
  orders: HistoryOrder[];
}
export interface HistoryProduct {
  id: string;
  name: string;
  category: string;
  price: number;
  variants: { label: string; price: number }[];
}
export interface RepeatedItem {
  category: string;
  productName: string;
  variantLabel: string;
  quantity: number;
  productPrice?: number;
  currentPrice?: number;
  unmatched?: boolean;
}

export const normalizeHistoryName = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');

export function groupCustomerHistory(orders: HistoryOrder[]): HistoryCustomer[] {
  const customers = new Map<string, HistoryCustomer>();
  const sorted = [...orders].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  for (const order of sorted) {
    const key = getCustomerKey(order);
    const customer = customers.get(key) ?? { key, name: order.customer_name || '', phone: '', email: '', orders: [] };
    if (!customer.name) customer.name = order.customer_name || '';
    if (!customer.phone) customer.phone = order.customer_phone || '';
    if (!customer.email) customer.email = cleanEmail(order.customer_email);
    customer.orders.push(order);
    customers.set(key, customer);
  }
  return [...customers.values()];
}

export function repeatHistoryItems(items: HistoryOrder['items'], products: HistoryProduct[]): RepeatedItem[] {
  if (!Array.isArray(items)) return [];
  return items.map(value => {
    const item = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const name = typeof item.productName === 'string' ? item.productName : '';
    const variantLabel = typeof item.variantLabel === 'string' ? item.variantLabel : '';
    const productId = typeof item.productId === 'string' ? item.productId : '';
    const product = productId ? products.find(p => p.id === productId) : products.find(p => normalizeHistoryName(p.name) === normalizeHistoryName(name) && (!variantLabel || p.variants.some(v => normalizeHistoryName(v.label) === normalizeHistoryName(variantLabel))));
    const variant = variantLabel ? product?.variants.find(v => normalizeHistoryName(v.label) === normalizeHistoryName(variantLabel)) : undefined;
    const unmatched = !product || (!!variantLabel && !variant);
    return {
      category: product?.category || '',
      productName: unmatched ? name : product?.name || name,
      variantLabel: variant?.label || variantLabel,
      quantity: Number(item.quantity) || 1,
      productPrice: Number(item.unitPrice ?? item.price) || 0,
      currentPrice: unmatched ? undefined : Number(variant?.price ?? product?.price),
      unmatched,
    };
  });
}

export function findSimilarOrder(orders: HistoryOrder[], customer: Parameters<typeof getCustomerKey>[0], desiredDate: string, total: number): HistoryOrder | undefined {
  const key = getCustomerKey(customer);
  return orders.find(order => getCustomerKey(order) === key && order.desired_date === desiredDate && Number(order.total) === total);
}

export function useCustomerHistory(open: boolean) {
  const query = useQuery({
    queryKey: ['manual-order-customer-history'],
    enabled: open,
    queryFn: () => fetchAll<HistoryOrder>(() => supabase.from('orders')
      .select('id, customer_name, customer_phone, customer_email, items, desired_date, total, created_at, status')
      .order('created_at', { ascending: false }).order('id')),
    staleTime: 0,
    retry: false,
  });
  const orders = query.isError ? [] : query.data ?? [];
  const customers = useMemo(() => groupCustomerHistory(orders), [orders]);
  return { orders, customers, ready: query.isSuccess && !query.isFetching };
}