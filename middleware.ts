// Vercel Edge Middleware: serves product-specific <title>, canonical and Open Graph tags
// to link-preview crawlers (WhatsApp, Facebook, Slack, Googlebot...) that don't run JavaScript.
// Regular browsers pass through untouched. Any failure also passes through.
export const config = { matcher: '/catalogo/:slug' };

const BASE_URL = 'https://lesucreepasteleria.com.ar';
const BOT_RE = /bot|crawler|spider|whatsapp|facebookexternalhit|facebot|twitterbot|slack|telegram|discord|linkedin|pinterest|embedly|skypeuri|preview/i;
// Public values (the same ones shipped to the browser).
const SUPABASE_URL = 'https://qrspfsejotzfajwklocm.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_nPphdexnbZPnFpVX0fsbwQ_gtGCLUI3';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function setMeta(html: string, attr: 'property' | 'name', key: string, content: string): string {
  const re = new RegExp(`<meta\\s[^>]*?${attr}="${key}"[^>]*?>`, 'i');
  const tag = `<meta ${attr}="${key}" content="${esc(content)}" />`;
  return re.test(html) ? html.replace(re, tag) : html.replace('</head>', `${tag}</head>`);
}

export default async function middleware(request: Request): Promise<Response | undefined> {
  try {
    if (!BOT_RE.test(request.headers.get('user-agent') ?? '')) return undefined;
    const url = new URL(request.url);
    const slug = decodeURIComponent(url.pathname.split('/')[2] ?? '');
    if (!slug) return undefined;

    const api = `${SUPABASE_URL}/rest/v1/products?slug=eq.${encodeURIComponent(slug)}&active=eq.true&select=name,description,image_url&limit=1`;
    const [productRes, pageRes] = await Promise.all([
      fetch(api, {
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}` },
        signal: AbortSignal.timeout(3000),
      }),
      fetch(new URL('/index.html', url), { signal: AbortSignal.timeout(3000) }),
    ]);
    if (!productRes.ok || !pageRes.ok) return undefined;
    const [product] = (await productRes.json()) as { name: string; description: string | null; image_url: string | null }[];
    if (!product) return undefined;

    const title = `${product.name} | Le Sucrée Pastelería`;
    const description = product.description || `${product.name} de Le Sucrée Pastelería artesanal en Rosario.`;
    const pageUrl = `${BASE_URL}/catalogo/${encodeURIComponent(slug)}`;
    const image = product.image_url ? new URL(product.image_url, BASE_URL).toString() : null;

    let html = await pageRes.text();
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(title)}</title>`);
    html = setMeta(html, 'name', 'description', description);
    html = html.replace(/<link\s[^>]*?rel="canonical"[^>]*?>/i, '');
    html = html.replace('</head>', `<link rel="canonical" href="${esc(pageUrl)}" /></head>`);
    html = setMeta(html, 'property', 'og:title', title);
    html = setMeta(html, 'property', 'og:description', description);
    html = setMeta(html, 'property', 'og:url', pageUrl);
    html = setMeta(html, 'name', 'twitter:title', title);
    html = setMeta(html, 'name', 'twitter:description', description);
    if (image) {
      html = setMeta(html, 'property', 'og:image', image);
      html = setMeta(html, 'name', 'twitter:image', image);
    }

    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=0, s-maxage=300',
        vary: 'User-Agent',
      },
    });
  } catch {
    return undefined;
  }
}
