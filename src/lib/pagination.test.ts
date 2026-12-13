import { describe, it, expect } from 'vitest';
import { getPageItems } from './pagination';

const S = 'ellipsis-start';
const E = 'ellipsis-end';

describe('getPageItems', () => {
  it('muestra todas si son 7 o menos', () => {
    expect(getPageItems(1, 1)).toEqual([1]);
    expect(getPageItems(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it('colapsa al final cerca del inicio', () => {
    expect(getPageItems(1, 9)).toEqual([1, 2, 3, 4, 5, E, 9]);
    expect(getPageItems(4, 9)).toEqual([1, 2, 3, 4, 5, E, 9]);
  });
  it('colapsa a ambos lados en el medio', () => {
    expect(getPageItems(5, 9)).toEqual([1, S, 4, 5, 6, E, 9]);
    expect(getPageItems(5, 20)).toEqual([1, S, 4, 5, 6, E, 20]);
  });
  it('colapsa al inicio cerca del final', () => {
    expect(getPageItems(6, 9)).toEqual([1, S, 5, 6, 7, 8, 9]);
    expect(getPageItems(9, 9)).toEqual([1, S, 5, 6, 7, 8, 9]);
  });
  it('siempre 7 elementos con más de 7 páginas', () => {
    for (let p = 1; p <= 30; p++) expect(getPageItems(p, 30)).toHaveLength(7);
  });
});
