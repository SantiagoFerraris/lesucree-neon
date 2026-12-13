import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, CalendarIcon } from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';
import { findSimilarOrder, normalizeHistoryName, repeatHistoryItems, useCustomerHistory, type HistoryCustomer, type HistoryOrder } from '@/hooks/useCustomerHistory';
import { validateArgentineMobile } from '@/lib/phoneValidation';

interface OrderItem {
  category: string;
  productName: string;
  variantLabel: string;
  quantity: number;
  productPrice?: number;
  currentPrice?: number;
  unmatched?: boolean;
}

interface ProductRow {
  id: string;
  name: string;
  category: string;
  price: number;
  variants: { label: string; price: number }[];
}

function calculateOrderTotal(items: OrderItem[]): number {
  return items.reduce((sum, it) => sum + (Number(it.productPrice) || 0) * (Number(it.quantity) || 0), 0);
}

function resolveItemPrice(item: { productName: string; variantLabel: string }, products: ProductRow[]): number | undefined {
  const p = products.find(pr => pr.name === item.productName);
  if (!p) return undefined;
  if (item.variantLabel) {
    const v = p.variants?.find(v => v.label === item.variantLabel);
    if (v) return Number(v.price);
  }
  return Number(p.price);
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface CategoryOption { value: string; label: string }


export default function ManualOrderModal({ open, onOpenChange }: Props) {
  const qc = useQueryClient();
  const today = new Date();

  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [items, setItems] = useState<OrderItem[]>([{ category: '', productName: '', variantLabel: '', quantity: 1 }]);
  const [createdAt, setCreatedAt] = useState<Date>(today);
  const [desiredDate, setDesiredDate] = useState<Date | undefined>();
  const [preferredTime, setPreferredTime] = useState('');
  const [total, setTotal] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('pendiente');
  const [depositAmount, setDepositAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [status, setStatus] = useState('confirmed');
  const [notes, setNotes] = useState('');
  const [totalManuallyEdited, setTotalManuallyEdited] = useState(false);
  const history = useCustomerHistory(open);
  const [selectedCustomer, setSelectedCustomer] = useState<HistoryCustomer | null>(null);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [duplicate, setDuplicate] = useState<HistoryOrder | null>(null);
  const submitting = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const suggestions = history.customers.filter(customer => normalizeHistoryName(customer.name).includes(normalizeHistoryName(customerName))).slice(0, 8);

  const { data: products = [] } = useQuery<ProductRow[]>({
    queryKey: ['manual-order-products'],
    queryFn: async () => {
      // Admin manual order: load ALL products regardless of status, so inactive
      // internal-bar products can be selected for manual orders.
      const { data } = await supabase
        .from('products')
        .select('id, name, category, price, product_variants(label, price)')
        .order('name');
      return (data as any[])?.map(p => ({
        id: p.id as string,
        name: p.name as string,
        category: (p.category as string) || '',
        price: Number(p.price) || 0,
        variants: ((p.product_variants as any[]) || []).map(v => ({ label: v.label as string, price: Number(v.price) || 0 })),
      })) || [];
    },
  });

  const { data: categories = [] } = useQuery<CategoryOption[]>({
    queryKey: ['manual-order-categories'],
    queryFn: async () => {
      const { data } = await supabase.from('categories').select('value, label').order('sort_order');
      return (data as any[])?.map(c => ({ value: c.value as string, label: c.label as string })) || [];
    },
  });

  const resetForm = () => {
    setCustomerName(''); setCustomerEmail(''); setCustomerPhone('');
    setItems([{ category: '', productName: '', variantLabel: '', quantity: 1 }]);
    setCreatedAt(today); setDesiredDate(undefined); setPreferredTime('');
    setTotal(''); setPaymentStatus('pendiente'); setDepositAmount('');
    setPaymentMethod(''); setStatus('confirmed'); setNotes('');
    setTotalManuallyEdited(false);
    setSelectedCustomer(null); setSuggestionsOpen(false); setRepeatOpen(false); setDuplicate(null);
  };

  // Auto-calculate total from items unless the user manually overrode it.
  useEffect(() => {
    if (totalManuallyEdited) return;
    const sum = calculateOrderTotal(items);
    setTotal(sum > 0 ? String(sum) : '');
  }, [items, totalManuallyEdited]);

  const insertOrder = useMutation({
    mutationFn: async () => {
      const noteParts: string[] = [];
      if (paymentMethod) noteParts.push(`Forma de pago: ${paymentMethod}`);
      if (paymentStatus === 'seña_recibida' && depositAmount) noteParts.push(`Seña: $${depositAmount}`);
      if (notes.trim()) noteParts.push(notes.trim());
      const finalNotes = noteParts.length > 0 ? noteParts.join(' | ') : null;

      const orderItems = items.filter(i => i.productName.trim()).map(i => ({
        productName: i.productName.trim(),
        variantLabel: i.variantLabel.trim() || null,
        quantity: i.quantity || 1,
        unitPrice: Number(i.productPrice) || 0,
      }));

      if (!orderItems.length) throw new Error('Agregá al menos un producto');
      if (!customerName.trim()) throw new Error('El nombre del cliente es obligatorio');
      if (!desiredDate) throw new Error('La fecha de retiro es obligatoria');
      if (!total || Number(total) <= 0) throw new Error('El precio total es obligatorio');

      const { error } = await supabase.from('orders').insert({
        customer_name: customerName.trim(),
        customer_email: customerEmail.trim() || 'manual@lesucree.com',
        customer_phone: customerPhone.trim() || '',
        items: orderItems as any,
        created_at: createdAt.toISOString(),
        desired_date: format(desiredDate, 'yyyy-MM-dd'),
        preferred_time: preferredTime.trim() || 'A coordinar',
        total: Number(total),
        status,
        payment_status: paymentStatus,
        notes: finalNotes,
      } as any);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Pedido creado exitosamente');
      qc.invalidateQueries({ queryKey: ['admin-orders'] });
      qc.invalidateQueries({ queryKey: ['manual-order-customer-history'] });
      resetForm();
      onOpenChange(false);
    },
    onError: (err: any) => toast.error(err.message || 'Error al crear el pedido'),
    onSettled: () => { submitting.current = false; },
  });

  const updateItem = (index: number, field: keyof OrderItem, value: any) => {
    setItems(prev => prev.map((item, i) => {
      if (i !== index) return item;
      if ((field === 'productName' || field === 'variantLabel') && item.currentPrice !== undefined && (value === '' || value === item[field])) return item;
      const next = { ...item, [field]: value };
      if (field === 'productName' || field === 'variantLabel') {
        next.productPrice = resolveItemPrice({ productName: next.productName, variantLabel: next.variantLabel }, products) ?? (item.unmatched ? item.productPrice : undefined);
        next.currentPrice = undefined;
        if (item.unmatched) next.unmatched = !products.some(p => p.name === next.productName && (!next.variantLabel || p.variants.some(v => v.label === next.variantLabel)));
      }
      return next;
    }));
  };

  const removeItem = (index: number) => {
    if (items.length <= 1) return;
    setItems(prev => prev.filter((_, i) => i !== index));
  };

  const recalcTotal = () => {
    setTotalManuallyEdited(false);
    const sum = calculateOrderTotal(items);
    setTotal(sum > 0 ? String(sum) : '');
  };

  const selectCustomer = (customer: HistoryCustomer) => {
    setSelectedCustomer(customer);
    setCustomerName(customer.name); setCustomerPhone(customer.phone); setCustomerEmail(customer.email);
    setSuggestionsOpen(false); setRepeatOpen(false);
  };

  const saveOrder = (confirmed = false) => {
    if (submitting.current || insertOrder.isPending || (!confirmed && duplicate)) return;
    if (!confirmed && history.ready && desiredDate) {
      const match = findSimilarOrder(history.orders, { customer_name: customerName.trim(), customer_email: customerEmail.trim() || 'manual@lesucree.com', customer_phone: customerPhone.trim() }, format(desiredDate, 'yyyy-MM-dd'), Number(total));
      if (match) { setDuplicate(match); return; }
    }
    submitting.current = true;
    setDuplicate(null);
    insertOrder.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) resetForm(); onOpenChange(v); }}>
      <DialogContent className="admin-modal max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="admin-modal-title font-display text-[#3B2617]">Nuevo Pedido Manual</DialogTitle>
        </DialogHeader>

        <form onSubmit={e => { e.preventDefault(); saveOrder(); }} className="space-y-5">
          {/* Client */}
          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-[#9B8578] mb-1">Cliente</legend>
            <div>
              <Label>Cliente *</Label>
              <Popover open={suggestionsOpen && history.ready && suggestions.length > 0} onOpenChange={setSuggestionsOpen}>
                <PopoverTrigger asChild>
                  <Input type="text" ref={nameInput} value={customerName} onFocus={() => setSuggestionsOpen(true)} onChange={e => { setCustomerName(e.target.value); setSelectedCustomer(null); setSuggestionsOpen(true); }} placeholder="Nombre del cliente" required autoComplete="off" aria-label="Nombre del cliente" />
                </PopoverTrigger>
                <PopoverContent align="start" className="p-0 z-[70] w-[var(--radix-popover-trigger-width)]" onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={e => e.preventDefault()} onInteractOutside={e => { if (e.target === nameInput.current) e.preventDefault(); }}>
                  <Command shouldFilter={false}>
                    <CommandList><CommandGroup>
                      {suggestions.map(customer => <CommandItem key={customer.key} value={customer.key} onSelect={() => selectCustomer(customer)} className="flex flex-col items-start gap-1">
                        <span>{customer.name}</span><span className="text-xs text-muted-foreground">{customer.phone || 'Sin teléfono'} · {customer.orders.length} pedidos</span>
                      </CommandItem>)}
                    </CommandGroup></CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              {selectedCustomer && history.ready && <Popover open={repeatOpen} onOpenChange={setRepeatOpen}>
                <PopoverTrigger asChild><Button type="button" variant="outline" size="sm" className="mt-2">Repetir un pedido anterior</Button></PopoverTrigger>
                <PopoverContent align="start" className="z-[70] max-w-[calc(100vw-2rem)] space-y-2">
                  {selectedCustomer.orders.slice(0, 3).map(order => <Button type="button" variant="ghost" key={order.id} className="h-auto w-full flex-col items-start whitespace-normal text-left" onClick={() => { setItems(repeatHistoryItems(order.items, products)); setRepeatOpen(false); }}>
                    <span>{format(new Date(order.desired_date + 'T12:00:00'), 'dd/MM/yyyy')} · ${Number(order.total).toLocaleString('es-AR')}</span>
                    <span className="text-xs text-muted-foreground line-clamp-2">{repeatHistoryItems(order.items, products).map(item => `${item.quantity} × ${item.productName}`).join(', ')}</span>
                  </Button>)}
                </PopoverContent>
              </Popover>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Email</Label>
                <Input type="email" value={customerEmail} onChange={e => setCustomerEmail(e.target.value)} placeholder="email@ejemplo.com" />
              </div>
              <div>
                <Label>Teléfono</Label>
                <Input value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} placeholder="341 555 1234" />
                {!customerPhone.trim() ? <p className="text-xs text-muted-foreground mt-1">Sin teléfono no se puede avisar por WhatsApp</p> : !validateArgentineMobile(customerPhone).valid && <p className="text-xs text-muted-foreground mt-1">Revisá el número: falta la característica</p>}
              </div>
            </div>
          </fieldset>

          {/* Products */}
          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-[#9B8578] mb-1">Productos</legend>
            {items.map((item, i) => (
              <div key={i} className="space-y-2 bg-[#FFFBF5] rounded-lg p-3 relative">
                {item.unmatched && <p className="text-xs text-muted-foreground">Producto no encontrado</p>}
                {item.currentPrice !== undefined && item.currentPrice !== item.productPrice && <Button type="button" variant="outline" size="sm" className="h-auto py-1 text-xs" onClick={() => updateItem(i, 'productPrice', item.currentPrice)}>Precio actual: ${item.currentPrice.toLocaleString('es-AR')}</Button>}
                {items.length > 1 && (
                  <button aria-label="Quitar" type="button" onClick={() => removeItem(i)} className="absolute top-2 right-2 text-[#9B8578] hover:text-red-500"><X size={14} /></button>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label>Categoría *</Label>
                    <Select
                      value={item.category}
                      onValueChange={v => {
                        setItems(prev => prev.map((it, idx) => idx === i && v !== it.category ? { ...it, category: v, productName: '', productPrice: undefined, currentPrice: undefined, unmatched: false } : it));
                      }}
                    >
                      <SelectTrigger><SelectValue placeholder="Seleccionar" /></SelectTrigger>
                      <SelectContent position="popper" sideOffset={4} className="max-h-[min(20rem,var(--radix-select-content-available-height))] z-[60]">
                        {categories.map(c => (
                          <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Producto *</Label>
                    {item.unmatched ? <Input value={item.productName} onChange={e => updateItem(i, 'productName', e.target.value)} aria-label="Producto no encontrado" /> : <Select
                      value={item.productName}
                      onValueChange={v => updateItem(i, 'productName', v)}
                      disabled={!item.category}
                    >
                      <SelectTrigger><SelectValue placeholder={item.category ? 'Seleccionar producto...' : 'Elegí una categoría'} /></SelectTrigger>
                      <SelectContent position="popper" sideOffset={4} className="max-h-[min(20rem,var(--radix-select-content-available-height))] z-[60]">
                        {products.filter(p => p.category === item.category).map(p => (
                          <SelectItem key={p.name} value={p.name}>{p.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Tamaño / Variante</Label>
                    {(() => {
                      const selectedProduct = products.find(p => p.name === item.productName);
                      const variants = selectedProduct?.variants || [];
                      if (!item.productName) {
                        return <Select disabled><SelectTrigger><SelectValue placeholder="Elegí un producto primero" /></SelectTrigger></Select>;
                      }
                      if (variants.length === 0 || item.unmatched) {
                        return <Input value={item.variantLabel} onChange={e => updateItem(i, 'variantLabel', e.target.value)} placeholder="Sin variantes — ingresá manualmente" />;
                      }
                      return (
                        <Select
                          value={item.variantLabel}
                          onValueChange={v => updateItem(i, 'variantLabel', v)}
                        >
                          <SelectTrigger><SelectValue placeholder="Seleccionar variante..." /></SelectTrigger>
                          <SelectContent position="popper" sideOffset={4} className="max-h-[min(20rem,var(--radix-select-content-available-height))] z-[60]">
                            {variants.map((v) => (
                              <SelectItem key={v.label} value={v.label}>
                                {v.label}{v.price ? ` — $${Number(v.price).toLocaleString('es-AR')}` : ''}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      );
                    })()}
                  </div>
                  <div>
                    <Label>Cantidad</Label>
                    <Input type="number" min={1} value={item.quantity} onChange={e => updateItem(i, 'quantity', parseInt(e.target.value) || 1)} />
                  </div>
                </div>
              </div>
            ))}
            <button type="button" onClick={() => setItems(prev => [...prev, { category: '', productName: '', variantLabel: '', quantity: 1 }])}
              className="flex items-center gap-1.5 text-xs text-[#7C6354] hover:text-[#3B2617] font-semibold">
              <Plus size={14} /> Agregar otro producto
            </button>
          </fieldset>

          {/* Delivery */}
          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-[#9B8578] mb-1">Entrega</legend>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Fecha de encargue</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !createdAt && "text-muted-foreground")}>
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {format(createdAt, "dd/MM/yyyy")}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar mode="single" selected={createdAt} onSelect={d => d && setCreatedAt(d)} locale={es} className="p-3 pointer-events-auto" />
                  </PopoverContent>
                </Popover>
              </div>
              <div>
                <Label>Fecha de retiro *</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !desiredDate && "text-muted-foreground")}>
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {desiredDate ? format(desiredDate, "dd/MM/yyyy") : "Seleccionar"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar mode="single" selected={desiredDate} onSelect={setDesiredDate} locale={es} className="p-3 pointer-events-auto" />
                  </PopoverContent>
                </Popover>
              </div>
            </div>
            <div>
              <Label>Horario preferido</Label>
              <div className="flex flex-wrap gap-1 mb-2">
                {['Mañana (9-12)', 'Tarde (14-19)', 'A coordinar'].map(time => <Button key={time} type="button" variant="outline" size="sm" onClick={() => setPreferredTime(time)}>{time}</Button>)}
              </div>
              <Input value={preferredTime} onChange={e => setPreferredTime(e.target.value)} placeholder="Ej: Mañana 9-12" />
            </div>
          </fieldset>

          {/* Payment */}
          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-[#9B8578] mb-1">Pago</legend>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between">
                  <Label>Precio total *</Label>
                  <button
                    type="button"
                    onClick={recalcTotal}
                    className="text-[10px] uppercase tracking-wider text-[#7C6354] hover:text-[#3B2617] font-semibold"
                  >
                    Calcular
                  </button>
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#9B8578]">$</span>
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    value={total}
                    onChange={e => { setTotal(e.target.value); setTotalManuallyEdited(true); }}
                    className="pl-7"
                    placeholder="0"
                    required
                  />
                </div>
              </div>
              <div>
                <Label>Estado de pago</Label>
                <Select value={paymentStatus} onValueChange={setPaymentStatus}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent position="popper" sideOffset={4} className="max-h-[min(20rem,var(--radix-select-content-available-height))] z-[60]">
                    <SelectItem value="pendiente">Pendiente</SelectItem>
                    <SelectItem value="seña_recibida">Seña Recibida</SelectItem>
                    <SelectItem value="pagado_completo">Pagado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {paymentStatus === 'seña_recibida' && (
              <div>
                <Label>Monto de seña</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#9B8578]">$</span>
                  <Input type="number" min={0} value={depositAmount} onChange={e => setDepositAmount(e.target.value)} className="pl-7" placeholder="0" />
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Forma de pago</Label>
                <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                  <SelectTrigger><SelectValue placeholder="Seleccionar" /></SelectTrigger>
                  <SelectContent position="popper" sideOffset={4} className="max-h-[min(20rem,var(--radix-select-content-available-height))] z-[60]">
                    <SelectItem value="Transferencia">Transferencia</SelectItem>
                    <SelectItem value="Efectivo">Efectivo</SelectItem>
                    <SelectItem value="Otro">Otro</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Estado del pedido</Label>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent position="popper" sideOffset={4} className="max-h-[min(20rem,var(--radix-select-content-available-height))] z-[60]">
                    <SelectItem value="pending">Pendiente</SelectItem>
                    <SelectItem value="confirmed">Confirmado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </fieldset>

          {/* Notes */}
          <div>
            <Label>Notas</Label>
            <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Ej: Pedido recibido por WhatsApp" rows={2} />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button type="submit" disabled={insertOrder.isPending} className="bg-[#3B2617] hover:bg-[#3B2617]/90 text-white">
              {insertOrder.isPending ? 'Guardando...' : 'Crear Pedido'}
            </Button>
          </div>
        </form>
      </DialogContent>
      <AlertDialog open={!!duplicate} onOpenChange={value => { if (!value) setDuplicate(null); }}>
        <AlertDialogContent className="z-[80]">
          <AlertDialogHeader>
            <AlertDialogTitle>Ya existe un pedido muy parecido</AlertDialogTitle>
            <AlertDialogDescription>Ya existe un pedido muy parecido (ID {duplicate?.id}, creado el {duplicate?.created_at ? format(new Date(duplicate.created_at), 'dd/MM/yyyy HH:mm') : '—'}). ¿Guardarlo igual?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction disabled={insertOrder.isPending} onClick={() => saveOrder(true)}>Guardar igual</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
