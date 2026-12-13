import { useState, useRef, useMemo, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ShoppingBag, ChevronLeft, ChevronRight, RefreshCw, Filter, ChevronDown, X, Search } from 'lucide-react';
import { api, USE_API } from '@/lib/api';
import { supabase } from '@/integrations/supabase/client';
import ProductCard from '@/components/ProductCard';
import ProductDetailModal from '@/components/ProductDetailModal';
import SEOHead from '@/components/SEOHead';
import { useCategories } from '@/hooks/useCategories';
import { useSiteSettings } from '@/hooks/useSiteSettings';
import { useScrollReveal } from '@/hooks/useScrollReveal';
import { useActivePromotions } from '@/hooks/useActivePromotions';
import { useDebounce } from '@/hooks/useDebounce';
import type { Tables } from '@/integrations/supabase/types';

interface Variant { id: string; label: string; price: number; sort_order: number; product_id: string; }

const ITEMS_PER_PAGE = 9;

export default function Catalogo() {
  const navigate = useNavigate();
  const { data: settings } = useSiteSettings();
  const seoTitle = settings?.seo_title_catalogo?.trim();
  const seoDesc = settings?.seo_description_catalogo?.trim();
  const [category, setCategory] = useState('todos');
  const [selectedProduct, setSelectedProduct] = useState<Tables<'products'> | null>(null);
  const [page, setPage] = useState(1);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const [overflowCount, setOverflowCount] = useState(0);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'recommended' | 'price_desc' | 'price_asc' | 'name_asc'>('recommended');
  const debouncedSearch = useDebounce(search, 200);
  const reveal = useScrollReveal();
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data: dbCategories = [] } = useCategories(true); // only visible
  const filterOptions = [{ value: 'todos', label: 'Todos' }, ...dbCategories.map(c => ({ value: c.value, label: c.label }))];

  const { data: products, isLoading, isError, refetch } = useQuery({
    queryKey: ['products', category],
    staleTime: 8 * 60 * 1000,
    gcTime: 20 * 60 * 1000,
    enabled: !!category,
    queryFn: async () => {
      if (USE_API) return (await api.products(category)) as Tables<'products'>[]; // SPIKE: Worker + Neon
      const nowIso = new Date().toISOString();
      let q = supabase
        .from('products')
        .select('id, name, description, price, category, image_url, featured, active, status, is_customizable, sort_order, visible_from, visible_until, urgency_message, slug')
        .eq('active', true)
        .neq('status', 'oculto')
        .or(`visible_from.is.null,visible_from.lte.${nowIso}`)
        .or(`visible_until.is.null,visible_until.gte.${nowIso}`)
        .order(category === 'todos' ? 'global_sort_order' : 'sort_order', { ascending: true, nullsFirst: false } as any)
        .order('created_at', { ascending: true })
        .limit(200);
      if (category !== 'todos') q = q.eq('category', category);
      const { data, error } = await q;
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
      if (USE_API) return (await api.variants()) as Variant[]; // SPIKE: Worker + Neon
      const { data, error } = await supabase.from('product_variants').select('id, product_id, label, price, sort_order').order('sort_order');
      if (error) throw error;
      return data as Variant[];
    },
  });

  const getVariants = (productId: string) => allVariants?.filter(v => v.product_id === productId) || [];

  const openProduct = (product: Tables<'products'>) => {
    if (product.slug) navigate(`/catalogo/${encodeURIComponent(product.slug)}`);
    else setSelectedProduct(product); // The existing modal remains the fallback.
  };

  // When viewing "todos", surface products with active promotions first (stable for the rest).
  const promosMap = useActivePromotions();
  const sortedProducts = useMemo(() => {
    if (!products) return products;
    if (category !== 'todos') return products;
    const promoted: Tables<'products'>[] = [];
    const regular: Tables<'products'>[] = [];
    products.forEach(p => (promosMap.has(p.id) ? promoted : regular).push(p));
    return [...promoted, ...regular];
  }, [products, category, promosMap]);

  // Client-side search + sort on the already-fetched array. "recommended" keeps
  // the exact database order used for the active view (global_sort_order for
  // "Todos", sort_order for a specific category), including the promo-first
  // reordering above. Array#sort is stable, so ties keep the recommended order.
  const displayProducts = useMemo(() => {
    const list = sortedProducts;
    if (!list) return list;
    const term = debouncedSearch.trim().toLowerCase();
    const filtered = term ? list.filter(p => (p.name ?? '').toLowerCase().includes(term)) : list;
    if (sortBy === 'recommended') return filtered;
    const sorted = [...filtered];
    if (sortBy === 'name_asc') {
      sorted.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'es', { sensitivity: 'base' }));
      return sorted;
    }
    // Products without a fixed price (personalizables: null or 0) always go last.
    const hasPrice = (p: Tables<'products'>) => p.price != null && p.price > 0;
    const priced = sorted.filter(hasPrice);
    const unpriced = sorted.filter(p => !hasPrice(p));
    priced.sort((a, b) => (sortBy === 'price_desc' ? (b.price ?? 0) - (a.price ?? 0) : (a.price ?? 0) - (b.price ?? 0)));
    return [...priced, ...unpriced];
  }, [sortedProducts, debouncedSearch, sortBy]);

  const totalPages = Math.ceil((displayProducts?.length || 0) / ITEMS_PER_PAGE);
  const paginatedProducts = displayProducts?.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE);

  const goToPage = (p: number) => {
    setPage(p);
    if (gridRef.current) {
      const top = gridRef.current.getBoundingClientRect().top + window.scrollY - 100;
      window.scrollTo({ top, behavior: 'smooth' });
    }
  };

  const scrollCategories = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      const scrollAmount = 200;
      scrollRef.current.scrollBy({
        left: direction === 'left' ? -scrollAmount : scrollAmount,
        behavior: 'smooth',
      });
    }
  };

  // Detect chip overflow on desktop carousel (for "+N más" toggle)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || chipsExpanded) { setOverflowCount(0); return; }
    const measure = () => {
      const containerRight = el.getBoundingClientRect().right;
      const children = Array.from(el.children) as HTMLElement[];
      let hidden = 0;
      children.forEach(c => {
        if (c.getBoundingClientRect().right > containerRight + 1) hidden++;
      });
      setOverflowCount(hidden);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [filterOptions.length, chipsExpanded]);

  const currentCategoryLabel = (filterOptions.find(o => o.value === category)?.label || 'Todos').toUpperCase();

  // Lock body scroll when mobile filter overlay is open
  useEffect(() => {
    if (mobileFilterOpen) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => { document.body.style.overflow = prev; };
    }
  }, [mobileFilterOpen]);

  return (
    <section className="pt-[72px]">
      <SEOHead title={seoTitle || "Catálogo de Tortas, Alfajores y Cookies Artesanales | Le Sucrée"} description={seoDesc || "Descubrí nuestro catálogo de pastelería artesanal en Rosario: tortas, alfajores, tartas, budines y cookies hechos a mano."} path="/catalogo" />
      <div className="py-10 sm:py-16 md:py-20 px-3 sm:px-4">
        <div className="container">
          <h1 className="font-script text-[32px] sm:text-[40px] md:text-[52px] text-espresso text-center">Catálogo</h1>
          <p className="text-center text-sm text-warm-gray mt-2">Pedidos con 48hs de anticipación</p>

          {/* Mobile: full-screen filter trigger */}
          <div className="mt-6 sm:hidden">
            <button
              onClick={() => setMobileFilterOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={mobileFilterOpen}
              className="w-full min-h-[44px] flex items-center justify-between gap-2 rounded-full bg-white border border-dusty-pink/40 text-espresso px-5 py-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none"
            >
              <span className="flex items-center gap-2">
                <Filter size={16} className="text-dusty-pink-deep" />
                <span>FILTRAR — {currentCategoryLabel}</span>
              </span>
              <ChevronDown size={16} className="text-dusty-pink-deep" />
            </button>
          </div>

          {/* Desktop: chip row wraps onto multiple lines, no overflow/scroll/arrows */}
          <div className="mt-6 sm:mt-10 hidden sm:block">
            <div className="flex flex-wrap justify-center gap-2 pb-2 px-1">
              {filterOptions.map(c => (
                <button
                  key={c.value}
                  onClick={() => { setCategory(c.value); setPage(1); }}
                  aria-pressed={category === c.value}
                  className={`whitespace-nowrap rounded-full px-2.5 sm:px-3 md:px-6 py-1.5 sm:py-2 md:py-2.5 text-[11px] sm:text-xs md:text-sm font-semibold uppercase tracking-[0.06em] transition-all duration-300 active:scale-95 focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none ${category === c.value ? 'bg-dusty-pink-deep text-white' : 'border border-dusty-pink-deep text-dusty-pink-deep hover:bg-dusty-pink-deep hover:text-white'}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* Mobile full-screen filter overlay (mirrors Navbar mobile menu pattern) */}
          {mobileFilterOpen && (
            <div className="fixed inset-x-0 top-[72px] bottom-0 z-[60] bg-cream sm:hidden animate-fade-in">
              <button
                onClick={() => setMobileFilterOpen(false)}
                aria-label="Cerrar"
                className="absolute top-4 right-4 p-2 text-espresso active:scale-95 transition-transform focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none rounded"
              >
                <X size={24} />
              </button>
              <div className="flex h-full flex-col items-center pt-10 px-6 overflow-y-auto">
                <h2 className="font-script text-[32px] sm:text-[40px] text-espresso text-center">Categorías</h2>
                <div className="flex flex-col items-center gap-5 mt-8 w-full">
                  {filterOptions.map(c => (
                    <button
                      key={c.value}
                      onClick={() => {
                        setCategory(c.value);
                        setPage(1);
                        setTimeout(() => setMobileFilterOpen(false), 200);
                      }}
                      className={`min-h-[44px] nav-link text-lg ${category === c.value ? 'nav-link-active' : ''}`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Client-side search + sort (combines with the active category filter) */}
          {!isLoading && !isError && (products?.length ?? 0) > 0 && (
            <div className="mt-6 sm:mt-8 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="relative flex-1 sm:max-w-sm">
                <Search size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-dusty-pink-deep pointer-events-none" aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  onChange={e => { setSearch(e.target.value); setPage(1); }}
                  placeholder="Buscar producto..."
                  aria-label="Buscar producto"
                  className="w-full rounded-full border border-dusty-pink/40 bg-white py-2.5 pl-11 pr-9 text-sm text-espresso placeholder:text-warm-gray/70 transition-colors focus:border-dusty-pink focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
                />
                {search && (
                  <button
                    onClick={() => { setSearch(''); setPage(1); }}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-warm-gray hover:text-espresso active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:outline-none rounded-full"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <div className="relative sm:ml-auto">
                <select
                  value={sortBy === 'recommended' ? '' : sortBy}
                  onChange={e => { setSortBy(e.target.value === '' ? 'recommended' : e.target.value as typeof sortBy); setPage(1); }}
                  aria-label="Ordenar productos"
                  className={`w-full sm:w-auto appearance-none rounded-full border border-warm-gray/30 bg-white py-2.5 pl-5 pr-10 text-xs sm:text-sm font-normal normal-case tracking-normal transition-colors focus:border-dusty-pink focus:outline-none focus:ring-2 focus:ring-dusty-pink/30 ${sortBy === 'recommended' ? 'text-warm-gray' : 'text-espresso'}`}
                >
                  <option value="" disabled hidden>Ordenar por</option>
                  <option value="price_asc" className="text-espresso">Precio: menor a mayor</option>
                  <option value="price_desc" className="text-espresso">Precio: mayor a menor</option>
                  <option value="name_asc" className="text-espresso">Nombre: A-Z</option>
                </select>
                <ChevronDown size={15} className="absolute right-4 top-1/2 -translate-y-1/2 text-warm-gray pointer-events-none" aria-hidden="true" />
              </div>
            </div>
          )}

          <div ref={gridRef}>
            <div ref={reveal.ref} data-motion-section className="motion-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 mt-8 sm:mt-12">
              {isLoading && Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="card-product animate-pulse">
                  <div className="aspect-[4/3] bg-blush" />
                  <div className="p-6 space-y-3">
                    <div className="h-3 bg-blush rounded w-1/3" />
                    <div className="h-5 bg-blush rounded w-2/3" />
                    <div className="h-4 bg-blush rounded w-1/4" />
                  </div>
                </div>
              ))}
              {paginatedProducts?.map((p, i) => {
                const card = <ProductCard product={p} priority={i < 4} index={reveal.isVisible ? i : -1} variants={getVariants(p.id)} categories={dbCategories} activePromotions={promosMap} />;
                const focusCls = "group h-full rounded-2xl focus-visible:ring-2 focus-visible:ring-dusty-pink focus-visible:ring-offset-2 focus-visible:outline-none";
                // Real link when the product has a slug (crawlable, opens in new tab); modal fallback otherwise.
                if (p.slug) {
                  return (
                    <Link key={p.id} to={`/catalogo/${encodeURIComponent(p.slug)}`} aria-label={`Ver más de ${p.name}`} className={`block ${focusCls}`}>
                      {card}
                    </Link>
                  );
                }
                return (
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
                    className={`cursor-pointer ${focusCls}`}
                  >
                    {card}
                  </div>
                );
              })}
            </div>

            {!isLoading && totalPages > 1 && (
              <nav aria-label="Paginación del catálogo" className="flex items-center justify-center gap-2 mt-10">
                <button
                  onClick={() => goToPage(page - 1)}
                  disabled={page === 1}
                  aria-label="Página anterior"
                  className={`w-11 h-11 rounded-full flex items-center justify-center transition-all ${page === 1 ? 'border border-dusty-pink/40 text-dusty-pink-deep/40 cursor-not-allowed' : 'border border-dusty-pink-deep text-dusty-pink-deep hover:bg-dusty-pink-deep hover:text-white active:scale-95'}`}
                >
                  <ChevronLeft size={18} />
                </button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                  <button
                    key={p}
                    onClick={() => goToPage(p)}
                    aria-label={`Ir a la página ${p}`}
                    aria-current={p === page ? 'page' : undefined}
                    className={`w-11 h-11 rounded-full text-sm font-semibold transition-all active:scale-95 ${p === page ? 'bg-dusty-pink-deep text-white' : 'border border-dusty-pink-deep text-dusty-pink-deep hover:bg-dusty-pink-deep hover:text-white'}`}
                  >
                    {p}
                  </button>
                ))}
                <button
                  onClick={() => goToPage(page + 1)}
                  disabled={page === totalPages}
                  aria-label="Página siguiente"
                  className={`w-11 h-11 rounded-full flex items-center justify-center transition-all ${page === totalPages ? 'border border-dusty-pink/40 text-dusty-pink-deep/40 cursor-not-allowed' : 'border border-dusty-pink-deep text-dusty-pink-deep hover:bg-dusty-pink-deep hover:text-white active:scale-95'}`}
                >
                  <ChevronRight size={18} />
                </button>
              </nav>
            )}
          </div>

          {!isLoading && isError && (
            <div className="text-center py-20">
              <p className="text-warm-gray text-lg font-display font-bold text-espresso">Error al cargar los productos. Intentá de nuevo.</p>
              <button
                onClick={() => refetch()}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-dusty-pink-deep text-white px-6 py-2.5 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-espresso transition-all active:scale-95"
              >
                <RefreshCw size={16} /> Reintentar
              </button>
            </div>
          )}

          {!isLoading && !isError && (products?.length ?? 0) > 0 && (displayProducts?.length ?? 0) === 0 && (
            <div className="text-center py-20">
              <Search size={48} className="mx-auto text-warm-gray/30 mb-4" />
              <p className="text-warm-gray text-lg font-display font-bold text-espresso">No encontramos productos con ese nombre</p>
              <p className="text-warm-gray mt-2 text-sm">
                Probá con otra palabra o{' '}
                <button
                  onClick={() => { setSearch(''); setPage(1); }}
                  className="font-semibold text-dusty-pink-deep underline underline-offset-2 hover:text-mauve transition-colors"
                >
                  ver todos los productos
                </button>
                .
              </p>
            </div>
          )}

          {!isLoading && !isError && products?.length === 0 && (
            <div className="text-center py-20">
              <ShoppingBag size={48} className="mx-auto text-warm-gray/30 mb-4" />
              <p className="text-warm-gray text-lg font-display font-bold text-espresso">No hay productos en esta categoría todavía</p>
              <p className="text-warm-gray mt-2 text-sm">Próximamente agregaremos más opciones. ¡Seguinos en Instagram!</p>
            </div>
          )}
        </div>
      </div>

      {selectedProduct && (
        <ProductDetailModal product={selectedProduct} variants={getVariants(selectedProduct.id)} onClose={() => setSelectedProduct(null)} />
      )}
    </section>
  );
}
