// SPIKE Cloudflare+Neon: capa de acceso a datos propia para catálogo y pedidos.
// Si VITE_API_URL está definido, el catálogo y create-order van al Worker (Neon).
// Si no, se usa Supabase como antes (el resto del sitio, admin incluido, sigue en Supabase: ver README).
const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '');

export const USE_API = !!API_URL;

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`);
  if (res.status === 404) return null as T;
  if (!res.ok) throw new Error(`API ${path}: ${res.status}`);
  return res.json();
}

export const api = {
  products: (category: string) => getJson<any[]>(`/api/products?category=${encodeURIComponent(category)}`),
  variants: () => getJson<any[]>('/api/variants'),
  productBySlug: (slug: string) => getJson<{ product: any; variants: any[] } | null>(`/api/products/${encodeURIComponent(slug)}`),
  categories: (onlyVisible: boolean) => getJson<any[]>(`/api/categories${onlyVisible ? '?visible=1' : ''}`),
  activePromotions: () => getJson<any[]>('/api/promotions/active'),
  /** Mismo contrato que supabase.functions.invoke('create-order'): { data, error } */
  async createOrder(body: unknown): Promise<{ data: any; error: Error | null }> {
    try {
      const res = await fetch(`${API_URL}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => null);
      return { data, error: res.ok ? null : new Error(data?.error || `HTTP ${res.status}`) };
    } catch (e) {
      return { data: null, error: e as Error };
    }
  },
};
