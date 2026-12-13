// Misma lista de orígenes que supabase/functions/_shared/cors.ts, leyendo ALLOWED_ORIGIN del env del Worker.
const PRODUCTION_ORIGIN = 'https://lesucreepasteleria.com.ar';
const STATIC_ALLOWED = new Set<string>([
  PRODUCTION_ORIGIN,
  'https://www.lesucreepasteleria.com.ar',
  'https://lesucree.lovable.app',
  'https://lesucree.vercel.app',
  'http://localhost:8080',
  'http://localhost:5173',
  'http://127.0.0.1:8080',
]);
const ALLOWED_PATTERNS: RegExp[] = [
  /^https:\/\/[a-z0-9-]+\.lovable\.app$/i,
  /^https:\/\/[a-z0-9-]+\.lovableproject\.com$/i,
  /^https:\/\/[a-z0-9-]+\.sandbox\.lovable\.dev$/i,
  /^https:\/\/[a-z0-9-]+\.pages\.dev$/i, // Cloudflare Pages (previews y *.pages.dev)
];

export function isAllowedOrigin(origin: string | null, extra = ''): boolean {
  if (!origin) return false;
  if (STATIC_ALLOWED.has(origin)) return true;
  if (extra.split(',').map((o) => o.trim()).filter(Boolean).includes(origin)) return true;
  return ALLOWED_PATTERNS.some((re) => re.test(origin));
}

export function corsFor(origin: string | null, extra = ''): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': isAllowedOrigin(origin, extra) ? (origin as string) : PRODUCTION_ORIGIN,
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin',
  };
}
