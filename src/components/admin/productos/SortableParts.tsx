import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Tables } from '@/integrations/supabase/types';

export function PositionInput({ name, position, total, disabled, onConfirm }: {
  name: string; position: number; total: number; disabled: boolean; onConfirm: (position: number) => void;
}) {
  return (
    <input
      key={position}
      type="text"
      inputMode="numeric"
      aria-label={`Posición de ${name}`}
      title={`Posición (1–${total})`}
      defaultValue={position}
      disabled={disabled}
      className="w-14 shrink-0 rounded-lg border border-warm-gray/30 bg-background text-center text-sm text-espresso focus:outline-none focus:ring-2 focus:ring-dusty-pink/30 disabled:opacity-50"
      onPointerDown={e => e.stopPropagation()}
      onChange={e => {
        if (!/^-?\d*$/.test(e.target.value)) e.target.value = String(position);
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { e.currentTarget.value = String(position); e.currentTarget.blur(); }
      }}
      onBlur={e => {
        const raw = e.currentTarget.value.trim();
        const value = Number(raw);
        e.currentTarget.value = String(position);
        if (!raw || !Number.isFinite(value) || !Number.isInteger(value) || total < 1) return;
        const next = Math.max(1, Math.min(total, value));
        if (next !== position) onConfirm(next);
      }}
    />
  );
}

export function CompactSortableProduct({ product, position, total, disabled, onConfirm }: {
  product: Tables<'products'>; position: number; total: number; disabled: boolean; onConfirm: (position: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: product.id, disabled });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`relative flex items-center gap-3 border-b border-warm-gray/20 bg-background py-2 ${isDragging ? 'z-10 opacity-60' : ''}`}>
      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 touch-none cursor-grab text-warm-gray"
        disabled={disabled} aria-label={`Arrastrar ${product.name}`} title="Arrastrar para reordenar" {...attributes} {...listeners}>
        <GripVertical />
      </Button>
      <img src={product.image_url || '/placeholder.svg'} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" loading="lazy" />
      <span className="min-w-0 flex-1 break-words text-sm text-espresso">{product.name}</span>
      <PositionInput name={product.name} position={position} total={total} disabled={disabled} onConfirm={onConfirm} />
    </div>
  );
}

export function SortableRow({ id, className, children }: { id: string; className?: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <tr
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : undefined, position: 'relative', zIndex: isDragging ? 10 : undefined }}
      className={`${className ?? ''} cursor-grab`}
      {...attributes}
      {...listeners}
    >
      {children}
    </tr>
  );
}

