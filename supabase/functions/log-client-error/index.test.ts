import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';

// Evaluate the actual pure validation functions without starting a Deno server.
const source = readFileSync(resolve(process.cwd(), 'supabase/functions/log-client-error/index.ts'), 'utf8');
const pure = source.slice(source.indexOf('export const ReportSchema'), source.indexOf('export async function handleRequest'));
const js = ts.transpile(pure.replaceAll('export ', ''), { target: ts.ScriptTarget.ES2022 });
const { ReportSchema, redact, sanitizePath } = new Function('z', `${js}; return { ReportSchema, redact, sanitizePath };`)(z);

describe('client error privacy and validation', () => {
  const valid = { message: 'Failure', stack: '', path: '/catalogo', user_agent: 'Browser' };
  for (const [field, limit] of [['message', 500], ['stack', 2000], ['path', 200], ['user_agent', 200]] as const) {
    it(`enforces ${field} maximum of ${limit}`, () => {
      expect(ReportSchema.safeParse({ ...valid, [field]: 'x'.repeat(limit) }).success).toBe(true);
      expect(ReportSchema.safeParse({ ...valid, [field]: 'x'.repeat(limit + 1) }).success).toBe(false);
    });
  }
  it('removes query strings from paths', () => {
    expect(sanitizePath('/pedido?email=private@example.test#private')).toBe('/pedido');
  });
  it('redacts encoded emails from paths', () => {
    expect(sanitizePath('/cliente/private%40example.test')).toBe('/cliente/[redacted]');
  });
  it('redacts email text from messages', () => {
    expect(redact('Failure private@example.test')).toBe('Failure [redacted]');
  });
  it('redacts phone text from messages', () => {
    expect(redact('Failure +54 341 555 1234')).toBe('Failure [redacted]');
  });
});

describe('client reporting budget', () => {
  function reporter() {
    const boundary = readFileSync(resolve(process.cwd(), 'src/components/ErrorBoundary.tsx'), 'utf8');
    const implementation = boundary.slice(boundary.indexOf('const isChunkLoadError'), boundary.indexOf('export default class'));
    const compiled = ts.transpile(implementation.replaceAll('export ', ''), { target: ts.ScriptTarget.ES2022 });
    let count = 0;
    const storage = new Map<string, string>();
    const report = new Function('supabase', 'sessionStorage', 'window', 'navigator', `${compiled}; return reportClientError;`)(
      { functions: { invoke: () => { count++; return Promise.resolve({}); } } },
      { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) },
      { location: { pathname: '/catalogo' } }, { userAgent: 'Test' },
    );
    return { report, count: () => count };
  }
  it('sends at most three reports per session', () => {
    const client = reporter();
    for (let i = 0; i < 5; i++) client.report(new Error('Failure'));
    expect(client.count()).toBe(3);
  });
  it('never reports chunk load errors', () => {
    const client = reporter();
    client.report(new Error('Failed to fetch dynamically imported module'));
    client.report(new Error('Importing a module script failed'));
    expect(client.count()).toBe(0);
  });
});