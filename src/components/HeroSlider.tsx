import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getTodayArgentina } from '@/lib/argentinaTimezone';
import { isManagedStorageUrl, transformSupabaseUrl } from '@/components/ProductImage';

const apiOrigin = (() => { try { return new URL(import.meta.env.VITE_SUPABASE_URL).origin; } catch { return ''; } })();

export interface Slide {
  image_url: string;
  title: string;
  subtitle: string;
  text: string;
  cta_label: string;
  cta_href: string;
  image_alt?: string;
  focus?: 'left' | 'center' | 'right';
  active_from?: string;
  active_to?: string;
}

export function safeHeroHref(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !/[\s\\\u0000-\u001f]/.test(value) ? value : '';
}

export function validHeroDate(value: unknown): boolean {
  if (value === undefined || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function heroSlideStatus(slide: Slide, today = getTodayArgentina()): 'Activo' | 'Programado' | 'Fuera de fecha' {
  if (!validHeroDate(slide.active_from) || !validHeroDate(slide.active_to) || (slide.active_from && slide.active_to && slide.active_from > slide.active_to)) return 'Fuera de fecha';
  if (slide.active_from && today < slide.active_from) return 'Programado';
  if (slide.active_to && today > slide.active_to) return 'Fuera de fecha';
  return 'Activo';
}

export function activeHeroSlides(slides: Slide[], today = getTodayArgentina()): Slide[] {
  return slides.filter(slide => heroSlideStatus(slide, today) === 'Activo');
}

function imageAllowed(value: string) {
  try {
    const url = new URL(value, window.location.origin);
    if (url.username || url.password) return false;
    if (url.origin === window.location.origin) return true;
    return url.protocol === 'https:' && (
      url.hostname.endsWith('.supabase.co') ||
      url.origin === apiOrigin ||
      url.hostname === 'images.unsplash.com' ||
      url.hostname === 'pub-bb2e103a32db4e198524a2e9ed8f35b4.r2.dev'
    );
  } catch { return false; }
}

export function parseHeroSlides(raw: string | undefined): Slide[] {
  if (!raw || raw.length > 24000) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || data.length > 3) return [];
    const slides: Slide[] = [];
    for (const entry of data) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const fields = ['image_url', 'title', 'subtitle', 'text', 'cta_label', 'cta_href'] as const;
      if (!['image_url', 'title'].every(field => typeof entry[field] === 'string')) return [];
      if (!fields.filter(field => field !== 'cta_href').every(field => entry[field] === undefined || typeof entry[field] === 'string' && entry[field].length <= 3000)) return [];
      const slide = Object.fromEntries(fields.map(field => [field, field === 'cta_href' ? safeHeroHref(entry[field]) : (entry[field] || '').trim()])) as unknown as Slide;
      if (!slide.title || slide.title.length > 120 || slide.subtitle.length > 160 || slide.text.length > 600 ||
          slide.cta_label.length > 80 || !slide.image_url || !imageAllowed(slide.image_url)) return [];
      slide.cta_href = safeHeroHref(slide.cta_href);
      if (entry.image_alt !== undefined && (typeof entry.image_alt !== 'string' || entry.image_alt.length > 3000)) return [];
      if (entry.focus !== undefined && !['left', 'center', 'right'].includes(entry.focus)) return [];
      if (!validHeroDate(entry.active_from) || !validHeroDate(entry.active_to)) return [];
      slide.image_alt = entry.image_alt || '';
      slide.focus = entry.focus || 'center';
      slide.active_from = entry.active_from;
      slide.active_to = entry.active_to;
      if (slide.active_from && slide.active_to && slide.active_from > slide.active_to) return [];
      slides.push(slide);
    }
    return slides;
  } catch { return []; }
}

function imageSource(src: string) {
  if (!isManagedStorageUrl(src) || /[?&](width|quality|format)=/.test(src)) return src;
  return transformSupabaseUrl(src, 1400, 80);
}

export default function HeroSlider({ rawSlides, slides: previewSlides, fallbackImage, children }: {
  rawSlides?: string;
  slides?: Slide[];
  fallbackImage: string | null;
  children: ReactNode;
}) {
  const parsed = parseHeroSlides(previewSlides === undefined ? rawSlides : JSON.stringify(previewSlides));
  const slides = activeHeroSlides(previewSlides === undefined && parsed.length === 1 ? [] : parsed);
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const [hidden, setHidden] = useState(() => document.hidden);
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const multiple = slides.length > 1;
  const current = active % (slides.length || 1);

  useEffect(() => { setActive(0); }, [rawSlides, previewSlides]);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const preference = () => setReduced(media.matches);
    const visibility = () => setHidden(document.hidden);
    media.addEventListener('change', preference);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      media.removeEventListener('change', preference);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  useEffect(() => {
    if (previewSlides !== undefined || !multiple || hovered || focused || touched || hidden || reduced) return;
    const timer = window.setInterval(() => setActive(value => (value + 1) % slides.length), 6000);
    return () => window.clearInterval(timer);
  }, [multiple, slides.length, hovered, focused, touched, hidden, reduced, rawSlides, previewSlides]);

  const change = (step: number) => setActive(value => (value + step + slides.length) % slides.length);
  const images = slides.length ? slides.map(slide => imageSource(slide.image_url)) : fallbackImage ? [fallbackImage] : [];

  return (
    <div
      className="w-full self-stretch flex items-center"
      role={multiple ? 'region' : undefined}
      aria-roledescription={multiple ? 'carrusel' : undefined}
      aria-label={multiple ? 'Destacados de temporada' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
      onTouchStart={event => {
        setTouched(true);
        const touch = event.touches[0];
        if (touch) touchStart.current = { x: touch.clientX, y: touch.clientY };
      }}
      onTouchEnd={event => {
        const touch = event.changedTouches[0], start = touchStart.current;
        touchStart.current = null;
        setTouched(false);
        if (!multiple || !touch || !start) return;
        const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) change(dx < 0 ? 1 : -1);
      }}
      onTouchCancel={() => { touchStart.current = null; setTouched(false); }}
    >
      {images.map((src, index) => (
        <img key={`${src}-${index}`} src={src}
          srcSet={src.includes('/storage/v1/render/image/public/') ? [640, 1000, 1400].map(width => `${transformSupabaseUrl(src, width, 80)} ${width}w`).join(', ') : undefined}
          sizes="100vw"
          alt={slides[index]?.image_alt || ''} aria-hidden={index !== current || !slides[index]?.image_alt ? true : undefined}
          className={`absolute inset-0 h-full w-full object-cover ${slides[index]?.focus === 'left' ? 'object-left' : slides[index]?.focus === 'right' ? 'object-right' : 'object-center'} transition-opacity duration-[600ms] ease-[var(--motion-ease)] motion-reduce:transition-none ${index === current ? 'opacity-100' : 'opacity-0'}`}
          fetchPriority={index === 0 ? 'high' : 'low'} loading={index === 0 ? 'eager' : 'lazy'} decoding="async" />
      ))}
      <div className="absolute inset-0" style={{ background: 'linear-gradient(105deg, rgba(253,246,240,0.92) 0%, rgba(253,246,240,0.80) 45%, rgba(253,246,240,0.35) 75%, transparent 100%)' }} />
      {!slides.length ? children : (
        <>
          <div className="container relative z-10 py-24 md:py-32 px-4 grid" aria-live={hovered || focused || reduced ? 'polite' : 'off'}>
            {slides.map((slide, index) => (
              <div key={index} aria-hidden={index !== current} className={`max-w-xl min-w-0 col-start-1 row-start-1 transition-[transform,opacity] duration-[600ms] ease-[var(--motion-ease)] motion-reduce:transition-none motion-reduce:transform-none ${index === current ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3 pointer-events-none'}`}>
                <h1 className="text-espresso break-words">
                  <span className="font-script text-[3rem] sm:text-[3.5rem] md:text-[4rem] leading-none block">{slide.title}</span>
                  <span className="font-body text-[1rem] sm:text-[1.1rem] md:text-[1.2rem] uppercase tracking-[0.2em] text-espresso mt-2 block">{slide.subtitle}</span>
                </h1>
                <p className="font-body text-base md:text-lg text-espresso/80 mt-6 max-w-[500px] leading-relaxed">{slide.text}</p>
                {safeHeroHref(slide.cta_href) && slide.cta_label && <div className="flex flex-col sm:flex-row gap-3 mt-8">
                  <Button asChild className="h-auto rounded-full bg-espresso text-primary-foreground px-8 py-4 text-sm font-semibold uppercase tracking-[0.1em] hover:bg-espresso/90 active:scale-95 whitespace-normal">
                    <Link tabIndex={index === current ? 0 : -1} to={safeHeroHref(slide.cta_href)}>{slide.cta_label}</Link>
                  </Button>
                </div>}
              </div>
            ))}
          </div>
          {multiple && <div className="absolute bottom-5 inset-x-0 z-20 flex items-center justify-center gap-3">
            <Button size="icon" variant="outline" className="rounded-full bg-cream text-espresso border-espresso" aria-label="Diapositiva anterior" onClick={() => change(-1)}><ChevronLeft /></Button>
            {slides.map((_, index) => <Button key={index} size="icon" variant="ghost" aria-label={`Ir a la diapositiva ${index + 1}`} aria-pressed={current === index} className="rounded-full" onClick={() => setActive(index)}><span className={`h-2 w-2 rounded-full ${current === index ? 'bg-espresso' : 'bg-dusty-pink'}`} /></Button>)}
            <Button size="icon" variant="outline" className="rounded-full bg-cream text-espresso border-espresso" aria-label="Diapositiva siguiente" onClick={() => change(1)}><ChevronRight /></Button>
          </div>}
        </>
      )}
    </div>
  );
}