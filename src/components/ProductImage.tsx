import { useState } from 'react';

interface ProductImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
  width?: number;
  quality?: number;
  productName?: string;
  priority?: boolean;
  sizes?: string;
}

/** URL pública de nuestro storage (Supabase o el Worker con R2): mismo formato /storage/v1/object/public/... en ambos. */
export function isManagedStorageUrl(src: string): boolean {
  return /\/storage\/v1\/(object|render\/image)\/public\//.test(src);
}

export function transformSupabaseUrl(src: string, width: number, quality: number): string {
  if (!isManagedStorageUrl(src)) return src;
  const url = new URL(src);
  if (!/\/storage\/v1\/(object|render\/image)\/public\//.test(url.pathname)) return src;
  url.pathname = url.pathname.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/');
  url.searchParams.set('width', String(width));
  url.searchParams.set('quality', String(quality));
  url.searchParams.set('format', 'webp');
  url.searchParams.set('resize', 'contain');
  return url.toString();
}

export default function ProductImage({ src, alt, className, width = 600, quality = 75, productName, priority = false, sizes = '100vw' }: ProductImageProps) {
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const hasImage = !!src && !error;

  if (!hasImage && productName) {
    return (
      <div className={`relative overflow-hidden bg-muted flex items-center justify-center ${className || ''}`}>
        <span className="font-display text-espresso/60 text-center text-balance line-clamp-2 px-4 text-base sm:text-lg font-semibold">
          {productName}
        </span>
      </div>
    );
  }

  const rawSrc = hasImage && src ? src : '/placeholder.svg';
  const imgSrc = hasImage ? transformSupabaseUrl(rawSrc, width, quality) : rawSrc;
  const srcSet = hasImage && imgSrc !== rawSrc
    ? [400, 600, 800].map(size => `${transformSupabaseUrl(rawSrc, size, quality)} ${size}w`).join(', ')
    : undefined;

  return (
    <div className={`relative overflow-hidden ${className || ''}`}>
      {!loaded && (
        <div className="absolute inset-0 bg-muted animate-pulse" />
      )}
      <img
        src={imgSrc}
        srcSet={srcSet}
        sizes={srcSet ? sizes : undefined}
        alt={alt}
        className={`w-full h-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
        onError={() => setError(true)}
        onLoad={() => setLoaded(true)}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding="async"
        width={800}
        height={600}
      />
    </div>
  );
}
