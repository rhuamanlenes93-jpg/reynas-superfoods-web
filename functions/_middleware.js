/* Dominio propio.
   Cuando el dominio (p. ej. reynassuperfoods.com) esté conectado en Cloudflare Pages, agrega en
   Cloudflare → Workers & Pages → reynasuperfoods → Settings → Variables and Secrets:
     SITE_DOMAIN = reynassuperfoods.com
   y vuelve a desplegar. Con eso:
     · quien entre por reynasuperfoods.pages.dev pasa al dominio propio (301), sin perder la ruta;
     · la portada y robots.txt dicen el dominio nuevo (canonical, Open Graph, sitemap) para Google.
   Sin SITE_DOMAIN no cambia nada. Solo corre en las rutas de _routes.json (no en imágenes, CSS ni JS). */
const OLD = 'https://reynasuperfoods.pages.dev';

export async function onRequest({ request, env, next }){
  const domain = String(env.SITE_DOMAIN || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return next();
  const url = new URL(request.url);
  if (url.hostname.endsWith('.pages.dev') && !url.hostname.includes('--') && request.method === 'GET'){
    url.protocol = 'https:'; url.hostname = domain; url.port = '';
    return Response.redirect(url.toString(), 301);
  }
  const res = await next();
  if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/robots.txt'){
    const type = res.headers.get('Content-Type') || '';
    if (/text\/(html|plain)/.test(type) && res.status === 200){
      const body = (await res.text()).split(OLD).join('https://' + domain);
      const h = new Headers(res.headers); h.delete('Content-Length'); h.delete('ETag');
      return new Response(body, { status: 200, headers: h });
    }
  }
  return res;
}
