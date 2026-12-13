import { memo } from 'react';
import { ArrowRight } from 'lucide-react';
import { formatPrice } from '@/lib/formatPrice';
import { useCategories, buildCategoryLabels, type Category } from '@/hooks/useCategories';
import { useActivePromotions, applyBestPromotion, type ActivePromotion } from '@/hooks/useActivePromotions';
import ProductImage from '@/components/ProductImage';
import { getProductStatusBehavior } from '@/lib/productStatus';
import type { Tables } from '@/integrations/supabase/types';

interface Props {
  product: Tables<'products'>;
  index?: number;
  variants?: { id: string; label: string; price: number }[];
  compact?: boolean;
  categories?: Category[];
  activePromotions?: Map<string, ActivePromotion[]>;
  priority?: boolean;
}

function ProductCardImpl({ product, index = 0, variants, compact = false, categories: categoriesProp, activePromotions: activePromotionsProp, priority = false }: Props) {
  const { data: categoriesFromHook } = useCategories();
  const categoryLabels = buildCategoryLabels(categoriesProp ?? categoriesFromHook);
  const promosMapFromHook = useActivePromotions();
  const promosMap = activePromotionsProp ?? promosMapFromHook;
  const productPromos = promosMap.get(product.id);
  const isCustomizable = (product as any).is_customizable === true || (product as any).isCustomizable === true;
  const statusBehavior = getProductStatusBehavior(product as any, isCustomizable);

  const hasVariants = variants && variants.length > 0;
  const cheapestVariant = hasVariants ? variants.reduce((min, v) => (v.price < min.price ? v : min), variants[0]) : undefined;
  const basePrice = cheapestVariant?.price ?? product.price;
  const { final: displayPrice, hasDiscount, promo } = applyBestPromotion(basePrice, productPromos);

  // Badge label: "-X%" for percentage, "OFERTA" otherwise.
  // Visibility now controlled per-promotion via promotion.show_discount_badge (default true).
  // Only affects visual badge — pricing/promo logic untouched.
  const badgeLabel = (() => {
    const activePromo = promo || (productPromos && productPromos[0]);
    if (!activePromo) return null;
    if (activePromo.show_discount_badge === false) return null;
    const custom = activePromo.custom_badge_text?.trim();
    if (custom) return custom;
    if (activePromo.discount_type === 'percentage' && activePromo.discount_value > 0) {
      return `-${Math.round(activePromo.discount_value)}%`;
    }
    return 'OFERTA';
  })();

  const animationDelay = `${Math.min(index, 6) * 0.05}s`;

  return (
    <div
      className="card-product group h-full flex flex-col animate-fade-in-up"
      style={{ animationDelay }}
    >
      <div className="aspect-[4/3] overflow-hidden relative">
        <ProductImage
          src={product.image_url}
          alt={product.name}
          productName={product.name}
          priority={priority}
          sizes={compact ? '100vw' : '(min-width: 1232px) 373.34px, (min-width: 1024px) calc((100vw - 112px) / 3), (min-width: 640px) calc((100vw - 88px) / 2), (max-width: 374px) calc(100vw - 48px), calc(100vw - 56px)'}
          className="card-product-image w-full h-full object-cover"
        />
        {badgeLabel && (
          <span
            className="absolute top-3 left-3 inline-flex items-center px-2.5 py-1 rounded-full bg-espresso text-cream text-[10px] font-semibold tracking-[0.1em] uppercase shadow-sm transition-opacity duration-300"
            aria-label={`Producto en oferta ${badgeLabel}`}
          >
            {badgeLabel}
          </span>
        )}
        {statusBehavior.publicBadge && (
          <span
            className={`absolute top-3 right-3 inline-flex items-center px-2.5 py-1 rounded-full ${statusBehavior.publicBadge === 'Agotado' ? 'bg-espresso text-cream' : 'bg-cream text-espresso'} text-[10px] font-semibold tracking-[0.1em] uppercase shadow-sm`}
            aria-label={statusBehavior.publicBadge}
          >
            {statusBehavior.publicBadge}
          </span>
        )}
      </div>
      <div className="p-6 flex flex-col flex-1">
        <span className="text-[11px] uppercase tracking-[0.12em] font-semibold text-warm-gray">
          {categoryLabels[product.category] || product.category}
        </span>
        <h3 className="font-display text-lg font-bold text-espresso mt-1">{product.name}</h3>
        {(() => {
          const raw = (product as any).urgency_message as string | null | undefined;
          const msg = raw?.trim();
          if (!msg) return null;
          return (
            <span className="inline-flex items-center self-start gap-1.5 mt-1.5 px-3 py-1 rounded-full text-xs font-bold normal-case tracking-normal bg-gold-accent/20 text-espresso border border-gold-accent/50 max-w-full min-w-0">
              <span className="w-[5px] h-[5px] rounded-full bg-gold-accent shrink-0" aria-hidden="true" />
              <span className="truncate">{msg}</span>
            </span>
          );
        })()}
        {product.description && (
          <p className="text-sm text-warm-gray mt-1 line-clamp-2">{product.description}</p>
        )}
        <div className="mt-auto pt-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            {compact || isCustomizable ? null : statusBehavior.showPrice ? (
              <span className="flex items-baseline gap-2 flex-wrap font-body text-espresso">
                {hasVariants && <span className="text-sm text-warm-gray">Desde</span>}
                {hasDiscount && <span className="text-sm text-warm-gray line-through font-medium whitespace-nowrap">{formatPrice(basePrice)}</span>}
                <span className={`font-display text-xl font-bold whitespace-nowrap ${hasDiscount ? 'font-bold text-dusty-pink-deep' : ''}`}>{formatPrice(displayPrice)}</span>
              </span>
            ) : <span className="text-sm text-warm-gray font-medium">Precio a confirmar</span>}
          </div>
          <span
            aria-hidden="true"
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-espresso text-espresso uppercase tracking-[0.08em] text-xs font-semibold px-4 py-2 transition-colors duration-300 group-hover:bg-espresso group-hover:text-cream group-focus-within:bg-espresso group-focus-within:text-cream"
          >
            Ver más <ArrowRight size={14} />
          </span>
        </div>
      </div>
    </div>
  );
}

const ProductCard = memo(ProductCardImpl);
export default ProductCard;

