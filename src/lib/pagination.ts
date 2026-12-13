export type PageItem = number | 'ellipsis-start' | 'ellipsis-end';

/** Devuelve siempre 7 elementos (o todas las páginas si son 7 o menos) para que el ancho no cambie al navegar. */
export function getPageItems(page: number, total: number): PageItem[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 'ellipsis-end', total];
  if (page >= total - 3) return [1, 'ellipsis-start', total - 4, total - 3, total - 2, total - 1, total];
  return [1, 'ellipsis-start', page - 1, page, page + 1, 'ellipsis-end', total];
}
