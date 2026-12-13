import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import PromoDraftsModal from '@/components/admin/PromoDraftsModal';
import { Plus, Pencil, Trash2, Search, X, RefreshCw, Download, AlertTriangle, Settings2, MoreVertical, ArrowUp, ArrowDown, CalendarClock, Copy, GripVertical, ArrowUpDown } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { formatPrice } from '@/lib/formatPrice';
import { useCategories, buildCategoryLabels } from '@/hooks/useCategories';
import CategoryManagerModal from '@/components/admin/CategoryManagerModal';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { Tables, TablesUpdate } from '@/integrations/supabase/types';
import { PRODUCT_STATUS_VALUES, PRODUCT_STATUS_LABELS, PRODUCT_STATUS_BEHAVIOR, getProductStatus, type ProductStatus } from '@/lib/productStatus';
import { useDebounce } from '@/hooks/useDebounce';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ProductPriceHistory } from '@/components/admin/PriceHistoryModal';
import { CompactSortableProduct, PositionInput, SortableRow } from '@/components/admin/productos/SortableParts';
import {
  sortByField, emptyForm, isoToLocalInput, localInputToIso, formatScheduleAR,
  type VariantForm, type ProductFormData,
} from '@/components/admin/productos/helpers';

const PAGE_SIZE = 10;

export default function AdminProductos() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [categoryFilter, setCategoryFilter] = useState('todos');
  const [editing, setEditing] = useState<Tables<'products'> | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ProductFormData>(emptyForm);
  const [uploading, setUploading] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const [showReorder, setShowReorder] = useState(false);
  const [showPromoDrafts, setShowPromoDrafts] = useState(false);
  const [lastSyncStatus, setLastSyncStatus] = useState<'idle' | 'ok' | 'error'>('idle');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategoryOpen, setBulkCategoryOpen] = useState(false);
  const [bulkCategoryValue, setBulkCategoryValue] = useState('');
  const [bulkConfirm, setBulkConfirm] = useState<{ label: string; count: number; run: () => void } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const { data: promoDraftCount } = useQuery({
    queryKey: ['promo-draft-count'],
    queryFn: async () => {
      const { count, error } = await supabase.from('promotions').select('*', { count: 'exact', head: true }).eq('status', 'draft') as any;
      if (error) return 0;
      return count || 0;
    },
  });

  const { data: categories = [] } = useCategories();
  const categoryLabels = buildCategoryLabels(categories);

  // Build "Todos" + all categories for admin filter
  const allFilterOptions = [{ value: 'todos', label: 'Todos' }, ...categories.map(c => ({ value: c.value, label: c.label }))];

  const { data: products, isLoading } = useQuery({
    queryKey: ['admin-products'],
    queryFn: async () => {
      const { data, error } = await supabase.from('products').select('*').order('category').order('sort_order', { ascending: true }).order('created_at', { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  const { data: allVariants } = useQuery({
    queryKey: ['admin-variants'],
    queryFn: async () => {
      const { data, error } = await supabase.from('product_variants').select('*').order('sort_order');
      if (error) throw error;
      return data as any[];
    },
  });

  const { data: activePromoMap } = useQuery({
    queryKey: ['admin-products-active-promos'],
    queryFn: async () => {
      const nowIso = new Date().toISOString();
      const { data: promos, error } = await supabase
        .from('promotions')
        .select('id, discount_type, discount_value, start_date, end_date')
        .eq('is_active', true)
        .or(`start_date.is.null,start_date.lte.${nowIso}`)
        .or(`end_date.is.null,end_date.gte.${nowIso}`);
      if (error) throw error;
      if (!promos || promos.length === 0) return {} as Record<string, { discount_type: string; discount_value: number }>;
      const { data: links } = await supabase
        .from('promotion_products')
        .select('promotion_id, product_id')
        .in('promotion_id', promos.map(p => p.id));
      const byPromo = new Map(promos.map(p => [p.id, p]));
      const map: Record<string, { discount_type: string; discount_value: number }> = {};
      (links || []).forEach((l: any) => {
        const promo = byPromo.get(l.promotion_id);
        if (!promo) return;
        const existing = map[l.product_id];
        const value = Number(promo.discount_value ?? 0);
        if (!existing) {
          map[l.product_id] = { discount_type: promo.discount_type, discount_value: value };
        } else if (promo.discount_type === existing.discount_type && value > existing.discount_value) {
          map[l.product_id] = { discount_type: promo.discount_type, discount_value: value };
        }
      });
      return map;
    },
  });

  const getVariants = (pid: string) => allVariants?.filter((v: any) => v.product_id === pid) || [];

  // Product count by category for the category manager
  const productCountByCategory: Record<string, number> = {};
  products?.forEach(p => {
    productCountByCategory[p.category] = (productCountByCategory[p.category] || 0) + 1;
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const hasVariants = form.variants.length > 0;
      const minVariantPrice = hasVariants ? Math.min(...form.variants.map(v => parseFloat(v.price))) : parseFloat(form.price);

      const payload = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        price: hasVariants ? minVariantPrice : parseFloat(form.price),
        category: form.category,
        featured: form.featured,
        image_url: form.image_url || null,
        status: form.status,
        urgency_message: form.urgency_message.trim() || null,
        visible_from: localInputToIso(form.visible_from),
        visible_until: localInputToIso(form.visible_until),
        is_customizable: form.is_customizable,
      } as any;

      let productId: string;
      if (editing) {
        const { error } = await supabase.from('products').update(payload).eq('id', editing.id);
        if (error) throw error;
        productId = editing.id;
        await supabase.from('product_variants').delete().eq('product_id', productId);
      } else {
        const { data, error } = await supabase.from('products').insert(payload).select('id').single();
        if (error) throw error;
        productId = data.id;
      }

      if (form.variants.length > 0) {
        const variantRows = form.variants.map((v, i) => ({
          product_id: productId,
          label: v.label.trim(),
          price: parseFloat(v.price),
          sort_order: v.sort_order ?? i,
        }));
        const { error } = await supabase.from('product_variants').insert(variantRows);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(editing ? 'Producto actualizado' : 'Producto creado');
      qc.invalidateQueries({ queryKey: ['admin-products'] });
      qc.invalidateQueries({ queryKey: ['admin-variants'] });
      closeForm();
    },
    onError: (err: any) => { console.error('Save mutation error:', err); toast.error(`Error al guardar: ${err?.message || 'Error desconocido'}`); },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('products').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Producto eliminado');
      qc.invalidateQueries({ queryKey: ['admin-products'] });
      setDeleteConfirm(null);
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, field, value }: { id: string; field: 'featured' | 'active'; value: boolean }) => {
      const { error } = await supabase.from('products').update({ [field]: value } as any).eq('id', id);
      if (error) throw error;
    },
    onSuccess: (_, vars) => {
      toast.success(`${vars.field === 'featured' ? 'Destacado' : 'Estado'} actualizado`);
      qc.invalidateQueries({ queryKey: ['admin-products'] });
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async ({ ids, field }: { ids: string[]; field: 'sort_order' | 'global_sort_order' }) => {
      // Renumber the full list of the active view (10, 20, 30...) on the given field only
      const results = await Promise.all(ids.map((id, i) =>
        supabase.from('products').update({ [field]: (i + 1) * 10 } as any).eq('id', id)
      ));
      const failed = results.find(r => r.error);
      if (failed?.error) throw failed.error;
    },
    onSuccess: async (_, { ids, field }) => {
      const positions = new Map(ids.map((id, i) => [id, (i + 1) * 10]));
      qc.setQueryData<Tables<'products'>[]>(['admin-products'], current => current?.map(product => {
        const order = positions.get(product.id);
        return order === undefined ? product : { ...product, [field]: order };
      }));
      await qc.invalidateQueries({ queryKey: ['admin-products'] });
    },
    onError: (err: any) => toast.error(`Error al reordenar: ${err?.message || 'Error desconocido'}`),
  });

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast.error('Máximo 5MB'); return; }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { toast.error('Solo JPG, PNG o WebP'); return; }
    setUploading(true);
    const { resizeImageBeforeUpload } = await import('@/lib/imageUtils');
    const optimizedFile = await resizeImageBeforeUpload(file, 1200);
    const ext = optimizedFile.name.split('.').pop();
    const path = `${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from('product-images').upload(path, optimizedFile);
    if (error) { console.error('Image upload error:', error); toast.error(`Error al subir imagen: ${error.message}`); setUploading(false); return; }
    const { uploadImageVariants } = await import('@/lib/imageVariants');
    await uploadImageVariants('product-images', path, optimizedFile);
    const { data: urlData } = supabase.storage.from('product-images').getPublicUrl(path);
    setForm(p => ({ ...p, image_url: urlData.publicUrl }));
    setUploading(false);
  };

  const openEdit = (p: Tables<'products'>) => {
    const existingVariants = getVariants(p.id).map((v: any) => ({
      id: v.id,
      label: v.label,
      price: String(v.price),
      sort_order: v.sort_order,
    }));
    setEditing(p);
    setForm({
      name: p.name,
      description: p.description || '',
      price: String(p.price),
      category: p.category,
      featured: p.featured ?? false,
      image_url: p.image_url || '',
      status: getProductStatus(p as any),
      urgency_message: (p as any).urgency_message || '',
      visible_from: isoToLocalInput((p as any).visible_from),
      visible_until: isoToLocalInput((p as any).visible_until),
      is_customizable: (p as any).is_customizable ?? false,
      variants: existingVariants,
    });
    setShowForm(true);
  };

  const openNew = () => { setEditing(null); setForm({ ...emptyForm, category: categories[0]?.value || 'tortas' }); setShowForm(true); };
  const closeForm = () => { setShowForm(false); setEditing(null); setForm(emptyForm); };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Completá el nombre'); return; }
    if (form.variants.length === 0 && !form.price) { toast.error('Completá el precio'); return; }
    if (form.variants.some(v => !v.label.trim() || !v.price)) { toast.error('Completá todas las variantes'); return; }
    saveMutation.mutate();
  };

  const addVariant = () => {
    setForm(p => ({ ...p, variants: [...p.variants, { label: '', price: '', sort_order: p.variants.length }] }));
  };
  const removeVariant = (idx: number) => {
    setForm(p => ({ ...p, variants: p.variants.filter((_, i) => i !== idx) }));
  };
  const updateVariant = (idx: number, field: keyof VariantForm, value: string | number) => {
    setForm(p => ({
      ...p,
      variants: p.variants.map((v, i) => i === idx ? { ...v, [field]: value } : v),
    }));
  };

  const filtered = products ? sortByField<Tables<'products'>>(products.filter(p => {
    const matchSearch = p.name.toLowerCase().includes(debouncedSearch.toLowerCase());
    const matchCat = categoryFilter === 'todos' || p.category === categoryFilter;
    return matchSearch && matchCat;
  }), categoryFilter === 'todos' ? 'global_sort_order' : 'sort_order') : undefined;
  const activeCount = products?.filter(p => p.active).length ?? 0;
  const inactiveCount = (products?.length ?? 0) - activeCount;
  const totalPages = Math.ceil((filtered?.length || 0) / PAGE_SIZE);
  const paginated = filtered?.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  // ---- Bulk actions ----
  const visibleIds = useMemo(() => (paginated || []).map(p => p.id), [paginated]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selectedIds.has(id));
  const someVisibleSelected = visibleIds.some(id => selectedIds.has(id));
  const toggleRow = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleAllVisible = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleIds.forEach(id => next.delete(id));
      else visibleIds.forEach(id => next.add(id));
      return next;
    });
  };
  const clearSelection = () => setSelectedIds(new Set());

  const runBulkUpdate = async (patch: TablesUpdate<'products'>, successMsg: string) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      const { error } = await supabase.from('products').update(patch).in('id', ids);
      if (error) throw error;
      toast.success(successMsg);
      clearSelection();
      qc.invalidateQueries({ queryKey: ['admin-products'] });
    } catch (e: any) {
      toast.error(e.message || 'Error al actualizar');
    } finally {
      setBulkBusy(false);
    }
  };

  const requestBulk = (label: string, run: () => void) => {
    const count = selectedIds.size;
    if (count > 5) setBulkConfirm({ label, count, run });
    else run();
  };

  const handleBulkActivate = () => requestBulk('activar', () => runBulkUpdate({ active: true }, 'Productos activados'));
  const handleBulkDeactivate = () => requestBulk('desactivar', () => runBulkUpdate({ active: false }, 'Productos desactivados'));
  const handleBulkChangeCategory = () => {
    if (!bulkCategoryValue) { toast.error('Elegí una categoría'); return; }
    const value = bulkCategoryValue;
    const run = () => {
      runBulkUpdate({ category: value }, 'Categoría actualizada');
      setBulkCategoryOpen(false);
      setBulkCategoryValue('');
    };
    requestBulk('cambiar categoría', run);
  };

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    products?.forEach(p => {
      const key = p.name.trim().toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return new Set(Array.from(counts.entries()).filter(([, n]) => n > 1).map(([k]) => k));
  }, [products]);

  // For each category, products sorted by sort_order (used to compute up/down neighbors).
  const categorySortedProducts = useMemo(() => {
    const map = new Map<string, Tables<'products'>[]>();
    products?.forEach(p => {
      const arr = map.get(p.category) || [];
      arr.push(p);
      map.set(p.category, arr);
    });
    map.forEach((arr) => {
      arr.sort((a: any, b: any) => {
        const sa = a.sort_order ?? 0;
        const sb = b.sort_order ?? 0;
        if (sa !== sb) return sa - sb;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });
    });
    return map;
  }, [products]);

  // List used for reordering in the active view: whole catalog (global_sort_order) for "Todos",
  // otherwise the products of the selected category (sort_order).
  const viewList = useMemo(() => {
    if (categoryFilter === 'todos') return sortByField(products || [], 'global_sort_order');
    return categorySortedProducts.get(categoryFilter) || [];
  }, [products, categoryFilter, categorySortedProducts]);

  const getCategoryNeighbor = (p: Tables<'products'>, dir: -1 | 1): Tables<'products'> | null => {
    const list = categoryFilter === 'todos' ? viewList : (categorySortedProducts.get(p.category) || []);
    const idx = list.findIndex(x => x.id === p.id);
    if (idx === -1) return null;
    const j = idx + dir;
    if (j < 0 || j >= list.length) return null;
    return list[j];
  };

  const persistOrder = (ids: string[]) => {
    if (reorderMutation.isPending) return;
    reorderMutation.mutate({ ids, field: categoryFilter === 'todos' ? 'global_sort_order' : 'sort_order' });
  };

  const positionById = new Map(viewList.map((product, index) => [product.id, index + 1]));
  const handlePosition = (id: string, position: number) => {
    const ids = viewList.map(product => product.id);
    const from = ids.indexOf(id);
    if (from < 0 || ids.length === 0 || !Number.isInteger(position)) return;
    const to = Math.max(0, Math.min(ids.length - 1, position - 1));
    if (from !== to) persistOrder(arrayMove(ids, from, to));
  };

  const handleMove = (p: Tables<'products'>, dir: -1 | 1) => {
    const ids = viewList.map(x => x.id);
    const from = ids.indexOf(p.id);
    const to = from + dir;
    if (from === -1 || to < 0 || to >= ids.length) return;
    persistOrder(arrayMove(ids, from, to));
  };

  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = viewList.map(x => x.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    persistOrder(arrayMove(ids, from, to));
  };

  const exportProductsCSV = () => {
    if (!filtered?.length) return;
    const headers = ['Nombre', 'ID', 'Categoría', 'Precio', 'Activo', 'Destacado', 'Variantes'];
    const rows = filtered.map(p => {
      const vars = getVariants(p.id);
      return [p.name, p.id, categoryLabels[p.category] || p.category, p.price, p.active ? 'Sí' : 'No', p.featured ? 'Sí' : 'No', vars.map((v: any) => `${v.label}: $${v.price}`).join('; ')];
    });
    const csv = [headers, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `productos_${new Date().toISOString().split('T')[0]}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const inputClass = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30';

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:flex-wrap items-start sm:items-center justify-between gap-4 mb-6">
        <h2 className="font-display text-2xl font-bold text-espresso">Productos</h2>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={async () => {
            try {
              const { openPriceSyncModal } = await import('@/components/admin/PriceSyncModal');
              openPriceSyncModal(() => {
                setLastSyncStatus('ok');
                return qc.invalidateQueries({ queryKey: ['admin-products'] });
              });
            } catch {
              setLastSyncStatus('error');
              toast.error('No pude abrir la vista previa. Intentá nuevamente.');
            }
          }} disabled={syncing} className="flex items-center gap-2 rounded-full border border-espresso text-espresso px-4 py-2 text-sm font-semibold hover:bg-espresso/10 transition-colors disabled:opacity-50">
            <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} /> Sincronizar precios
          </button>
          <button onClick={() => setShowCategoryManager(true)} className="flex items-center gap-2 rounded-full border border-espresso text-espresso px-4 py-2 text-sm font-semibold hover:bg-espresso/10 transition-colors">
            <Settings2 size={16} /> Categorías
          </button>
          <Button variant="outline" onClick={() => setShowReorder(true)} disabled={isLoading || viewList.length === 0}
            className="h-auto rounded-full border-espresso bg-transparent px-4 py-2 text-sm font-semibold text-espresso hover:bg-espresso/10 hover:text-espresso">
            <ArrowUpDown size={16} /> Reordenar
          </Button>
          {(promoDraftCount ?? 0) > 0 && (
            <button onClick={() => setShowPromoDrafts(true)} className="flex items-center gap-2 rounded-full border border-espresso text-espresso px-4 py-2 text-sm font-semibold hover:bg-espresso/10 transition-colors">
              📋 Borradores de promos ({promoDraftCount})
            </button>
          )}
          <button onClick={openNew} className="flex items-center gap-2 rounded-full bg-dusty-pink text-white px-5 py-2 text-sm font-semibold hover:bg-mauve transition-all active:scale-95">
            <Plus size={16} /> Agregar Producto
          </button>
        </div>
      </div>

      <div className="relative mb-6">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-warm-gray" />
        <input placeholder="Buscar productos..." value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} className="w-full sm:w-80 rounded-lg border border-gray-200 bg-white !pl-10 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30" />
      </div>

      {/* Category filter pills */}
      <div className="flex gap-2 mb-3 flex-wrap">
        {allFilterOptions.map(c => (
          <button key={c.value} onClick={() => { setCategoryFilter(c.value); setPage(0); }}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${categoryFilter === c.value ? 'bg-espresso text-white' : 'bg-cream text-warm-gray hover:bg-blush'}`}>
            {c.label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between mb-4">
        <p className="text-xs text-warm-gray">{filtered?.length ?? 0} productos</p>
        <button onClick={exportProductsCSV} className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-xs text-warm-gray hover:bg-cream/50 transition-colors">
          <Download size={13} /> Exportar CSV
        </button>
      </div>

      {(() => {
        const lastSync = products?.reduce((latest, p) => {
          const sync = (p as any).last_price_sync;
          if (!sync) return latest;
          return !latest || new Date(sync) > new Date(latest) ? sync : latest;
        }, null as string | null);
        const statusDot =
          lastSyncStatus === 'ok' ? { color: 'bg-green-500', label: 'OK' }
          : lastSyncStatus === 'error' ? { color: 'bg-red-500', label: 'Error' }
          : { color: 'bg-gray-300', label: 'Sin datos' };
        const isStale = lastSync
          ? (Date.now() - new Date(lastSync).getTime()) > 3 * 24 * 60 * 60 * 1000
          : false;
        if (!lastSync) {
          return (
            <div className="mb-4 flex items-center gap-2 text-xs text-warm-gray">
              <span className={`w-2 h-2 rounded-full ${statusDot.color}`} />
              <span>{statusDot.label}</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-xs text-espresso" onClick={() => { void import('@/components/admin/PriceHistoryModal').then(({ openPriceHistoryModal }) => openPriceHistoryModal(async () => { await qc.invalidateQueries({ queryKey: ['admin-products'] }); await qc.invalidateQueries({ queryKey: ['product-price-history'] }); })).catch(() => toast.error('No pude abrir el historial.')); }}>Ver historial de precios</Button>
            </div>
          );
        }
        return (
          <div className="mb-4">
            <p className="text-xs text-warm-gray flex items-center gap-2">
              <span>Última sincronización: {new Date(lastSync).toLocaleString('es-AR')}</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-xs text-espresso" onClick={() => { void import('@/components/admin/PriceHistoryModal').then(({ openPriceHistoryModal }) => openPriceHistoryModal(async () => { await qc.invalidateQueries({ queryKey: ['admin-products'] }); await qc.invalidateQueries({ queryKey: ['product-price-history'] }); })).catch(() => toast.error('No pude abrir el historial.')); }}>Ver historial de precios</Button>
              <span className="inline-flex items-center gap-1">
                <span className={`w-2 h-2 rounded-full ${statusDot.color}`} />
                <span>{statusDot.label}</span>
              </span>
            </p>
            {isStale && (
              <p className="text-xs text-amber-600 mt-1">La última sincronización tiene más de 3 días.</p>
            )}
          </div>
        );
      })()}


      {isLoading ? (
        <p className="text-warm-gray">Cargando...</p>
      ) : (
        <>
          {selectedIds.size > 0 && (
            <div className="sticky top-2 z-30 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-dusty-pink/40 bg-white/95 backdrop-blur px-3 py-2 shadow-sm">
              <span className="text-sm text-espresso font-semibold">{selectedIds.size} seleccionados</span>
              <div className="flex-1" />
              <button onClick={handleBulkActivate} disabled={bulkBusy} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-sage text-white hover:opacity-90 disabled:opacity-60">Activar</button>
              <button onClick={handleBulkDeactivate} disabled={bulkBusy} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-gray-500 text-white hover:opacity-90 disabled:opacity-60">Desactivar</button>
              <button onClick={() => setBulkCategoryOpen(true)} disabled={bulkBusy} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-espresso text-white hover:opacity-90 disabled:opacity-60">Cambiar categoría</button>
              <button onClick={clearSelection} disabled={bulkBusy} className="px-3 py-1.5 rounded-full text-xs font-semibold border border-gray-200 text-warm-gray hover:bg-gray-50 disabled:opacity-60">Limpiar selección</button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-b text-left text-warm-gray">
                  <th className="py-3 pr-3 w-8">
                    <input
                      type="checkbox"
                      aria-label="Seleccionar todos"
                      checked={allVisibleSelected}
                      ref={el => { if (el) el.indeterminate = !allVisibleSelected && someVisibleSelected; }}
                      onChange={toggleAllVisible}
                      className="rounded"
                    />
                  </th>
                  <th className="py-3 pr-4">Imagen</th>
                  <th className="py-3 pr-4">Nombre</th>
                  <th className="py-3 pr-4 hidden md:table-cell">Categoría</th>
                  <th className="py-3 pr-4">Precio</th>
                  <th className="py-3 pr-4 hidden sm:table-cell">Destacado</th>
                  <th className="py-3 pr-4 hidden sm:table-cell">Activo</th>
                  <th className="py-3">Acciones</th>
                </tr>
              </thead>
              <DndContext sensors={dndSensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <tbody>
                <SortableContext items={visibleIds} strategy={verticalListSortingStrategy}>
                {paginated?.map((p, i) => {
                  const vars = getVariants(p.id);
                  return (
                    <SortableRow key={p.id} id={p.id} className={`border-b ${i % 2 === 0 ? 'bg-white' : 'bg-cream/50'} ${selectedIds.has(p.id) ? 'bg-blush/40' : ''}`}>
                      <td className="py-3 pr-3 w-8">
                        <input
                          type="checkbox"
                          aria-label={`Seleccionar ${p.name}`}
                          checked={selectedIds.has(p.id)}
                          onChange={() => toggleRow(p.id)}
                          className="rounded"
                        />
                      </td>
                      <td className="py-3 pr-4">
                        <img src={p.image_url || 'https://images.unsplash.com/photo-1486427944544-d2c246c4df4f?w=48&h=48&fit=crop'} alt="" className="w-12 h-12 rounded-lg object-cover" loading="lazy" />
                      </td>
                      <td className="py-3 pr-4 font-medium text-espresso">
                        <span className="flex items-center gap-1.5 flex-wrap">
                          {p.name}
                          {(() => {
                            const st = getProductStatus(p as any);
                            return (
                              <span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${PRODUCT_STATUS_BEHAVIOR[st].adminChipClasses}`}>
                                {PRODUCT_STATUS_LABELS[st]}
                              </span>
                            );
                          })()}
                          {((p as any).visible_from || (p as any).visible_until) && (
                            <span
                              title={`Visible: ${formatScheduleAR((p as any).visible_from)} → ${formatScheduleAR((p as any).visible_until)}`}
                              className="inline-flex items-center text-blue-600"
                            >
                              <CalendarClock size={13} />
                            </span>
                          )}
                          {duplicateNames.has(p.name.trim().toLowerCase()) && (
                            <span title="Hay otro producto con el mismo nombre"><AlertTriangle size={13} className="text-amber-500" /></span>
                          )}
                          {(!p.description || !p.description.trim()) && <span title="Sin descripción"><AlertTriangle size={13} className="text-amber-500" /></span>}
                          {activePromoMap?.[p.id] && (
                            <span
                              title="Producto con promoción activa"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#C4A265]/15 text-[#8B6F33] border border-[#C4A265]/30"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-[#C4A265]" />
                              {activePromoMap[p.id].discount_type === 'percentage'
                                ? `-${activePromoMap[p.id].discount_value}%`
                                : 'En oferta'}
                            </span>
                          )}
                        </span>
                        {vars.length > 0 && <span className="text-xs text-warm-gray block">{vars.length} variantes</span>}
                        <span className="flex items-center gap-1 text-xs text-warm-gray">
                          <span title={p.id} className="font-mono">ID: {p.id.slice(0, 8)}…</span>
                          <button
                            type="button"
                            title="Copiar ID completo"
                            aria-label="Copiar ID completo"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(p.id)
                                .then(() => toast.success('ID copiado'))
                                .catch(() => toast.error('No se pudo copiar el ID'));
                            }}
                            className="p-0.5 rounded hover:bg-gray-100 text-warm-gray hover:text-espresso transition-colors"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                        </span>
                      </td>

                      <td className="py-3 pr-4 hidden md:table-cell text-warm-gray">{categoryLabels[p.category] || p.category}</td>
                      <td className="py-3 pr-4 text-espresso">
                        {vars.length > 0 ? `Desde ${formatPrice(p.price)}` : formatPrice(p.price)}
                      </td>
                      <td className="py-3 pr-4 hidden sm:table-cell">
                        <button onClick={() => toggleMutation.mutate({ id: p.id, field: 'featured', value: !p.featured })} className={`w-10 h-5 rounded-full transition-colors ${p.featured ? 'bg-dusty-pink' : 'bg-gray-200'} relative`}>
                          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${p.featured ? 'left-5' : 'left-0.5'}`} />
                        </button>
                      </td>
                      <td className="py-3 pr-4 hidden sm:table-cell">
                        <button onClick={() => toggleMutation.mutate({ id: p.id, field: 'active', value: !p.active })} className={`w-10 h-5 rounded-full transition-colors ${p.active ? 'bg-sage' : 'bg-gray-200'} relative`}>
                          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${p.active ? 'left-5' : 'left-0.5'}`} />
                        </button>
                      </td>
                      <td className="py-3">
                        <div className="flex items-center gap-1">
                          <PositionInput name={p.name} position={positionById.get(p.id) ?? 1} total={viewList.length}
                            disabled={reorderMutation.isPending} onConfirm={position => handlePosition(p.id, position)} />
                          {(() => {
                            const canUp = !!getCategoryNeighbor(p, -1);
                            const canDown = !!getCategoryNeighbor(p, 1);
                            return (
                              <>
                                <button onClick={() => handleMove(p, -1)} disabled={!canUp || reorderMutation.isPending} aria-label="Mover hacia arriba" className={`p-1.5 rounded-lg transition-colors ${canUp ? 'text-warm-gray hover:bg-blush hover:text-espresso' : 'text-warm-gray/30 cursor-not-allowed'}`}><ArrowUp size={15} /></button>
                                <button onClick={() => handleMove(p, 1)} disabled={!canDown || reorderMutation.isPending} aria-label="Mover hacia abajo" className={`p-1.5 rounded-lg transition-colors ${canDown ? 'text-warm-gray hover:bg-blush hover:text-espresso' : 'text-warm-gray/30 cursor-not-allowed'}`}><ArrowDown size={15} /></button>
                              </>
                            );
                          })()}
                          <button aria-label="Editar" onClick={() => openEdit(p)} className="p-1.5 rounded-lg hover:bg-blush transition-colors text-warm-gray hover:text-espresso"><Pencil size={15} /></button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button aria-label="Más acciones" className="p-1.5 rounded-lg hover:bg-blush transition-colors text-warm-gray hover:text-espresso"><MoreVertical size={15} /></button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => setDeleteConfirm(p.id)} className="text-red-600 focus:text-red-600">
                                <Trash2 size={14} className="mr-2" /> Eliminar
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </SortableRow>
                  );
                })}
                </SortableContext>
              </tbody>
              </DndContext>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 mt-6">
              {Array.from({ length: totalPages }, (_, i) => (
                <button key={i} onClick={() => setPage(i)} className={`w-8 h-8 rounded-full text-sm font-semibold transition-colors ${page === i ? 'bg-dusty-pink text-white' : 'text-warm-gray hover:bg-blush'}`}>{i + 1}</button>
              ))}
            </div>
          )}
        </>
      )}

      <Dialog open={showReorder} onOpenChange={setShowReorder}>
        <DialogContent aria-describedby={undefined} className="admin-scope admin-modal flex max-h-[85vh] w-[calc(100%-2rem)] max-w-lg flex-col rounded-lg bg-background">
          <DialogTitle className="admin-modal-title shrink-0 pr-8 font-display font-bold text-espresso">
            Reordenar · {categoryFilter === 'todos' ? 'Todos' : (categoryLabels[categoryFilter] || categoryFilter)}
          </DialogTitle>
          <DndContext sensors={dndSensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-busy={reorderMutation.isPending}>
              <SortableContext items={viewList.map(product => product.id)} strategy={verticalListSortingStrategy}>
                {viewList.map((product, index) => (
                  <CompactSortableProduct key={product.id} product={product} position={index + 1} total={viewList.length}
                    disabled={reorderMutation.isPending} onConfirm={position => handlePosition(product.id, position)} />
                ))}
              </SortableContext>
            </div>
          </DndContext>
        </DialogContent>
      </Dialog>

      {/* Bulk change category */}
      {bulkCategoryOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-espresso/40 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full mx-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-espresso">Cambiar categoría</h3>
            <p className="text-sm text-warm-gray mt-2">Aplicar a {selectedIds.size} productos seleccionados.</p>
            <select
              value={bulkCategoryValue}
              onChange={e => setBulkCategoryValue(e.target.value)}
              className="mt-4 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink"
            >
              <option value="">Elegí una categoría…</option>
              {categories.map(c => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
            <div className="flex gap-3 mt-6">
              <button onClick={() => { setBulkCategoryOpen(false); setBulkCategoryValue(''); }} className="flex-1 rounded-full border border-gray-200 py-2 text-sm font-semibold hover:bg-gray-50 transition-colors active:scale-95">Cancelar</button>
              <button onClick={handleBulkChangeCategory} disabled={bulkBusy || !bulkCategoryValue} className="flex-1 rounded-full bg-espresso text-white py-2 text-sm font-semibold hover:opacity-90 transition-all active:scale-95 disabled:opacity-60">Aplicar</button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk >5 confirmation */}
      {bulkConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-espresso/40 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full mx-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-espresso">¿Aplicar a {bulkConfirm.count} productos?</h3>
            <p className="text-sm text-warm-gray mt-2">Esta acción modificará {bulkConfirm.count} productos.</p>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setBulkConfirm(null)} className="flex-1 rounded-full border border-gray-200 py-2 text-sm font-semibold hover:bg-gray-50 transition-colors active:scale-95">Cancelar</button>
              <button
                onClick={() => { const r = bulkConfirm.run; setBulkConfirm(null); r(); }}
                disabled={bulkBusy}
                className="flex-1 rounded-full bg-dusty-pink text-white py-2 text-sm font-semibold hover:bg-mauve transition-all active:scale-95 disabled:opacity-60"
              >Aplicar</button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirmation */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-espresso/40 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full mx-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-espresso">¿Eliminar este producto?</h3>
            <p className="text-sm text-warm-gray mt-2">Esta acción no se puede deshacer. El producto se eliminará del catálogo.</p>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setDeleteConfirm(null)} className="flex-1 rounded-full border border-gray-200 py-2 text-sm font-semibold hover:bg-gray-50 transition-colors active:scale-95">Cancelar</button>
              <button onClick={() => deleteMutation.mutate(deleteConfirm)} className="flex-1 rounded-full bg-red-500 text-white py-2 text-sm font-semibold hover:bg-red-600 transition-colors active:scale-95">Eliminar</button>
            </div>
          </div>
        </div>
      )}

      {/* Form modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-espresso/40 backdrop-blur-sm animate-fade-in p-4" onClick={closeForm}>
          <div className="admin-modal relative bg-white rounded-2xl max-w-lg w-full shadow-xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <button type="button" onClick={closeForm} aria-label="Cerrar" className="admin-modal-close">
              <X size={18} />
            </button>
            <h3 className="admin-modal-title font-display font-bold text-espresso pr-8">{editing ? 'Editar Producto' : 'Nuevo Producto'}</h3>
            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              <div>
                <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Nombre *</label>
                <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} className={inputClass} maxLength={200} />
              </div>
              <div>
                <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Descripción</label>
                <textarea value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} className={`${inputClass} min-h-[80px] resize-none`} maxLength={1000} />
              </div>
              {form.variants.length === 0 && (
                <div>
                  <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Precio (ARS) *</label>
                  <input type="number" min="0" step="1" value={form.price} onChange={e => setForm(p => ({ ...p, price: e.target.value }))} className={inputClass} />
                </div>
              )}
              <div>
                <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Categoría *</label>
                <select value={form.category} onChange={e => setForm(p => ({ ...p, category: e.target.value }))} className={inputClass}>
                  {categories.map(c => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Estado</label>
                <select
                  value={form.status}
                  onChange={e => setForm(p => ({ ...p, status: e.target.value as ProductStatus }))}
                  className={inputClass}
                >
                  {PRODUCT_STATUS_VALUES.map(s => (
                    <option key={s} value={s}>{PRODUCT_STATUS_LABELS[s]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Imagen</label>
                {form.image_url && <img src={form.image_url} alt="Preview" className="w-24 h-24 rounded-lg object-cover mt-2 mb-2" />}
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleImageUpload} className="text-sm" disabled={uploading} />
                {uploading && <p className="text-xs text-warm-gray mt-1">Subiendo...</p>}
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" id="featured" checked={form.featured} onChange={e => setForm(p => ({ ...p, featured: e.target.checked }))} className="rounded" />
                <label htmlFor="featured" className="text-sm text-espresso">Destacado en inicio</label>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <input type="checkbox" id="is_customizable" checked={form.is_customizable} onChange={e => setForm(p => ({ ...p, is_customizable: e.target.checked }))} className="rounded" />
                  <label htmlFor="is_customizable" className="text-sm text-espresso">Producto Personalizable</label>
                </div>
                <p className="text-xs text-warm-gray mt-1 ml-6">Marca esto si requiere presupuesto personalizado (no mostrará precio)</p>
              </div>

              <div>
                <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Mensaje de urgencia (opcional)</label>
                <input
                  type="text"
                  maxLength={80}
                  placeholder="Ej: Solo 3 disponibles este finde"
                  value={form.urgency_message}
                  onChange={e => setForm(p => ({ ...p, urgency_message: e.target.value }))}
                  className={inputClass}
                />
                <p className="text-[11px] text-warm-gray mt-1">Si lo dejás vacío, no se muestra nada.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Visible desde</label>
                  <input
                    type="datetime-local"
                    value={form.visible_from}
                    onChange={e => setForm(p => ({ ...p, visible_from: e.target.value }))}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Visible hasta</label>
                  <input
                    type="datetime-local"
                    value={form.visible_until}
                    onChange={e => setForm(p => ({ ...p, visible_until: e.target.value }))}
                    className={inputClass}
                  />
                </div>
              </div>
              <p className="text-[11px] text-warm-gray -mt-2">Dejá ambos vacíos para mostrar siempre.</p>




              {/* Variants section */}
              <div className="border-t border-gray-100 pt-4">
                <div className="flex items-center justify-between mb-3">
                  <label className="text-xs font-semibold text-warm-gray uppercase tracking-wider">Variantes de tamaño/precio</label>
                  <button type="button" onClick={addVariant} className="text-xs text-dusty-pink hover:text-mauve font-semibold flex items-center gap-1">
                    <Plus size={14} /> Agregar variante
                  </button>
                </div>
                {form.variants.length > 0 && (
                  <div className="space-y-2">
                    {form.variants.map((v, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          placeholder="Ej: Chica (6-8 porc.)"
                          value={v.label}
                          onChange={e => updateVariant(i, 'label', e.target.value)}
                          className="flex-1 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
                        />
                        <input
                          type="number"
                          placeholder="Precio"
                          min="0"
                          value={v.price}
                          onChange={e => updateVariant(i, 'price', e.target.value)}
                          className="w-28 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-dusty-pink/30"
                        />
                        <button aria-label="Quitar" type="button" onClick={() => removeVariant(i)} className="p-1 text-warm-gray hover:text-red-500 transition-colors">
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                    <p className="text-xs text-warm-gray">El precio del producto se calculará automáticamente como el mínimo de las variantes.</p>
                  </div>
                )}
              </div>

              {editing && <ProductPriceHistory key={editing.id} productId={editing.id} />}

              <div className="flex gap-3 mt-6">
                <button type="button" onClick={closeForm} className="flex-1 rounded-full border border-gray-200 py-2.5 text-sm font-semibold hover:bg-gray-50 transition-colors active:scale-95">Cancelar</button>
                <button type="submit" disabled={saveMutation.isPending} className="flex-1 rounded-full bg-dusty-pink text-white py-2.5 text-sm font-semibold hover:bg-mauve transition-all active:scale-95 disabled:opacity-60">
                  {saveMutation.isPending ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Category Manager Modal */}
      {showCategoryManager && (
        <CategoryManagerModal
          categories={categories}
          productCountByCategory={productCountByCategory}
          onClose={() => setShowCategoryManager(false)}
        />
      )}

      <PromoDraftsModal open={showPromoDrafts} onClose={() => setShowPromoDrafts(false)} />
    </div>
  );
}
