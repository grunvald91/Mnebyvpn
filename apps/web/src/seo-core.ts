import {SEO_PAGES} from './seo-pages.ts';
/**
 * Anonymous SEO discovery contract for the active website.
 * Never enumerate customer-specific, checkout, login or subscription URLs.
 */
export const PUBLIC_SEO_PATHS = ['/', ...SEO_PAGES.map(page=>page.path), '/terms', '/agreement', '/privacy'] as const;

// Yandex IndexNow: publicly verifiable proof-of-site key, not a customer secret.
// Keep the root key file stable across deployments; only submit changed public URLs.
export const YANDEX_INDEXNOW_KEY='4b8ae209cc8f9e8d1686ff11706ef6fb3a94464db59dac96';
export const YANDEX_INDEXNOW_KEY_PATH='/'+YANDEX_INDEXNOW_KEY+'.txt';

const aliasTargets: Readonly<Record<string,string>> = Object.freeze({
  '/index.html': '/',
  '/terms.html': '/terms',
  '/agreement.html': '/agreement',
  '/privacy.html': '/privacy',
});

export function canonicalAlias(path: string): string | null {
  if(path.endsWith('/') && SEO_PAGES.some(page=>page.path===path.slice(0,-1)))
    return path.slice(0,-1);
  return aliasTargets[path] ?? null;
}

export function requiresNoindex(path: string): boolean {
  return /^(?:\/payment\/|\/api(?:\/|$)|\/auth(?:\/|$)|\/sub(?:\/|$)|\/install(?:\/|$)|\/webhooks(?:\/|$)|\/landing-art\.html$)/.test(path);
}

export function renderRobots(origin: string): string {
  const site = new URL(origin);
  if(site.origin !== origin || (site.protocol !== 'https:' &&
    !(site.protocol === 'http:' && ['localhost','127.0.0.1'].includes(site.hostname))))
    throw new Error('SEO requires HTTPS except for local offline tests');
  return [
    'User-agent: *',
    'Disallow: /api/',
    'Disallow: /auth/',
    'Disallow: /sub/',
    'Disallow: /install/',
    'Disallow: /webhooks/',
    '',
    'Sitemap: ' + origin + '/sitemap.xml',
    '',
  ].join('\n');
}

// Update a path only when its indexable content or important internal links
// actually change. Unknown historic modification dates are intentionally omitted.
export const PUBLIC_SEO_LASTMOD:Readonly<Partial<Record<string,string>>>=Object.freeze({
  '/':'2026-12-27', // Descriptive Gemini, Smart DNS and ChatGPT navigation links.
  '/smart-dns':'2026-12-27', // Rewritten device setup and plan comparison.
  '/chatgpt':'2026-12-27', // Rewritten network diagnosis and product selection.
  '/gemini':'2026-12-27', // Rewritten guide and product selection instructions.
});

export function renderSitemap(origin: string): string {
  const site = new URL(origin);
  if(site.origin !== origin || (site.protocol !== 'https:' &&
    !(site.protocol === 'http:' && ['localhost','127.0.0.1'].includes(site.hostname))))
    throw new Error('SEO requires HTTPS except for local offline tests');
  const urls = PUBLIC_SEO_PATHS.map(path=>
    '  <url><loc>' + origin + path + '</loc>' +
    (PUBLIC_SEO_LASTMOD[path]?'<lastmod>'+PUBLIC_SEO_LASTMOD[path]+'</lastmod>':'')+'</url>'
  ).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls + '\n</urlset>\n';
}
