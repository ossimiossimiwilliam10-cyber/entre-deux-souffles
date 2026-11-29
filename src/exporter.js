/**
 * Générateur de site statique autonome en un clic.
 *
 * Produit dans le dossier cible (export/) une version intégralement pré-rendue
 * de toutes les pages publiques, thématiques, récits publiés et illustrations,
 * en excluant strictement les brouillons ainsi que l'espace privé d'écriture.
 * Utilise un répertoire de préparation temporaire avant bascule atomique.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getConfig } from './config.js';
import { escapeHtml, formatInlineText, isSafeSlug, sanitizeUrl } from './sanitize.js';
import { isPagePersonalized } from './pages.js';
import { hasRealPublishedArticle, isSeededSampleArticle } from './samples.js';
import {
  basePathOf,
  buildRssFeed,
  buildSitemap,
  normalizePublicUrl,
  rewriteInternalUrls,
} from './seo.js';
import * as defaultStore from './store.js';

function normalizePathForComparison(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isExcludedAssetEntry(name, isDirectory) {
  if (!name) {
    return true;
  }
  const lower = name.toLowerCase();
  if (lower.startsWith('.')) {
    return true;
  }
  if (lower === 'thumbs.db' || lower === '.ds_store' || lower.endsWith('.tmp')) {
    return true;
  }
  if (isDirectory && (/^admin([-_.]|$)/i.test(name) || /^api([-_.]|$)/i.test(name))) {
    return true;
  }
  if (!isDirectory && (/^admin/i.test(name) || /^api([-_.]|$)/i.test(name))) {
    return true;
  }
  return false;
}

function isContainedIn(baseDir, targetPath) {
  const resolvedBase = normalizePathForComparison(baseDir);
  const resolvedTarget = normalizePathForComparison(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function copyFilteredDirectory(sourceDir, destDir, { excludeAdminApi = false } = {}) {
  let count = 0;
  let entries;
  try {
    entries = await fs.readdir(sourceDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') {
      return 0;
    }
    throw err;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }

    const name = entry.name;
    const lower = name.toLowerCase();
    if (lower.startsWith('.') || lower === 'thumbs.db' || lower.endsWith('.tmp')) {
      continue;
    }

    if (excludeAdminApi && isExcludedAssetEntry(name, entry.isDirectory())) {
      continue;
    }

    const srcPath = path.join(sourceDir, name);
    const dstPath = path.join(destDir, name);

    if (entry.isDirectory()) {
      const subCount = await copyFilteredDirectory(srcPath, dstPath, { excludeAdminApi });
      count += subCount;
    } else if (entry.isFile()) {
      await fs.mkdir(path.dirname(dstPath), { recursive: true });
      await fs.copyFile(srcPath, dstPath);
      count += 1;
    }
  }

  return count;
}

function renderFallbackBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return '';
  }

  return blocks
    .map((block) => {
      if (!block || typeof block !== 'object') {
        return '';
      }
      switch (block.type) {
        case 'heading':
          return `<h2>${formatInlineText(block.text)}</h2>`;
        case 'paragraph':
          return `<p>${formatInlineText(block.text, { lineBreaks: true })}</p>`;
        case 'quote': {
          const attribution = block.attribution
            ? `<cite>${escapeHtml(block.attribution)}</cite>`
            : '';
          return `<blockquote><p>${formatInlineText(block.text, { lineBreaks: true })}</p>${attribution}</blockquote>`;
        }
        case 'callout': {
          const title = block.title ? `<h3>${escapeHtml(block.title)}</h3>` : '';
          const body = block.text ? `<p>${formatInlineText(block.text, { lineBreaks: true })}</p>` : '';
          return `<aside class="callout">${title}${body}</aside>`;
        }
        case 'list': {
          const items = Array.isArray(block.items)
            ? block.items.map((item) => `<li>${formatInlineText(item)}</li>`).join('')
            : '';
          return items ? `<ul>${items}</ul>` : '';
        }
        case 'image': {
          const safeUrl = sanitizeUrl(block.url, { allowExternal: false });
          if (!safeUrl) {
            return '';
          }
          const alt = escapeHtml(block.alt || '');
          const caption = block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : '';
          return `<figure><img src="${escapeHtml(safeUrl)}" alt="${alt}">${caption}</figure>`;
        }
        default:
          return '';
      }
    })
    .join('\n');
}

function renderFallbackArticleList(articles) {
  if (!Array.isArray(articles) || articles.length === 0) {
    return '<p>Aucun carnet publié pour le moment.</p>';
  }
  const items = articles
    .map((article) => {
      const safeSlug = isSafeSlug(article.slug) ? article.slug : '';
      const href = safeSlug ? `/articles/${escapeHtml(safeSlug)}` : '/articles';
      return `<article>
        <h2><a href="${href}">${escapeHtml(article.title)}</a></h2>
        ${article.excerpt ? `<p>${escapeHtml(article.excerpt)}</p>` : ''}
      </article>`;
    })
    .join('\n');
  return `<section>${items}</section>`;
}

function defaultFallbackRenderPage(pageSpec) {
  const site = pageSpec.site || {};
  const blogTitle = escapeHtml(site.blogTitle || 'Entre deux souffles');
  const tagline = escapeHtml(site.tagline || '');
  let pageTitle = blogTitle;
  let mainHtml = '';

  switch (pageSpec.kind) {
    case 'home':
      mainHtml = `<h1>${blogTitle}</h1>${tagline ? `<p>${tagline}</p>` : ''}${renderFallbackArticleList(pageSpec.articles)}`;
      break;
    case 'articles':
      pageTitle = `Les carnets — ${blogTitle}`;
      mainHtml = `<h1>Les carnets</h1>${renderFallbackArticleList(pageSpec.articles)}`;
      break;
    case 'theme': {
      const label = escapeHtml(pageSpec.category?.label || 'Thématique');
      const desc = pageSpec.category?.description ? `<p>${escapeHtml(pageSpec.category.description)}</p>` : '';
      pageTitle = `${label} — ${blogTitle}`;
      mainHtml = `<h1>${label}</h1>${desc}${renderFallbackArticleList(pageSpec.themeArticles)}`;
      break;
    }
    case 'article': {
      const article = pageSpec.article || {};
      pageTitle = `${escapeHtml(article.title || 'Article')} — ${blogTitle}`;
      const subtitle = article.subtitle ? `<p class="subtitle">${escapeHtml(article.subtitle)}</p>` : '';
      const note = article.authorNote ? `<p class="author-note">${escapeHtml(article.authorNote)}</p>` : '';
      const support = article.showSupportBanner
        ? '<aside class="support-banner"><p>Besoin de parler maintenant ? Appelez le <strong>3114</strong> (24h/24, gratuit, confidentiel) ou le <strong>15 / 112</strong> en cas d\'urgence.</p></aside>'
        : '';
      mainHtml = `<article>
        <h1>${escapeHtml(article.title || '')}</h1>
        ${subtitle}
        ${support}
        ${renderFallbackBlocks(article.blocks)}
        ${note}
      </article>`;
      break;
    }
    case 'comprendre':
      pageTitle = `Comprendre l'endométriose — ${blogTitle}`;
      mainHtml = `<h1>Comprendre l'endométriose</h1><p>Des repères simples pour mieux comprendre l'endométriose et ses impacts au quotidien.</p>`;
      break;
    case 'about':
      pageTitle = `${escapeHtml(site.aboutTitle || 'Mon parcours')} — ${blogTitle}`;
      mainHtml = `<h1>${escapeHtml(site.aboutTitle || 'Mon parcours')}</h1>${renderFallbackBlocks(site.aboutBlocks)}`;
      break;
    case 'resources':
      pageTitle = `Associations &amp; repères — ${blogTitle}`;
      mainHtml = `<h1>Associations et repères</h1><ul><li><strong>EndoFrance</strong> — Association française de lutte contre l'endométriose</li><li><strong>EndoMind</strong> — Sensibilisation, soutien et recherche</li></ul>`;
      break;
    case 'not-found':
    default:
      pageTitle = `Page introuvable — ${blogTitle}`;
      mainHtml = `<h1>Cette page est introuvable</h1><p>Le texte demandé n'est peut-être plus disponible. <a href="/">Revenir à l'accueil</a>.</p>`;
      break;
  }

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${pageTitle}</title>
  <link rel="stylesheet" href="/styles/main.css">
</head>
<body>
  <header>
    <nav aria-label="Navigation principale">
      <a href="/">${blogTitle}</a>
      <a href="/articles">Les carnets</a>
      <a href="/comprendre">Comprendre</a>
      <a href="/a-propos">À propos</a>
      <a href="/ressources">Ressources</a>
    </nav>
  </header>
  <main>
    ${mainHtml}
  </main>
  <footer>
    <p>${blogTitle}</p>
  </footer>
</body>
</html>
`;
}

async function writeExportPage(stagingDir, relativeFilePath, html) {
  const targetPath = path.join(stagingDir, relativeFilePath);
  if (!isContainedIn(stagingDir, targetPath)) {
    throw new Error("Chemin d'export invalide.");
  }
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, html, 'utf8');
  return 1;
}

async function moveOrCopyDirContents(srcDir, dstDir) {
  await fs.mkdir(dstDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await moveOrCopyDirContents(srcPath, dstPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, dstPath);
    }
  }
}

async function replaceDirectoryContentsInPlace(targetDir, stagingDir) {
  const existing = await fs.readdir(targetDir, { withFileTypes: true });
  for (const entry of existing) {
    await fs.rm(path.join(targetDir, entry.name), { recursive: true, force: true });
  }
  await moveOrCopyDirContents(stagingDir, targetDir);
}

/**
 * Pages ouvertes au référencement : rien tant qu'aucun vrai article n'est publié, puis l'accueil,
 * les listes, les thèmes qui ont un vrai article, les vrais articles et les pages légales. Les
 * pages et textes d'exemple n'y figurent jamais.
 */
function collectSitemapEntries(site, publishedArticles) {
  if (!hasRealPublishedArticle(publishedArticles)) {
    return [];
  }
  const realArticles = publishedArticles.filter((article) => !isSeededSampleArticle(article));
  const lastUpdate = realArticles
    .map((article) => article.updatedAt || article.publishedAt)
    .filter(Boolean)
    .sort()
    .pop();
  const categories = Array.isArray(site?.categories) ? site.categories : [];
  return [
    { route: '/', lastmod: lastUpdate },
    { route: '/articles', lastmod: lastUpdate },
    ...categories
      .filter((cat) => cat && isSafeSlug(cat.slug) && realArticles.some((a) => a.category === cat.slug))
      .map((cat) => ({ route: `/themes/${cat.slug}` })),
    ...realArticles
      .filter((article) => isSafeSlug(article.slug))
      .map((article) => ({ route: `/articles/${article.slug}`, lastmod: article.updatedAt || article.publishedAt })),
    // Les pages « Comprendre », « Mon parcours » et « Associations » une fois écrites par l'autrice.
    ...[['comprendre', '/comprendre'], ['parcours', '/a-propos'], ['associations', '/ressources']]
      .filter(([key]) => isPagePersonalized(site, key))
      .map(([, route]) => ({ route })),
    { route: '/mentions-legales' },
    { route: '/confidentialite' },
  ];
}

export async function exportStaticSite({
  store = defaultStore,
  renderPage,
  publicDir,
  exportDir,
  uploadsDir,
  dataDir,
  publicUrl = '',
  buildDate = null,
  now = Date.now(),
} = {}) {
  // Avec une adresse publique, les liens internes prennent son sous-dossier et le flux RSS, le
  // plan du site et robots.txt sont produits ; sans elle, l'export reste à la racine.
  const cleanPublicUrl = normalizePublicUrl(publicUrl);
  const basePath = basePathOf(cleanPublicUrl);
  const cfg = getConfig();
  const resolvedPublicDir = path.resolve(publicDir ?? cfg.publicDir);
  const resolvedExportDir = path.resolve(exportDir ?? cfg.exportDir);
  const resolvedDataDir = path.resolve(dataDir ?? cfg.dataDir);
  const resolvedUploadsDir = path.resolve(
    uploadsDir ?? (dataDir ? path.join(resolvedDataDir, 'uploads') : cfg.uploadsDir)
  );
  const resolvedStore = store || defaultStore;
  const pageRenderer = typeof renderPage === 'function' ? renderPage : defaultFallbackRenderPage;

  // Destructive-target guard (bidirectional containment + filesystem root)
  const normalizedExport = normalizePathForComparison(resolvedExportDir);
  const exportRoot = normalizePathForComparison(path.parse(resolvedExportDir).root);
  if (normalizedExport === exportRoot) {
    throw new Error("Le dossier d'export choisi ne peut pas être utilisé en toute sécurité.");
  }

  const protectedTargets = [
    cfg.publicDir,
    cfg.uploadsDir,
    cfg.dataDir,
    resolvedPublicDir,
    resolvedUploadsDir,
    resolvedDataDir,
  ];
  if (path.basename(resolvedUploadsDir).toLowerCase() === 'uploads') {
    protectedTargets.push(path.dirname(resolvedUploadsDir));
  }

  const ancestorProtectedTargets = [
    cfg.projectRoot,
    ...protectedTargets,
  ];

  const descendantProtectedTargets = [
    ...protectedTargets,
    path.join(cfg.projectRoot, 'src'),
    path.join(cfg.projectRoot, 'tests'),
    path.join(cfg.projectRoot, '.git'),
    path.join(cfg.projectRoot, 'node_modules'),
  ];

  const violatesAncestor = ancestorProtectedTargets.some((target) => {
    const normalizedTarget = normalizePathForComparison(target);
    return normalizedExport === normalizedTarget || isContainedIn(resolvedExportDir, target);
  });

  const violatesDescendant = descendantProtectedTargets.some((target) => {
    const normalizedTarget = normalizePathForComparison(target);
    return normalizedExport === normalizedTarget || isContainedIn(target, resolvedExportDir);
  });

  if (violatesAncestor || violatesDescendant) {
    throw new Error("Le dossier d'export choisi ne peut pas être utilisé en toute sécurité.");
  }

  const site = await resolvedStore.getSite();
  // « now » : un article programmé paraît dès que son heure est passée.
  const rawArticles = await resolvedStore.listArticles({ status: 'published', now });
  const publishedArticles = Array.isArray(rawArticles)
    ? rawArticles.filter((article) => article && article.status === 'published')
    : [];

  const exportParentDir = path.dirname(resolvedExportDir);
  await fs.mkdir(exportParentDir, { recursive: true });

  const uniqueSuffix = `${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const stagingDir = path.join(exportParentDir, `.export-staging-${uniqueSuffix}`);
  const backupOldDir = `${resolvedExportDir}.old-${uniqueSuffix}`;

  await fs.mkdir(stagingDir, { recursive: true });

  let fileCount = 0;

  try {
    const renderAndWrite = async (relativeFilePath, pageSpec) => {
      const rendered = await pageRenderer({
        ...pageSpec,
        isStaticExport: true,
      });
      const html = typeof rendered === 'string'
        ? rendered
        : (rendered && typeof rendered.html === 'string' ? rendered.html : '');
      const finalHtml = cleanPublicUrl ? rewriteInternalUrls(html, basePath) : html;
      fileCount += await writeExportPage(stagingDir, relativeFilePath, finalHtml);
    };

    await renderAndWrite('index.html', {
      route: '/',
      kind: 'home',
      site,
      articles: publishedArticles,
    });

    await renderAndWrite(path.join('articles', 'index.html'), {
      route: '/articles',
      kind: 'articles',
      site,
      articles: publishedArticles,
    });

    await renderAndWrite(path.join('comprendre', 'index.html'), {
      route: '/comprendre',
      kind: 'comprendre',
      site,
      articles: publishedArticles,
    });

    await renderAndWrite(path.join('a-propos', 'index.html'), {
      route: '/a-propos',
      kind: 'about',
      site,
      articles: publishedArticles,
    });

    await renderAndWrite(path.join('ressources', 'index.html'), {
      route: '/ressources',
      kind: 'resources',
      site,
      articles: publishedArticles,
    });

    await renderAndWrite('404.html', {
      route: '/404',
      kind: 'not-found',
      site,
      articles: publishedArticles,
    });

    for (const legalKind of ['mentions-legales', 'confidentialite']) {
      await renderAndWrite(path.join(legalKind, 'index.html'), {
        route: `/${legalKind}`,
        kind: legalKind,
        site,
        articles: publishedArticles,
      });
    }

    if (cleanPublicUrl) {
      // Date du flux : celle du dernier article changé, pour qu'un site identique donne des
      // fichiers identiques (la mise en ligne ne repart que si quelque chose a vraiment changé).
      const latestChange = publishedArticles
        .map((article) => article.updatedAt || article.publishedAt)
        .filter((value) => value && !Number.isNaN(Date.parse(value)))
        .sort()
        .pop();
      const feedDate = buildDate || (latestChange ? new Date(latestChange) : null);
      const feed = buildRssFeed({ site, articles: publishedArticles, publicUrl: cleanPublicUrl, buildDate: feedDate });
      fileCount += await writeExportPage(stagingDir, 'flux.xml', feed);
      const sitemap = buildSitemap({
        publicUrl: cleanPublicUrl,
        entries: collectSitemapEntries(site, publishedArticles),
      });
      fileCount += await writeExportPage(stagingDir, 'sitemap.xml', sitemap);
      fileCount += await writeExportPage(
        stagingDir,
        'robots.txt',
        `User-agent: *\nAllow: /\n\nSitemap: ${cleanPublicUrl}/sitemap.xml\n`
      );
      // GitHub Pages : servir les fichiers tels quels, sans transformation.
      fileCount += await writeExportPage(stagingDir, '.nojekyll', '');
      // Adresse à soi (par exemple www.entredeuxsouffles.fr) : GitHub Pages la lit dans CNAME,
      // et l'oublie si le fichier manque après un envoi. Les autres hébergeurs l'ignorent.
      const host = new URL(cleanPublicUrl).hostname;
      if (!basePath && !host.endsWith('.github.io')) {
        fileCount += await writeExportPage(stagingDir, 'CNAME', `${host}\n`);
      }
    }

    const categories = Array.isArray(site?.categories) ? site.categories : [];
    for (const category of categories) {
      if (!category || !isSafeSlug(category.slug)) {
        continue;
      }
      const themeArticles = publishedArticles.filter((a) => a.category === category.slug);
      await renderAndWrite(path.join('themes', category.slug, 'index.html'), {
        route: `/themes/${category.slug}`,
        kind: 'theme',
        site,
        articles: publishedArticles,
        category,
        themeArticles,
      });
    }

    for (const article of publishedArticles) {
      if (!article || !isSafeSlug(article.slug)) {
        continue;
      }
      await renderAndWrite(path.join('articles', article.slug, 'index.html'), {
        route: `/articles/${article.slug}`,
        kind: 'article',
        site,
        articles: publishedArticles,
        article,
      });
    }

    fileCount += await copyFilteredDirectory(resolvedPublicDir, stagingDir, {
      excludeAdminApi: true,
    });

    fileCount += await copyFilteredDirectory(
      resolvedUploadsDir,
      path.join(stagingDir, 'uploads'),
      { excludeAdminApi: false }
    );

    if (!(await pathExists(resolvedExportDir))) {
      await fs.rename(stagingDir, resolvedExportDir);
    } else {
      let movedToBackup = false;
      try {
        await fs.rename(resolvedExportDir, backupOldDir);
        movedToBackup = true;
        await fs.rename(stagingDir, resolvedExportDir);
      } catch (err) {
        if (!movedToBackup && (err.code === 'EPERM' || err.code === 'EBUSY')) {
          await replaceDirectoryContentsInPlace(resolvedExportDir, stagingDir);
        } else {
          if (movedToBackup && !(await pathExists(resolvedExportDir))) {
            await fs.rename(backupOldDir, resolvedExportDir).catch(() => {});
          }
          throw err;
        }
      }
    }
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(backupOldDir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    ok: true,
    fileCount,
    exportDir: resolvedExportDir,
  };
}
