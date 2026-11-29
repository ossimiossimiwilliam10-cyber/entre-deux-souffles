/**
 * Contrôleur de routage principal (pages publiques, fichiers statiques et espace d'écriture).
 *
 * Organisation :
 * - Application systématique des en-têtes de protection (X-Content-Type-Options, X-Frame-Options).
 * - Validation binaire par signature d'en-tête (magic bytes) pour les images importées (PNG, JPEG, WebP).
 * - Points d'accès dédiés à la gestion des récits, à la prévisualisation, aux réglages et aux sauvegardes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildClearedCookie,
  buildSessionCookie,
  isLoopbackRequest,
  isSameOriginRequest,
  isSecureRequest,
} from './auth.js';
import { exportStaticSite } from './exporter.js';
import { describePagesForEditing } from './pages.js';
import { formatSlot, nextFreeSlot } from './planning.js';
import { readPublishingMode } from './publication-locale.js';
import { handleAnnouncementApi } from './routes-annonces.js';
import { handleVoiceApi } from './routes-voix.js';
import { isSafeSlug, safeResolvePath, slugify } from './sanitize.js';
import { buildRssFeed } from './seo.js';
import * as store from './store.js';
import {
  renderAccessPage,
  renderAdminPage,
  renderAdminPlaceholder,
  renderArticlePreview,
  renderPage,
} from './templates.js';

const MAX_FORM_BODY_BYTES = 16 * 1024;
const FAILED_LOGIN_DELAY_MS = 400;

/**
 * Politique de contenu : seuls les fichiers du blog lui-même peuvent s'exécuter ou être chargés.
 * Les styles en ligne restent permis (quelques attributs style dans les gabarits).
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const MIME_TYPES = Object.freeze({
  '.xml': 'application/xml; charset=utf-8',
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

const ADMIN_PERMISSIONS_POLICY = 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()';

function buildSecurityHeaders(extraHeaders = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...extraHeaders,
  };
}

function sendHtml(req, res, statusCode, html, extraHeaders = {}) {
  res.writeHead(
    statusCode,
    buildSecurityHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    })
  );
  if (req.method !== 'HEAD') {
    res.end(html);
  } else {
    res.end();
  }
}

function sendRedirect(req, res, location, extraHeaders = {}) {
  res.writeHead(
    303,
    buildSecurityHeaders({
      Location: location,
      'Cache-Control': 'no-store',
      ...extraHeaders,
    })
  );
  res.end();
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(
    statusCode,
    buildSecurityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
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

async function readRawBuffer(req, maxBytes, tooLargeMessage) {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    req.resume();
    throw new store.StoreError(413, tooLargeMessage);
  }

  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      req.resume();
      throw new store.StoreError(413, tooLargeMessage);
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks, total);
}

async function readFormBody(req) {
  const buf = await readRawBuffer(
    req,
    MAX_FORM_BODY_BYTES,
    'Les informations envoyées dépassent la taille maximale autorisée.'
  );
  return new URLSearchParams(buf.toString('utf8'));
}

async function readJsonBody(req, maxBytes) {
  const buf = await readRawBuffer(
    req,
    maxBytes,
    'Les informations envoyées dépassent la taille maximale autorisée.'
  );
  const raw = buf.toString('utf8').trim();
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new store.StoreError(400, "Les données envoyées n'ont pas le format attendu.");
    }
    return parsed;
  } catch (err) {
    if (err instanceof store.StoreError) {
      throw err;
    }
    throw new store.StoreError(400, "Les données envoyées n'ont pas pu être lues correctement.");
  }
}

function detectRasterImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }

  return null;
}

async function handleApiRequest(req, res, { config, url, pathname, method, auth, contentSync, localPublisher, fetchImpl, voice }) {
  try {
    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/health') {
      sendJson(req, res, 200, { ok: true });
      return;
    }

    // Tout ce qui touche à l'Espace d'écriture exige une session ouverte, et toute modification
    // doit venir d'une page du blog lui-même.
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      if (!auth || !auth.hasValidSession(req)) {
        sendJson(req, res, 401, {
          error: "Votre session est terminée : merci de vous reconnecter à l'Espace d'écriture.",
        });
        return;
      }
      if (method !== 'GET' && method !== 'HEAD' && !isSameOriginRequest(req)) {
        sendJson(req, res, 403, {
          error: "Cette demande n'a pas été reconnue. Rouvrez l'Espace d'écriture et réessayez.",
        });
        return;
      }
    }

    // Annonces sur les réseaux et clés de cet ordinateur (src/routes-annonces.js).
    if (await handleAnnouncementApi({
      req,
      res,
      pathname,
      method,
      url,
      config,
      helpers: { sendJson, readJsonBody, readRawBuffer },
      contentSync,
      fetchImpl,
    })) {
      return;
    }

    // « À voix haute » : enregistrements et clé du service qui écrit les paroles (src/routes-voix.js).
    if (await handleVoiceApi({
      req,
      res,
      pathname,
      method,
      url,
      config,
      helpers: { sendJson, readJsonBody, readRawBuffer },
      voice,
      fetchImpl,
    })) {
      return;
    }

    if (pathname === '/api/admin/mot-de-passe' && method === 'PUT') {
      const body = await readJsonBody(req, config.maxJsonBodyBytes);
      const result = await auth.changePassword(body.actuel, body.nouveau, body.confirmation);
      if (!result.ok) {
        sendJson(req, res, 400, { error: result.error });
        return;
      }
      sendJson(req, res, 200, { ok: true }, {
        'Set-Cookie': buildSessionCookie(result.token, { secure: isSecureRequest(req) }),
      });
      return;
    }

    if (pathname === '/api/admin/articles') {
      if (method === 'GET' || method === 'HEAD') {
        const filterState = url.searchParams.get('state') || url.searchParams.get('filter') || '';
        const category = url.searchParams.get('category') || url.searchParams.get('theme') || '';
        const query = url.searchParams.get('q') || '';
        const articles = await store.listArticles({
          status: filterState || undefined,
          category: category || undefined,
          query: query || undefined,
        });
        sendJson(req, res, 200, { articles });
        return;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req, config.maxJsonBodyBytes);
        const article = await store.createArticle(body);
        contentSync?.schedule();
        sendJson(req, res, 201, { article });
        return;
      }
    }

    if (pathname.startsWith('/api/admin/articles/')) {
      const rest = pathname.slice('/api/admin/articles/'.length);
      if (rest.endsWith('/status')) {
        const rawId = rest.slice(0, -'/status'.length);
        const id = decodeSlugParam(rawId);
        if (method === 'PATCH') {
          const body = await readJsonBody(req, config.maxJsonBodyBytes);
          const article = await store.setArticleStatus(id, body.status, body.publishAt);
          contentSync?.schedule();
          sendJson(req, res, 200, { article });
          return;
        }
      } else if (!rest.includes('/')) {
        const id = decodeSlugParam(rest);
        if (method === 'GET' || method === 'HEAD') {
          const article = await store.getArticleById(id);
          if (!article) {
            throw new store.StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
          }
          sendJson(req, res, 200, { article });
          return;
        }

        if (method === 'PUT') {
          const body = await readJsonBody(req, config.maxJsonBodyBytes);
          const article = await store.updateArticle(id, body);
          contentSync?.schedule();
          sendJson(req, res, 200, { article });
          return;
        }

        if (method === 'DELETE') {
          const result = await store.deleteArticle(id);
          contentSync?.schedule();
          sendJson(req, res, 200, result);
          return;
        }
      }
    }

    // Mise en ligne : où en est l'envoi du contenu, et ce que la publication (en ligne, ou de
    // secours depuis cet ordinateur) a fait.
    if (pathname === '/api/admin/envoi') {
      const describeLocal = async () => {
        const mode = await readPublishingMode(config.localDir);
        if (!localPublisher) {
          return { mode };
        }
        return { mode, ...localPublisher.status(), derniere: await localPublisher.readRecord() };
      };
      if (method === 'GET' || method === 'HEAD') {
        sendJson(req, res, 200, {
          envoi: contentSync ? contentSync.status() : { etat: 'inactive' },
          enLigne: contentSync ? await contentSync.readOnlineState() : null,
          publicationLocale: await describeLocal(),
        });
        return;
      }
      if (method === 'POST') {
        if (!contentSync) {
          throw new store.StoreError(409, "La mise en ligne automatique n'est pas active sur cet ordinateur.");
        }
        try {
          await contentSync.syncNow();
          if (localPublisher && (await readPublishingMode(config.localDir)) === 'ordinateur') {
            await localPublisher.publishIfChanged();
          }
        } catch {
          // Les états gardent le message d'échec, renvoyé ci-dessous.
        }
        const envoi = contentSync.status();
        const publicationLocale = await describeLocal();
        const failed = envoi.etat === 'erreur' || publicationLocale.etat === 'erreur';
        sendJson(req, res, failed ? 502 : 200, {
          envoi,
          enLigne: await contentSync.readOnlineState(),
          publicationLocale,
        });
        return;
      }
    }

    if (pathname === '/api/admin/prochain-creneau' && (method === 'GET' || method === 'HEAD')) {
      const [site, articles] = await Promise.all([store.getSite(), store.listArticles()]);
      const slot = nextFreeSlot({
        rhythm: site.publication,
        articles,
        now: new Date(),
        excludeId: url.searchParams.get('id') || '',
      });
      sendJson(req, res, 200, {
        publishAt: slot ? slot.toISOString() : null,
        label: slot ? formatSlot(slot) : '',
      });
      return;
    }

    if (pathname === '/api/admin/preview' && method === 'POST') {
      const body = await readJsonBody(req, config.maxJsonBodyBytes);
      const site = await store.getSite();
      const html = renderArticlePreview(body, site);
      sendJson(req, res, 200, { html });
      return;
    }

    // Pages « Mon parcours », « Comprendre » et « Associations » (src/pages.js).
    if (pathname === '/api/admin/pages' && (method === 'GET' || method === 'HEAD')) {
      sendJson(req, res, 200, { pages: describePagesForEditing(await store.getSite()) });
      return;
    }
    const pageMatch = /^\/api\/admin\/pages\/(parcours|comprendre|associations)$/.exec(pathname);
    if (pageMatch && method === 'PUT') {
      const body = await readJsonBody(req, config.maxJsonBodyBytes);
      const site = await store.updatePage(pageMatch[1], body);
      contentSync?.schedule();
      sendJson(req, res, 200, { pages: describePagesForEditing(site) });
      return;
    }

    if (pathname === '/api/admin/site') {
      if (method === 'GET' || method === 'HEAD') {
        const site = await store.getSite();
        sendJson(req, res, 200, { site });
        return;
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req, config.maxJsonBodyBytes);
        const site = await store.updateSite(body);
        contentSync?.schedule();
        sendJson(req, res, 200, { site });
        return;
      }
    }

    if (pathname === '/api/admin/media' && method === 'POST') {
      const buffer = await readRawBuffer(
        req,
        config.maxUploadBytes,
        "L'image choisie dépasse la taille maximale autorisée de 5 Mo."
      );
      if (buffer.length === 0) {
        throw new store.StoreError(400, 'Le fichier envoyé est vide. Veuillez choisir une image valide.');
      }

      const detected = detectRasterImage(buffer);
      if (!detected) {
        throw new store.StoreError(
          400,
          "Ce format d'image n'est pas reconnu. Merci de choisir une image PNG, JPEG ou WebP."
        );
      }

      let rawFileName = String(req.headers['x-file-name'] || 'illustration');
      try {
        rawFileName = decodeURIComponent(rawFileName);
      } catch {
        // conserver le nom brut
      }
      const baseName = path.basename(rawFileName, path.extname(rawFileName));
      const cleanPrefix = slugify(baseName, 'illustration').slice(0, 50);
      const uniqueSuffix = crypto.randomUUID().slice(0, 8);
      const filename = `${cleanPrefix}-${uniqueSuffix}${detected.ext}`;

      await fs.mkdir(config.uploadsDir, { recursive: true });
      const targetPath = path.join(config.uploadsDir, filename);
      await fs.writeFile(targetPath, buffer);

      sendJson(req, res, 201, {
        url: `/uploads/${filename}`,
        filename,
      });
      return;
    }

    if (pathname === '/api/admin/export' && method === 'POST') {
      const site = await store.getSite();
      const result = await exportStaticSite({
        store,
        renderPage,
        publicDir: config.publicDir,
        exportDir: config.exportDir,
        uploadsDir: config.uploadsDir,
        dataDir: config.dataDir,
        publicUrl: site.publicUrl,
      });
      sendJson(req, res, 200, result);
      return;
    }

    if (pathname === '/api/admin/backup' && (method === 'GET' || method === 'HEAD')) {
      const bundle = await store.exportBackupBundle();
      sendJson(req, res, 200, bundle, {
        'Content-Disposition': 'attachment; filename="sauvegarde-entre-deux-souffles.json"',
      });
      return;
    }

    if (pathname === '/api/admin/backups' && (method === 'GET' || method === 'HEAD')) {
      const backups = await store.listBackups();
      sendJson(req, res, 200, { backups });
      return;
    }

    if (pathname === '/api/admin/restore' && method === 'POST') {
      const body = await readJsonBody(req, config.maxJsonBodyBytes);
      const result = await store.restoreBackup(body.filename);
      contentSync?.schedule();
      sendJson(req, res, 200, result);
      return;
    }

    sendJson(req, res, 404, {
      error: "Cette fonctionnalité n'est pas disponible à cette adresse.",
    });
  } catch (err) {
    if (err instanceof store.StoreError) {
      sendJson(req, res, err.statusCode || 400, { error: err.message });
      return;
    }
    sendJson(req, res, 500, {
      error: 'Un imprévu est survenu lors de l’enregistrement. Merci de réessayer.',
    });
  }
}

async function handleAccessForm(req, res, { pathname, auth }) {
  const site = await store.getSite();
  const secure = isSecureRequest(req);

  if (!isSameOriginRequest(req)) {
    let mode = 'connexion';
    if (!(await auth.isConfigured())) {
      mode = isLoopbackRequest(req) ? 'creation' : 'distant';
    }
    sendHtml(req, res, 403, renderAccessPage({
      site,
      mode,
      message: "Cette demande n'a pas été reconnue. Rouvrez l'Espace d'écriture et réessayez.",
      isError: true,
    }));
    return;
  }

  if (pathname === '/admin/deconnexion') {
    auth.logout(req);
    sendRedirect(req, res, '/admin', { 'Set-Cookie': buildClearedCookie({ secure }) });
    return;
  }

  const form = await readFormBody(req);
  const configured = await auth.isConfigured();

  if (pathname === '/admin/premier-acces') {
    if (!isLoopbackRequest(req)) {
      sendHtml(req, res, 403, renderAccessPage({ site, mode: 'distant' }));
      return;
    }
    if (configured) {
      sendRedirect(req, res, '/admin');
      return;
    }
    const result = await auth.setInitialPassword(form.get('mot_de_passe') || '', form.get('confirmation') || '');
    if (!result.ok) {
      sendHtml(req, res, 400, renderAccessPage({ site, mode: 'creation', message: result.error, isError: true }));
      return;
    }
    sendRedirect(req, res, '/admin', { 'Set-Cookie': buildSessionCookie(result.token, { secure }) });
    return;
  }

  // /admin/connexion
  if (!configured) {
    sendRedirect(req, res, '/admin');
    return;
  }
  const result = await auth.login(form.get('mot_de_passe') || '');
  if (result.ok) {
    sendRedirect(req, res, '/admin', { 'Set-Cookie': buildSessionCookie(result.token, { secure }) });
    return;
  }
  await waitMs(FAILED_LOGIN_DELAY_MS);
  if (result.locked) {
    const minutes = Math.max(1, Math.ceil((result.retryAfterMs || 0) / 60000));
    sendHtml(req, res, 429, renderAccessPage({
      site,
      mode: 'connexion',
      message: `Trop d'essais manqués : l'entrée est bloquée pendant ${minutes} minute${minutes > 1 ? 's' : ''}.`,
      isError: true,
    }), { 'Retry-After': String(Math.ceil((result.retryAfterMs || 0) / 1000)) });
    return;
  }
  const remaining = Number(result.remaining) || 0;
  sendHtml(req, res, 401, renderAccessPage({
    site,
    mode: 'connexion',
    message: `Mot de passe incorrect. Encore ${remaining} essai${remaining > 1 ? 's' : ''} avant un blocage de 15 minutes.`,
    isError: true,
  }));
}

export async function handleRequest(req, res, { config, url, auth, contentSync = null, localPublisher = null, fetchImpl, voice = null }) {
  const rawPathname = url?.pathname || '/';
  const pathname = normalizePathname(rawPathname);
  const method = (req.method || 'GET').toUpperCase();

  if (pathname.startsWith('/api/')) {
    await handleApiRequest(req, res, { config, url, pathname, method, auth, contentSync, localPublisher, fetchImpl, voice });
    return;
  }

  if (pathname === '/admin/connexion' || pathname === '/admin/premier-acces' || pathname === '/admin/deconnexion') {
    if (method !== 'POST' || !auth) {
      sendRedirect(req, res, '/admin');
      return;
    }
    await handleAccessForm(req, res, { pathname, auth });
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

  const staticMounts = [
    { prefix: '/styles/', baseDir: path.join(config.publicDir, 'styles') },
    { prefix: '/scripts/', baseDir: path.join(config.publicDir, 'scripts') },
    { prefix: '/assets/', baseDir: path.join(config.publicDir, 'assets') },
    { prefix: '/uploads/', baseDir: config.uploadsDir },
  ];

  if (rawPathname === '/favicon.svg' && (await tryServeStaticFile(req, res, config.publicDir, 'favicon.svg'))) {
    return;
  }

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

  if (pathname === '/admin') {
    if (!auth) {
      sendHtml(req, res, 503, renderAccessPage({ site: await store.getSite(), mode: 'distant' }));
      return;
    }
    if (!(await auth.isConfigured())) {
      const site = await store.getSite();
      if (isLoopbackRequest(req)) {
        sendHtml(req, res, 200, renderAccessPage({ site, mode: 'creation' }));
      } else {
        sendHtml(req, res, 403, renderAccessPage({ site, mode: 'distant' }));
      }
      return;
    }
    if (!auth.hasValidSession(req)) {
      sendHtml(req, res, 200, renderAccessPage({ site: await store.getSite(), mode: 'connexion' }));
      return;
    }
    const [site, allArticles, backups] = await Promise.all([
      store.getSite(),
      store.listArticles(),
      store.listBackups(),
    ]);
    const html = renderAdminPage
      ? renderAdminPage({ site, articles: allArticles, backups })
      : renderAdminPlaceholder(site);
    // Le micro n'est permis que sur l'Espace d'écriture, pour « À voix haute ».
    sendHtml(req, res, 200, html, { 'Permissions-Policy': ADMIN_PERMISSIONS_POLICY });
    return;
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

  if (pathname === '/mentions-legales' || pathname === '/confidentialite') {
    const html = renderPage({
      route: pathname,
      kind: pathname.slice(1),
      site,
      articles: publishedArticles,
      isStaticExport: false,
    });
    sendHtml(req, res, 200, html);
    return;
  }

  if (pathname === '/flux.xml') {
    const feed = buildRssFeed({ site, articles: publishedArticles });
    if (!feed) {
      await renderNotFound(req, res, site, publishedArticles);
      return;
    }
    res.writeHead(200, buildSecurityHeaders({
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'no-store',
    }));
    res.end(req.method === 'HEAD' ? undefined : feed);
    return;
  }

  await renderNotFound(req, res, site, publishedArticles);
}
