// Cloudflare Pages Function (reemplaza al middleware de Vercel): serves product-specific <title>, canonical and Open Graph tags
// to link-preview crawlers (WhatsApp, Facebook, Slack, Googlebot...) that don't run JavaScript.
// Regular browsers pass through untouched. Any failure also passes through.
interface Env { API_URL: string; SITE_URL?: string; ASSETS: { fetch(r: Request | string | URL): Promise<Response> } }
const DEFAULT_BASE_URL = 'https://lesucreepasteleria.com.ar';
const BOT_RE = /bot|crawler|spider|whatsapp|facebookexternalhit|facebot|twitterbot|slack|telegram|discord|linkedin|pinterest|embedly|skypeuri|preview/i;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function setMeta(html: string, attr: 'property' | 'name', key: string, content: string): string {
  const re = new RegExp(`<meta\\s[^>]*?${attr}="${key}"[^>]*?>`, 'i');
  const tag = `<meta ${attr}="${key}" content="${esc(content)}" />`;
  return re.test(html) ? html.replace(re, tag) : html.replace('</head>', `${tag}</head>`);
}

export const onRequest: PagesFunction<Env> = async ({ request, env, next }) => {
  const BASE_URL = (env.SITE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
  try {
    if (!BOT_RE.test(request.headers.get('user-agent') ?? '')) return next();
    const url = new URL(request.url);
    const slug = decodeURIComponent(url.pathname.split('/')[2] ?? '');
    if (!slug) return next();

    const api = `${env.API_URL.replace(/\/$/, '')}/rest/v1/products?slug=eq.${encodeURIComponent(slug)}&active=eq.true&select=name,description,image_url&limit=1`;
    const [productRes, pageRes] = await Promise.all([
      fetch(api, {
        headers: { apikey: 'anon', Authorization: 'Bearer anon' },
        signal: AbortSignal.timeout(3000),
      }),
      env.ASSETS.fetch(new URL('/index.html', url)),
    ]);
    if (!productRes.ok || !pageRes.ok) return next();
    const [product] = (await productRes.json()) as { name: string; description: string | null; image_url: string | null }[];
    if (!product) return next();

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
    return next();
  }
};
