/**
 * Référencement et diffusion : adresses publiques, flux RSS, plan du site, données structurées.
 *
 * Le blog est servi sous un sous-dossier (GitHub Pages de projet : /entre-deux-souffles/) :
 * l'export réécrit donc chaque lien interne avec ce préfixe, et termine les adresses de pages
 * par « / » pour éviter un détour par une redirection.
 */
import { escapeHtml } from './sanitize.js';
import { isSeededSampleArticle } from './samples.js';

const INTERNAL_URL_ATTRIBUTE_RE = /(\s(?:href|src|action)=")(\/(?!\/)[^"]*)"/g;
const FILE_SEGMENT_RE = /\.[a-z0-9]{2,5}$/i;
const MAX_FEED_ITEMS = 30;

/** Adresse publique propre (http ou https, sans « / » final), ou chaîne vide si elle ne convient pas. */
export function normalizePublicUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return '';
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return '';
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    return '';
  }
  if (parsed.username || parsed.password) {
    return '';
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

/** Préfixe des liens internes, déduit de l'adresse publique : « /entre-deux-souffles » ou « ». */
export function basePathOf(publicUrl) {
  const clean = normalizePublicUrl(publicUrl);
  if (!clean) {
    return '';
  }
  return new URL(clean).pathname.replace(/\/+$/, '');
}

/** Une page se termine par « / » ; un fichier (.css, .svg, .xml...) garde son adresse. */
export function withTrailingSlash(pathPart) {
  if (!pathPart || pathPart === '/') {
    return '/';
  }
  const last = pathPart.split('/').pop();
  if (FILE_SEGMENT_RE.test(last)) {
    return pathPart;
  }
  return pathPart.endsWith('/') ? pathPart : `${pathPart}/`;
}

export function rewriteInternalUrl(url, basePath = '') {
  const cut = url.search(/[?#]/);
  const pathPart = cut === -1 ? url : url.slice(0, cut);
  const rest = cut === -1 ? '' : url.slice(cut);
  return `${basePath}${withTrailingSlash(pathPart)}${rest}`;
}

/** Réécrit les liens internes (href, src, action commençant par « / ») d'une page exportée. */
export function rewriteInternalUrls(html, basePath = '') {
  return String(html).replace(
    INTERNAL_URL_ATTRIBUTE_RE,
    (match, prefix, url) => `${prefix}${rewriteInternalUrl(url, basePath)}"`
  );
}

/** Adresse complète d'une page du blog en ligne, ou chaîne vide sans adresse publique. */
export function absoluteUrl(publicUrl, route = '/') {
  const clean = normalizePublicUrl(publicUrl);
  if (!clean) {
    return '';
  }
  return `${clean}${withTrailingSlash(route.startsWith('/') ? route : `/${route}`)}`;
}

/** Bloc de données structurées, sans risque de refermer la balise script. */
export function jsonLdScript(data) {
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
  return `<script type="application/ld+json">${json}</script>`;
}

export function toRfc822(isoString) {
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? '' : date.toUTCString();
}

function isAnnounceable(article) {
  return Boolean(article && article.status === 'published' && !isSeededSampleArticle(article));
}

/** Flux RSS 2.0 des vrais articles publiés (jamais les brouillons ni les textes d'exemple). */
export function buildRssFeed({ site = {}, articles = [], publicUrl = '', buildDate = null } = {}) {
  const base = normalizePublicUrl(publicUrl || site.publicUrl);
  if (!base) {
    return '';
  }
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const items = articles
    .filter(isAnnounceable)
    .slice(0, MAX_FEED_ITEMS)
    .map((article) => {
      const link = absoluteUrl(base, `/articles/${article.slug}`);
      const category = categories.find((cat) => cat && cat.slug === article.category);
      return [
        '    <item>',
        `      <title>${escapeHtml(article.title)}</title>`,
        `      <link>${escapeHtml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeHtml(link)}</guid>`,
        article.publishedAt ? `      <pubDate>${toRfc822(article.publishedAt)}</pubDate>` : '',
        article.excerpt ? `      <description>${escapeHtml(article.excerpt)}</description>` : '',
        category ? `      <category>${escapeHtml(category.label)}</category>` : '',
        '    </item>',
      ].filter(Boolean).join('\n');
    });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${escapeHtml(site.blogTitle || 'Entre deux souffles')}</title>`,
    `    <link>${escapeHtml(`${base}/`)}</link>`,
    `    <description>${escapeHtml(site.tagline || '')}</description>`,
    '    <language>fr-FR</language>',
    buildDate instanceof Date && !Number.isNaN(buildDate.getTime())
      ? `    <lastBuildDate>${toRfc822(buildDate.toISOString())}</lastBuildDate>`
      : '',
    `    <atom:link href="${escapeHtml(`${base}/flux.xml`)}" rel="self" type="application/rss+xml"/>`,
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

/** Plan du site pour les moteurs de recherche : seules les pages ouvertes au référencement. */
export function buildSitemap({ publicUrl = '', entries = [] } = {}) {
  const base = normalizePublicUrl(publicUrl);
  if (!base) {
    return '';
  }
  const urls = entries.map((entry) => {
    const lastmod = entry.lastmod && !Number.isNaN(Date.parse(entry.lastmod))
      ? `\n    <lastmod>${new Date(entry.lastmod).toISOString().slice(0, 10)}</lastmod>`
      : '';
    return `  <url>\n    <loc>${escapeHtml(absoluteUrl(base, entry.route))}</loc>${lastmod}\n  </url>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}
