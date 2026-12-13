import type { ProductStatus } from '@/lib/productStatus';

export function sortByField<T>(list: T[], field: 'sort_order' | 'global_sort_order'): T[] {
  return [...list].sort((a: any, b: any) => {
    const sa = a[field] ?? Number.MAX_SAFE_INTEGER;
    const sb = b[field] ?? Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
}

export interface VariantForm { id?: string; label: string; price: string; sort_order: number; }
export interface ProductFormData {
  name: string;
  description: string;
  price: string;
  category: string;
  featured: boolean;
  image_url: string;
  status: ProductStatus;
  urgency_message: string;
  visible_from: string; // datetime-local format YYYY-MM-DDTHH:MM, '' if unset
  visible_until: string;
  is_customizable: boolean;
  variants: VariantForm[];
}

export const emptyForm: ProductFormData = { name: '', description: '', price: '', category: 'tortas', featured: false, image_url: '', status: 'activo', urgency_message: '', visible_from: '', visible_until: '', is_customizable: false, variants: [] };

// Convert ISO timestamp (timestamptz) to value for <input type="datetime-local">
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const tzMs = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tzMs).toISOString().slice(0, 16);
}
export function localInputToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}
export function formatScheduleAR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
