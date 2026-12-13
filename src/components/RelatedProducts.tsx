import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import ProductCard from '@/components/ProductCard';
import { useActivePromotions } from '@/hooks/useActivePromotions';
import type { Tables } from '@/integrations/supabase/types';

interface Variant {
  id: string;
  label: string;
  price: number;
  sort_order: number;
  product_id: string;
}

export default function RelatedProducts({ product }: { product: Tables<'products'> }) {
  const navigate = useNavigate();
  const promosMap = useActivePromotions();

  const { data: products } = useQuery({
    queryKey: ['related-products', product.id],
    staleTime: 8 * 60 * 1000,
    queryFn: async () => {
      const nowIso = new Date().toISOString();
      const { data, error } = await supabase
        .from('products')
        .select('id, name, description, price, category, image_url, featured, active, status, is_customizable, sort_order, visible_from, visible_until, urgency_message, slug')
        .eq('active', true)
        .neq('status', 'oculto')
        .or(`visible_from.is.null,visible_from.lte.${nowIso}`)
        .or(`visible_until.is.null,visible_until.gte.${nowIso}`)
        .eq('category', product.category)
        .neq('id', product.id)
        .not('slug', 'is', null)
        .order('sort_order', { ascending: true })
        .limit(3);
      if (error) throw error;
      return data as Tables<'products'>[];
    },
  });

  const { data: allVariants } = useQuery({
    queryKey: ['all-variants'],
    staleTime: 8 * 60 * 1000,
    gcTime: 20 * 60 * 1000,
    enabled: true,
    queryFn: async () => {
      const { data, error } = await supabase.from('product_variants').select('id, product_id, label, price, sort_order').order('sort_order');
      if (error) throw error;
      return data as Variant[];
    },
  });

  const getVariants = (productId: string) => allVariants?.filter(v => v.product_id === productId) || [];

  const openProduct = (relatedProduct: Tables<'products'>) => {
    if (relatedProduct.slug) navigate(`/catalogo/${encodeURIComponent(relatedProduct.slug)}`);
  };

  if (!products?.length) return null;

  return (
    <section className="mt-16">
      <h2 className="font-display text-2xl text-espresso text-center mb-8">También te puede gustar</h2>
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {products.map((p, i) => (
          <div
            key={p.id}
            onClick={() => openProduct(p)}
            role="link"
            tabIndex={0}
            aria-label={`Ver más de ${p.name}`}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                if (e.key === ' ') e.preventDefault();
                openProduct(p);
              }
            }}
            className="group h-full cursor-pointer rounded-2xl focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <ProductCard product={p} index={i} variants={getVariants(p.id)} activePromotions={promosMap} />
          </div>
        ))}
      </div>
    </section>
  );
}
