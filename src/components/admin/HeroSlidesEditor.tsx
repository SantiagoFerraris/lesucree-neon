import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Loader2, Monitor, Plus, Save, Smartphone, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import HeroSlider, { heroSlideStatus, parseHeroSlides, validHeroDate, type Slide } from '@/components/HeroSlider';
import { Button } from '@/components/ui/button';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';
import { supabase } from '@/integrations/supabase/client';
import { useHeroImageUrl } from '@/hooks/useSiteSettings';
import { resizeImageBeforeUpload } from '@/lib/imageUtils';

const routes = ['/catalogo', '/pedido', '/historia', '/contacto', '/zumbita'];
const emptySlide = (): Slide => ({ image_url: '', title: '', subtitle: '', text: '', cta_label: '', cta_href: '', image_alt: '', focus: 'center', active_from: '', active_to: '' });
const inputClass = 'w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2 text-sm text-espresso focus:outline-none focus:ring-2 focus:ring-dusty-pink/30';

export function validateHeroSlide(slide: Slide): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!slide.image_url.trim()) errors.image_url = 'Subí una imagen.';
  if (!slide.title.trim()) errors.title = 'Ingresá un título.';
  for (const [field, max] of [['title', 60], ['subtitle', 80], ['text', 200], ['cta_label', 30]] as const) {
    if (slide[field].length > max) errors[field] = `Usá hasta ${max} caracteres.`;
  }
  if (slide.cta_href && !routes.includes(slide.cta_href)) errors.cta_href = 'Elegí una de las páginas disponibles.';
  if (slide.cta_href && !slide.cta_label.trim()) errors.cta_label = 'Ingresá el texto del botón.';
  if (!validHeroDate(slide.active_from)) errors.active_from = 'Ingresá una fecha válida.';
  if (!validHeroDate(slide.active_to)) errors.active_to = 'Ingresá una fecha válida.';
  if (slide.active_from && slide.active_to && slide.active_from > slide.active_to) errors.active_to = 'La fecha final no puede ser anterior a la inicial.';
  if (slide.image_url && !parseHeroSlides(JSON.stringify([{ ...slide, title: slide.title.trim() || 'Imagen', active_from: '', active_to: '' }])).length) errors.image_url = 'Revisá la imagen y los datos del slide.';
  return errors;
}

export function heroSlideFile(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== new URL(import.meta.env.VITE_SUPABASE_URL).origin) return null;
    const prefix = '/storage/v1/object/public/site-images/hero/slides/';
    if (!parsed.pathname.startsWith(prefix)) return null;
    const name = parsed.pathname.slice(prefix.length);
    return /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(name) ? `hero/slides/${name}` : null;
  } catch { return null; }
}

export default function HeroSlidesEditor({ settings, heroImageUrl }: { settings?: Record<string, string>; heroImageUrl?: string | null }) {
  const qc = useQueryClient();
  const { data: defaultHeroImage } = useHeroImageUrl();
  const [draft, setDraft] = useState<Slide[]>([]);
  const [saved, setSaved] = useState('[]');
  const [uploading, setUploading] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null);
  const [mobile, setMobile] = useState(false);
  const [scale, setScale] = useState(0.3);
  const [loadWarning, setLoadWarning] = useState(false);
  const previewHost = useRef<HTMLDivElement>(null);
  const uploadInputs = useRef<(HTMLInputElement | null)[]>([]);
  const candidates = useRef(new Set<string>());
  const source = settings?.hero_slides || '[]';
  const dirty = JSON.stringify(draft) !== saved;
  const busy = saving || uploading !== null;
  const errors = draft.map(validateHeroSlide);
  const valid = draft.length <= 3 && errors.every(error => Object.keys(error).length === 0);

  useEffect(() => {
    if (dirty || saving) return;
    const slides = parseHeroSlides(source);
    const normalized = JSON.stringify(slides);
    setDraft(slides);
    setSaved(normalized);
    setLoadWarning(source !== '[]' && slides.length === 0);
  }, [source, dirty, saving]);

  useEffect(() => {
    const element = previewHost.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setScale(Math.min(element.clientWidth / (mobile ? 360 : 1024), 256 / 560)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [mobile]);

  const update = (index: number, field: keyof Slide, value: string) => setDraft(previous => previous.map((slide, i) => i === index ? { ...slide, [field]: value } : slide));
  const move = (index: number, step: number) => setDraft(previous => {
    const next = [...previous];
    const target = index + step;
    if (target < 0 || target >= next.length) return previous;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  const upload = async (index: number, file?: File) => {
    if (!file || busy) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return toast.error('Solo podés subir JPG, PNG o WebP.');
    if (file.size > 5 * 1024 * 1024) return toast.error('La imagen no puede superar los 5 MB.');
    setUploading(index);
    try {
      const optimized = await resizeImageBeforeUpload(file, 1600);
      const bitmap = await createImageBitmap(optimized).catch(() => { throw new Error('No pude leer la imagen. Elegí otro archivo JPG, PNG o WebP.'); });
      const width = bitmap.width;
      bitmap.close();
      if (width > 1600) throw new Error('No pude optimizar la imagen. Probá con otra de hasta 1600 píxeles de ancho.');
      const extension = optimized.type === 'image/png' ? 'png' : optimized.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `hero/slides/${crypto.randomUUID()}.${extension}`;
      const { error } = await supabase.storage.from('site-images').upload(path, optimized, { upsert: false, contentType: optimized.type });
      if (error) throw new Error('No pude subir la imagen. Revisá los permisos de subida o intentá de nuevo; no se cambió ninguna política.');
      candidates.current.add(path);
      const { uploadImageVariants } = await import('@/lib/imageVariants');
      await uploadImageVariants('site-images', path, optimized);
      const { data } = supabase.storage.from('site-images').getPublicUrl(path);
      update(index, 'image_url', data.publicUrl);
      toast.success('Imagen lista. Guardá los slides para publicarla.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No pude subir la imagen. Probá de nuevo.');
    } finally { setUploading(null); }
  };

  const save = async () => {
    if (!valid || busy) return;
    setSaving(true);
    try {
      const value = JSON.stringify(draft);
      const { error } = await supabase.from('site_settings').upsert({ key: 'hero_slides', value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
      if (error) throw new Error('No pude guardar los slides. Tus cambios siguen en el editor.');
      const retained = new Set(draft.map(slide => heroSlideFile(slide.image_url)).filter((path): path is string => path !== null));
      const oldFiles = parseHeroSlides(saved).map(slide => heroSlideFile(slide.image_url)).filter((path): path is string => path !== null);
      const remove = [...new Set([...oldFiles, ...candidates.current])].filter(path => !retained.has(path));
      setSaved(value);
      setLoadWarning(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ['site-settings'] }), qc.invalidateQueries({ queryKey: ['admin-site-settings'] })]);
      if (remove.length) {
        const { error: removeError } = await supabase.storage.from('site-images').remove(remove);
        if (removeError) toast.error('Los slides se guardaron, pero no pude borrar algunas imágenes anteriores.');
        else remove.forEach(path => candidates.current.delete(path));
      }
      toast.success('Slides guardados.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'No pude guardar los slides.'); }
    finally { setSaving(false); }
  };

  const importHero = () => {
    if (draft.length >= 3 || busy) return;
    setDraft(previous => [...previous, {
      ...emptySlide(), image_url: heroImageUrl || defaultHeroImage || '',
      title: settings?.hero_title || 'Le Sucrée',
      subtitle: settings?.hero_subtitle || 'Pastelería Artesanal',
      text: settings?.hero_text || 'Endulzar tus momentos con creaciones únicas, hechas con amor y los mejores ingredientes',
      cta_label: 'Ver Catálogo', cta_href: '/catalogo',
    }]);
  };

  const field = (slide: Slide, index: number, key: keyof Slide, label: string, max?: number, type = 'text') => (
    <label className="block min-w-0 space-y-1 text-xs font-semibold text-warm-gray">
      {label}
      {key === 'text' ? <textarea aria-label={label} maxLength={max} value={slide[key] || ''} onChange={event => update(index, key, event.target.value)} className={`${inputClass} min-h-20`} disabled={busy} aria-invalid={Boolean(errors[index][key])} /> :
        <input aria-label={label} type={type} maxLength={max} value={slide[key] || ''} onChange={event => update(index, key, event.target.value)} className={inputClass} disabled={busy} aria-invalid={Boolean(errors[index][key])} />}
      {errors[index][key] && <span className="block text-destructive" role="alert">{errors[index][key]}</span>}
    </label>
  );

  return (
    <section aria-label="Slides del Hero" className="rounded-lg border border-border bg-background p-5 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-espresso uppercase tracking-wider">Slides del Hero</h3>
        {dirty && <span className="text-xs text-dusty-pink">Cambios sin guardar</span>}
      </div>
      {loadWarning && <p className="text-sm text-destructive">Los slides guardados tienen un formato inválido. Revisalos antes de guardar una nueva lista.</p>}
      {draft.map((slide, index) => (
        <details key={index} open className="border-b border-border pb-4 min-w-0">
          <summary className="cursor-pointer text-sm text-espresso focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="inline-flex max-w-full items-center gap-2 align-middle">
              {slide.image_url && <img src={slide.image_url} alt="" className="h-10 w-14 shrink-0 rounded object-cover" />}
              <span className="min-w-0 break-words">{slide.title || `Slide ${index + 1}`}</span>
              <span className="shrink-0 rounded bg-blush/30 px-2 py-1 text-xs">{heroSlideStatus(slide)}</span>
            </span>
          </summary>
          <div className="space-y-3 mt-4">
            <div className="flex justify-end gap-1">
              <Button size="icon" variant="ghost" title="Subir slide" aria-label={`Subir slide ${index + 1}`} onClick={() => move(index, -1)} disabled={busy || index === 0}><ArrowUp /></Button>
              <Button size="icon" variant="ghost" title="Bajar slide" aria-label={`Bajar slide ${index + 1}`} onClick={() => move(index, 1)} disabled={busy || index === draft.length - 1}><ArrowDown /></Button>
              <Button size="sm" variant="ghost" onClick={() => setDeleteIndex(index)} disabled={busy}><Trash2 />Eliminar</Button>
            </div>
            <div className="block space-y-2 text-xs font-semibold text-warm-gray"><span>Imagen</span>
              <span className="flex items-center gap-2">{uploading === index ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Upload className="h-4 w-4" />}JPG, PNG o WebP · Hasta 5 MB</span>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => uploadInputs.current[index]?.click()}>{uploading === index ? 'Subiendo...' : 'Subir imagen'}</Button>
              <input ref={element => { uploadInputs.current[index] = element; }} aria-label={`Imagen del slide ${index + 1}`} className="hidden" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => { void upload(index, event.target.files?.[0]); event.target.value = ''; }} />
              {errors[index].image_url && <span className="block text-destructive" role="alert">{errors[index].image_url}</span>}
            </div>
            {field(slide, index, 'title', 'Título', 60)}
            {field(slide, index, 'subtitle', 'Subtítulo', 80)}
            {field(slide, index, 'text', 'Texto', 200)}
            <label className="block space-y-1 text-xs font-semibold text-warm-gray">Botón
              <select className={inputClass} value={slide.cta_href} disabled={busy} onChange={event => update(index, 'cta_href', event.target.value)}>
                <option value="">Sin botón</option>{routes.map(route => <option key={route} value={route}>{route}</option>)}
              </select>
              {errors[index].cta_href && <span className="block text-destructive">{errors[index].cta_href}</span>}
            </label>
            {slide.cta_href && field(slide, index, 'cta_label', 'Texto del botón', 30)}
            <label className="block space-y-1 text-xs font-semibold text-warm-gray">Enfoque de la imagen
              <select className={inputClass} value={slide.focus || 'center'} disabled={busy} onChange={event => update(index, 'focus', event.target.value)}>
                <option value="left">Izquierda</option><option value="center">Centro</option><option value="right">Derecha</option>
              </select>
            </label>
            {field(slide, index, 'image_alt', 'Descripción de la imagen para accesibilidad', 3000)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {field(slide, index, 'active_from', 'Mostrar desde', undefined, 'date')}
              {field(slide, index, 'active_to', 'Mostrar hasta', undefined, 'date')}
            </div>
          </div>
        </details>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy || draft.length >= 3} onClick={() => setDraft(previous => [...previous, emptySlide()])}><Plus />Agregar slide</Button>
        <Button variant="outline" size="sm" disabled={busy || draft.length >= 3} onClick={importHero}>Importar hero actual</Button>
      </div>
      <p className="text-xs text-warm-gray">Máximo 3 slides</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-espresso">Vista previa</h4>
        <div className="flex gap-1" role="group" aria-label="Ancho de la vista previa">
          <Button size="icon" variant={mobile ? 'ghost' : 'outline'} aria-pressed={!mobile} aria-label="Vista de escritorio" title="Vista de escritorio" onClick={() => setMobile(false)}><Monitor /></Button>
          <Button size="icon" variant={mobile ? 'outline' : 'ghost'} aria-pressed={mobile} aria-label="Vista móvil" title="Vista móvil" onClick={() => setMobile(true)}><Smartphone /></Button>
        </div>
      </div>
      <div ref={previewHost} className="relative h-64 overflow-hidden bg-cream" aria-label="Vista previa del hero" onClickCapture={event => { if (event.target instanceof Element && event.target.closest('a')) event.preventDefault(); }}>
        <div className="absolute left-1/2 top-0 h-[560px] flex items-center" style={{ width: mobile ? 360 : 1024, transform: `translateX(-50%) scale(${scale})`, transformOrigin: 'top center' }}>
          <HeroSlider slides={draft} fallbackImage={heroImageUrl || defaultHeroImage || null}>
            <div className="relative z-10 px-4 py-24 text-espresso">
              <h1 className="font-script text-5xl">{settings?.hero_title || 'Le Sucrée'}</h1>
              <p>{settings?.hero_subtitle || 'Pastelería Artesanal'}</p>
              <p>{settings?.hero_text || 'Endulzar tus momentos con creaciones únicas, hechas con amor y los mejores ingredientes'}</p>
              <Button asChild className="mt-8"><a href="/catalogo">Ver Catálogo</a></Button>
            </div>
          </HeroSlider>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!valid || busy} onClick={() => void save()}>{saving ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Save />}Guardar slides</Button>
        <Button variant="outline" size="sm" disabled={!dirty || busy} onClick={() => setDraft(parseHeroSlides(saved))}>Descartar cambios</Button>
      </div>
      <p className="text-xs text-warm-gray">Los cambios pueden tardar unos minutos en verse en la web</p>
      <AlertDialog open={deleteIndex !== null} onOpenChange={open => { if (!open) setDeleteIndex(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>¿Eliminar este slide?</AlertDialogTitle><AlertDialogDescription>Se quitará de la lista cuando guardes los cambios. La imagen del hero actual no se borrará.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction onClick={() => { setDraft(previous => previous.filter((_, index) => index !== deleteIndex)); setDeleteIndex(null); }}>Eliminar</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}