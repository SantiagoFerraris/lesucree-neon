// /sitemap.xml lo genera el Worker de la API (antes: rewrite de Vercel a la edge function). Pages no proxea URLs externas en _redirects.
interface Env { API_URL: string }
export const onRequest: PagesFunction<Env> = async ({ env }) => {
  const res = await fetch(`${env.API_URL.replace(/\/$/, '')}/functions/v1/sitemap`, { signal: AbortSignal.timeout(5000) });
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/xml', 'cache-control': 'public, max-age=3600' } });
};
