import { describe, expect, it, vi } from 'vitest';
import { activeHeroSlides, parseHeroSlides, safeHeroHref, validHeroDate, type Slide } from '@/components/HeroSlider';
import { heroSlideFile, validateHeroSlide } from './HeroSlidesEditor';

const slide: Slide = { image_url: '/hero.jpg', title: 'Le Sucrée', subtitle: '', text: '', cta_label: '', cta_href: '' };

describe('hero slides', () => {
  it('parses optional fields and tolerates extra keys', () => {
    expect(parseHeroSlides(JSON.stringify([{ ...slide, focus: 'right', image_alt: 'Torta', extra: true }]))[0]).toMatchObject({ focus: 'right', image_alt: 'Torta' });
    expect(parseHeroSlides(JSON.stringify([{ image_url: '/hero.jpg', title: 'Le Sucrée' }]))[0]).toMatchObject({ subtitle: '', text: '', cta_label: '', cta_href: '' });
    expect(parseHeroSlides(JSON.stringify([{ ...slide, cta_href: 123 }]))[0]?.cta_href).toBe('');
  });
  it('falls back for invalid JSON and wrong shapes', () => {
    for (const raw of ['{', '{}', '[null]', JSON.stringify([{ ...slide, title: 12 }]), JSON.stringify([{ ...slide, focus: 'up' }])]) expect(parseHeroSlides(raw)).toEqual([]);
  });
  it('allows at most 3 slides', () => {
    expect(parseHeroSlides(JSON.stringify([slide, slide, slide]))).toHaveLength(3);
    expect(parseHeroSlides(JSON.stringify([slide, slide, slide, slide]))).toEqual([]);
  });
  it('accepts empty lists', () => { expect(parseHeroSlides('[]')).toEqual([]); });
  it('rejects disallowed image hosts', () => { expect(parseHeroSlides(JSON.stringify([{ ...slide, image_url: 'https://example.org/a.jpg' }]))).toEqual([]); });
  it('hides slides before the Argentina start date', () => { expect(activeHeroSlides([{ ...slide, active_from: '2026-12-03' }], '2026-12-02')).toEqual([]); });
  it('shows slides inside the inclusive date window', () => {
    const scheduled = { ...slide, active_from: '2026-12-03', active_to: '2026-12-05' };
    for (const today of ['2026-12-03', '2026-12-04', '2026-12-05']) expect(activeHeroSlides([scheduled], today)).toHaveLength(1);
  });
  it('hides slides after the end date', () => { expect(activeHeroSlides([{ ...slide, active_to: '2026-12-03' }], '2026-12-04')).toEqual([]); });
  it('shows slides without dates', () => { expect(activeHeroSlides([slide], '2026-12-03')).toHaveLength(1); });
  it('evaluates the window using the Argentina date rather than UTC', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T00:30:00Z'));
      expect(activeHeroSlides([{ ...slide, active_from: '2026-12-03' }])).toEqual([]);
      expect(activeHeroSlides([{ ...slide, active_to: '2026-12-02' }])).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
  it('rejects impossible dates and hides invalid windows', () => {
    expect(validHeroDate('2026-02-30')).toBe(false);
    expect(validHeroDate('2028-02-29')).toBe(true);
    expect(parseHeroSlides(JSON.stringify([{ ...slide, active_from: 'tomorrow' }]))).toEqual([]);
    expect(activeHeroSlides([{ ...slide, active_from: 'bad' }], '2026-12-03')).toEqual([]);
    expect(activeHeroSlides([{ ...slide, active_from: '2026-12-05', active_to: '2026-12-03' }], '2026-12-04')).toEqual([]);
  });
  it('only permits safe internal CTA links', () => {
    expect(safeHeroHref('/catalogo')).toBe('/catalogo');
    for (const href of ['//evil.org', 'javascript:alert(1)', 'https://example.org', '/\\evil.org', '/\nevil', 123]) expect(safeHeroHref(href)).toBe('');
    expect(parseHeroSlides(JSON.stringify([{ ...slide, cta_href: 'javascript:alert(1)' }]))[0]?.cta_href).toBe('');
  });
  it('requires image and title in the editor', () => {
    expect(validateHeroSlide({ ...slide, image_url: '', title: '' })).toMatchObject({ image_url: 'Subí una imagen.', title: 'Ingresá un título.' });
    expect(validateHeroSlide(slide)).toEqual({});
  });
  it.each([['title', 60], ['subtitle', 80], ['text', 200], ['cta_label', 30]] as const)('enforces the %s limit of %i', (field, limit) => {
    expect(validateHeroSlide({ ...slide, [field]: 'a'.repeat(limit) })[field]).toBeUndefined();
    expect(validateHeroSlide({ ...slide, [field]: 'a'.repeat(limit + 1) })[field]).toBeDefined();
  });
  it('restricts editor CTA choices and requires a label', () => {
    expect(validateHeroSlide({ ...slide, cta_href: '/other' }).cta_href).toBeDefined();
    expect(validateHeroSlide({ ...slide, cta_href: '/pedido' }).cta_label).toBeDefined();
    expect(validateHeroSlide({ ...slide, cta_href: '/pedido', cta_label: 'Pedí' })).toEqual({});
  });
  it('never selects the original hero for deletion', () => {
    const base = import.meta.env.VITE_SUPABASE_URL;
    expect(heroSlideFile(`${base}/storage/v1/object/public/site-images/hero/hero-bg.jpg`)).toBeNull();
    expect(heroSlideFile(`${base}/storage/v1/object/public/site-images/hero/slides/abc.jpg`)).toBe('hero/slides/abc.jpg');
    expect(heroSlideFile('https://example.org/storage/v1/object/public/site-images/hero/slides/abc.jpg')).toBeNull();
    expect(heroSlideFile(`${base}/storage/v1/object/public/site-images/hero/slides/../hero-bg.jpg`)).toBeNull();
  });
});