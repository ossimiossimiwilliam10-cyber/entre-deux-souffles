import fs from 'node:fs/promises';
import path from 'node:path';
import { isSafeSlug, safeResolvePath } from './sanitize.js';
import * as store from './store.js';
import { renderAdminPlaceholder, renderPage } from './templates.js';

const MIME_TYPES = Object.freeze({
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
});

function buildSecurityHeaders(extraHeaders = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    ...extraHeaders,
  };
}

function sendHtml(req, res, statusCode, html) {
  res.writeHead(
    statusCode,
    buildSecurityHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    })
  );
  if (req.method !== 'HEAD') {
    res.end(html);
  } else {
    res.end();
  }
}

function sendJson(req, res, statusCode, payload) {
  res.writeHead(
    statusCode,
    buildSecurityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
  );
  if (req.method !== 'HEAD') {
    res.end(JSON.stringify(payload));
  } else {
    res.end();
  }
}

function normalizePathname(rawPathname) {
  if (!rawPathname || rawPathname === '/') {
    return '/';
  }
  return rawPathname.replace(/\/+$/, '') || '/';
}

function decodeSlugParam(rawParam) {
  try {
    return decodeURIComponent(rawParam);
  } catch {
    return '';
  }
}

async function renderNotFound(req, res, site, articles) {
  const html = renderPage({
    route: '/404',
    kind: 'not-found',
    site,
    articles,
    isStaticExport: false,
  });
  sendHtml(req, res, 404, html);
}

async function tryServeStaticFile(req, res, baseDir, relativeUserPath) {
  if (!relativeUserPath || relativeUserPath.endsWith('/') || relativeUserPath.endsWith('\\')) {
    return false;
  }
  try {
    const decodedRel = decodeURIComponent(relativeUserPath);
    if (decodedRel.endsWith('/') || decodedRel.endsWith('\\')) {
      return false;
    }
  } catch {
    return false;
  }
  const resolved = safeResolvePath(baseDir, relativeUserPath);
  if (!resolved) {
    return false;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext];
  if (!contentType) {
    return false;
  }

  let stat;
  try {
    stat = await fs.lstat(resolved);
  } catch {
    return false;
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    return false;
  }

  const data = await fs.readFile(resolved);
  res.writeHead(
    200,
    buildSecurityHeaders({
      'Content-Type': contentType,
      'Content-Length': String(data.length),
      'Cache-Control': 'public, max-age=0, must-revalidate',
    })
  );
  if (req.method !== 'HEAD') {
    res.end(data);
  } else {
    res.end();
  }
  return true;
}

export async function handleRequest(req, res, { config, url }) {
  const rawPathname = url?.pathname || '/';
  const pathname = normalizePathname(rawPathname);
  const method = (req.method || 'GET').toUpperCase();

  if (pathname.startsWith('/api/')) {
    sendJson(req, res, 404, {
      error: "Cette fonctionnalité n'est pas encore active.",
    });
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(
      405,
      buildSecurityHeaders({
        'Content-Type': 'text/plain; charset=utf-8',
        Allow: 'GET, HEAD',
        'Cache-Control': 'no-store',
      })
    );
    res.end('Méthode non autorisée.');
    return;
  }

  // Static files under public/ and uploadsDir
  const staticMounts = [
    { prefix: '/styles/', baseDir: path.join(config.publicDir, 'styles') },
    { prefix: '/scripts/', baseDir: path.join(config.publicDir, 'scripts') },
    { prefix: '/assets/', baseDir: path.join(config.publicDir, 'assets') },
    { prefix: '/uploads/', baseDir: config.uploadsDir },
  ];

  for (const mount of staticMounts) {
    if (rawPathname.startsWith(mount.prefix)) {
      const relPath = rawPathname.slice(mount.prefix.length);
      const served = await tryServeStaticFile(req, res, mount.baseDir, relPath);
      if (served) {
        return;
      }
      const [site, publishedArticles] = await Promise.all([
        store.getSite(),
        store.listArticles({ status: 'published' }),
      ]);
      await renderNotFound(req, res, site, publishedArticles);
      return;
    }
  }

  const [site, publishedArticles] = await Promise.all([
    store.getSite(),
    store.listArticles({ status: 'published' }),
  ]);

  if (pathname === '/') {
    const html = renderPage({
      route: '/',
      kind: 'home',
      site,
      articles: publishedArticles,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname === '/articles') {
    const rawTheme = url.searchParams.get('theme') || '';
    const searchQuery = url.searchParams.get('q') || '';
    const selectedCategory = isSafeSlug(rawTheme) ? rawTheme : '';
    const filteredArticles = (selectedCategory || searchQuery.trim())
      ? await store.listArticles({
          status: 'published',
          category: selectedCategory || undefined,
          query: searchQuery.trim() || undefined,
        })
      : publishedArticles;

    const html = renderPage({
      route: '/articles',
      kind: 'articles',
      site,
      articles: publishedArticles,
      filteredArticles,
      selectedCategory,
      searchQuery,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname.startsWith('/themes/')) {
    const rawSlug = pathname.slice('/themes/'.length);
    const slug = decodeSlugParam(rawSlug);
    const categories = Array.isArray(site.categories) ? site.categories : [];
    const category = isSafeSlug(slug)
      ? categories.find((cat) => cat && cat.slug === slug)
      : null;

    if (!category) {
      await renderNotFound(req, res, site, publishedArticles);
      return;
    }

    const themeArticles = publishedArticles.filter((art) => art && art.category === category.slug);
    const html = renderPage({
      route: `/themes/${category.slug}`,
      kind: 'theme',
      site,
      articles: publishedArticles,
      category,
      themeArticles,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname.startsWith('/articles/')) {
    const rawSlug = pathname.slice('/articles/'.length);
    const slug = decodeSlugParam(rawSlug);
    if (!isSafeSlug(slug)) {
      await renderNotFound(req, res, site, publishedArticles);
      return;
    }

    const article = await store.getArticleBySlug(slug);
    if (!article || article.status !== 'published') {
      await renderNotFound(req, res, site, publishedArticles);
      return;
    }

    const html = renderPage({
      route: `/articles/${article.slug}`,
      kind: 'article',
      site,
      articles: publishedArticles,
      article,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname === '/comprendre') {
    const html = renderPage({
      route: '/comprendre',
      kind: 'comprendre',
      site,
      articles: publishedArticles,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname === '/a-propos') {
    const html = renderPage({
      route: '/a-propos',
      kind: 'about',
      site,
      articles: publishedArticles,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname === '/ressources') {
    const html = renderPage({
      route: '/ressources',
      kind: 'resources',
      site,
      articles: publishedArticles,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname === '/admin') {
    const html = renderAdminPlaceholder(site);
    sendHtml(req, res, 200, html);
    return;
  }

  await renderNotFound(req, res, site, publishedArticles);
}
