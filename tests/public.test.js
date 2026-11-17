import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.js';
import { exportStaticSite } from '../src/exporter.js';
import { computeReadingTime, escapeHtml, isSafeSlug } from '../src/sanitize.js';
import * as store from '../src/store.js';
import { COVER_PRESETS, renderBlocks, renderPage } from '../src/templates.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const tempDirs = [];

async function makeTempDir(prefix = 'eds-m2-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function copySeedData(targetDataDir) {
  await fs.mkdir(targetDataDir, { recursive: true });
  await fs.copyFile(
    path.join(PROJECT_ROOT, 'data', 'site.json'),
    path.join(targetDataDir, 'site.json')
  );
  await fs.copyFile(
    path.join(PROJECT_ROOT, 'data', 'articles.json'),
    path.join(targetDataDir, 'articles.json')
  );
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Public SSR routes & static assets (M2)', () => {
  it('serves all public SSR pages, filters, themes, articles, and static assets', async () => {
    const rootTmp = await makeTempDir('eds-ssr-');
    const dataDir = path.join(rootTmp, 'data');
    const exportDir = path.join(rootTmp, 'export');
    await copySeedData(dataDir);

    const { server, url } = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      exportDir,
    });

    try {
      // Home
      const homeRes = await fetch(`${url}/`);
      assert.equal(homeRes.status, 200);
      assert.match(homeRes.headers.get('content-type') || '', /text\/html/);
      assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(homeRes.headers.get('cache-control'), 'no-store');
      const homeHtml = await homeRes.text();
      assert.ok(homeHtml.includes('Entre deux souffles'));
      assert.ok(homeHtml.includes('Apprivoiser les jours moins lourds'));
      assert.ok(homeHtml.includes('3114'));
      assert.ok(homeHtml.includes('href="/admin"'));

      // HEAD on home
      const headHome = await fetch(`${url}/`, { method: 'HEAD' });
      assert.equal(headHome.status, 200);
      assert.equal(await headHome.text(), '');

      // Catalog
      const articlesRes = await fetch(`${url}/articles`);
      assert.equal(articlesRes.status, 200);
      const articlesHtml = await articlesRes.text();
      assert.ok(articlesHtml.includes('7 récits affichés'));
      assert.ok(articlesHtml.includes('parler-des-idees-sombres-sans-tabou'));

      // Filter by theme query param
      const filteredThemeRes = await fetch(`${url}/articles?theme=manque-de-repit`);
      assert.equal(filteredThemeRes.status, 200);
      const filteredThemeHtml = await filteredThemeRes.text();
      assert.ok(filteredThemeHtml.includes('1 récit affiché'));
      assert.ok(filteredThemeHtml.includes('quand-le-corps-ne-connait-plus-le-mode-pause-manque-de-repit'));
      assert.equal(filteredThemeHtml.includes('endometriose-expliquee-sans-jargon'), false);

      // Search query (accent-insensitive)
      const searchRes = await fetch(`${url}/articles?q=epuise`);
      assert.equal(searchRes.status, 200);
      const searchHtml = await searchRes.text();
      assert.ok(searchHtml.includes('courbatures') || searchHtml.includes('répit'));

      // All 6 theme routes
      const site = await store.getSite();
      for (const category of site.categories) {
        const themeRes = await fetch(`${url}/themes/${category.slug}`);
        assert.equal(themeRes.status, 200, `Theme ${category.slug} should return 200`);
        const themeHtml = await themeRes.text();
        assert.ok(themeHtml.includes(category.label));
      }

      // All 7 published articles
      const published = await store.listArticles({ status: 'published' });
      assert.equal(published.length, 7);
      for (const article of published) {
        const artRes = await fetch(`${url}/articles/${article.slug}`);
        assert.equal(artRes.status, 200, `Article ${article.slug} should return 200`);
        const artHtml = await artRes.text();
        assert.ok(artHtml.includes(escapeHtml(article.title)));
        assert.ok(artHtml.includes('data-reading-progress'));
        assert.ok(artHtml.includes('data-comfort-theme="soir"'));
        if (article.showSupportBanner) {
          assert.ok(artHtml.includes('id="soutien-3114"'));
          assert.ok(artHtml.includes('3114'));
          assert.ok(artHtml.includes('0800 235 236'));
        }
      }

      // /comprendre
      const comprendreRes = await fetch(`${url}/comprendre`);
      assert.equal(comprendreRes.status, 200);
      const comprendreHtml = await comprendreRes.text();
      assert.ok(comprendreHtml.includes('1 femme sur 10'));
      assert.ok(comprendreHtml.includes('7 ans'));
      assert.ok(comprendreHtml.includes('5 gestes concrets'));

      // /a-propos reflects dynamic site updates
      await store.updateSite({ aboutTitle: 'Un carnet vivant et personnel' });
      const aboutRes = await fetch(`${url}/a-propos`);
      assert.equal(aboutRes.status, 200);
      const aboutHtml = await aboutRes.text();
      assert.ok(aboutHtml.includes('Un carnet vivant et personnel'));

      // /ressources
      const resPage = await fetch(`${url}/ressources`);
      assert.equal(resPage.status, 200);
      const resHtml = await resPage.text();
      for (const marker of ['3114', '3114.fr', '09 72 39 40 50', '0800 235 236', '15', '112', 'endofrance.org', 'endomind.org']) {
        assert.ok(resHtml.includes(marker), `Expected ${marker} on /ressources`);
      }

      // /admin M2 placeholder
      const adminRes = await fetch(`${url}/admin`);
      assert.equal(adminRes.status, 200);
      const adminHtml = await adminRes.text();
      assert.ok(adminHtml.includes("Espace d&#39;écriture") || adminHtml.includes("Espace d'écriture"));

      // Static assets: CSS, JS, and all 7 covers
      const cssRes = await fetch(`${url}/styles/main.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
      assert.equal(cssRes.headers.get('x-content-type-options'), 'nosniff');

      const jsRes = await fetch(`${url}/scripts/blog.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /javascript/);

      for (const preset of COVER_PRESETS) {
        const svgRes = await fetch(`${url}${preset.imageUrl}`);
        assert.equal(svgRes.status, 200, `${preset.imageUrl} should return 200`);
        assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);
        const svgText = await svgRes.text();
        assert.ok(svgText.includes('<svg'));
      }

      // Upload serving check
      await fs.writeFile(path.join(dataDir, 'uploads', 'sample.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const uploadRes = await fetch(`${url}/uploads/sample.png`);
      assert.equal(uploadRes.status, 200);
      assert.match(uploadRes.headers.get('content-type') || '', /image\/png/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('hides drafts, returns friendly 404s, and blocks path traversal on static routes', async () => {
    const rootTmp = await makeTempDir('eds-404-');
    const dataDir = path.join(rootTmp, 'data');
    const exportDir = path.join(rootTmp, 'export');
    await copySeedData(dataDir);

    const { server, url } = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      exportDir,
    });

    try {
      const draft = await store.createArticle({
        title: 'Brouillon confidentiel secret',
        category: 'vivre-avec',
        status: 'draft',
        blocks: [{ type: 'paragraph', text: 'Texte encore privé.' }],
      });

      const draftRes = await fetch(`${url}/articles/${draft.slug}`);
      assert.equal(draftRes.status, 404);

      const homeHtml = await (await fetch(`${url}/`)).text();
      assert.equal(homeHtml.includes('Brouillon confidentiel secret'), false);

      const listHtml = await (await fetch(`${url}/articles`)).text();
      assert.equal(listHtml.includes('Brouillon confidentiel secret'), false);

      const unknownThemeRes = await fetch(`${url}/themes/theme-inconnu`);
      assert.equal(unknownThemeRes.status, 404);

      const notFoundRes = await fetch(`${url}/page-inexistante-xyz`);
      assert.equal(notFoundRes.status, 404);
      const notFoundHtml = await notFoundRes.text();
      assert.ok(notFoundHtml.includes('href="/"'));

      const traversalRes = await fetch(`${url}/assets/%2e%2e/package.json`);
      assert.equal(traversalRes.status, 404);

      const trailingSlashAssetRes = await fetch(`${url}/assets/covers/aube-terracotta.svg/`);
      assert.equal(trailingSlashAssetRes.status, 404);

      const trailingSlashCssRes = await fetch(`${url}/styles/main.css/`);
      assert.equal(trailingSlashCssRes.status, 404);

      const badMethodRes = await fetch(`${url}/articles`, { method: 'POST' });
      assert.equal(badMethodRes.status, 405);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('escapes HTML and unsafe URLs across SSR pages and blocks', async () => {
    const rootTmp = await makeTempDir('eds-xss-');
    const dataDir = path.join(rootTmp, 'data');
    const exportDir = path.join(rootTmp, 'export');
    await copySeedData(dataDir);

    const { server, url } = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      exportDir,
    });

    try {
      const payload = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
      await store.updateSite({
        blogTitle: `Titre ${payload}`,
        tagline: `Sous-titre ${payload}`,
        aboutTitle: `À propos ${payload}`,
        aboutBlocks: [{ id: 'x1', type: 'paragraph', text: `Paragraphe ${payload}` }],
      });

      const article = await store.createArticle({
        title: `Article ${payload}`,
        subtitle: `Sub ${payload}`,
        excerpt: `Excerpt ${payload}`,
        category: 'vivre-avec',
        status: 'published',
        authorNote: `Note ${payload}`,
        blocks: [
          { id: 'b1', type: 'paragraph', text: `Para ${payload}` },
          { id: 'b2', type: 'heading', text: `Head ${payload}` },
          { id: 'b3', type: 'quote', text: `Quote ${payload}`, attribution: `Attr ${payload}` },
          { id: 'b4', type: 'callout', title: `Call ${payload}`, text: `Body ${payload}` },
          { id: 'b5', type: 'list', items: [`Item ${payload}`] },
        ],
      });

      for (const route of ['/', '/articles', '/a-propos', `/articles/${article.slug}`]) {
        const html = await (await fetch(`${url}${route}`)).text();
        assert.equal(html.includes('<script>alert'), false, `Raw <script> found on ${route}`);
        assert.equal(html.includes('<img src=x'), false, `Raw <img src=x found on ${route}`);
        assert.equal(html.includes('javascript:alert'), false, `Raw javascript: found on ${route}`);
        assert.ok(html.includes('&lt;script&gt;'), `Expected escaped script tag on ${route}`);
        assert.ok(html.includes('&lt;img src=x'), `Expected escaped img tag on ${route}`);
      }

      const blocksHtml = renderBlocks([
        { type: 'image', url: 'javascript:alert(1)', alt: payload, caption: payload },
        { type: 'image', url: '/uploads/ok.png" onclick="alert(1)', alt: 'test' },
      ]);
      assert.equal(blocksHtml, '');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('Static export integration & seed integrity (M2)', () => {
  it('exports all public pages via src/exporter.js without /admin or /api/ references', async () => {
    const rootTmp = await makeTempDir('eds-export-m2-');
    const dataDir = path.join(rootTmp, 'data');
    const exportDir = path.join(rootTmp, 'export');
    await copySeedData(dataDir);
    await store.initStore({ dataDir });

    await store.createArticle({
      title: 'Brouillon invisible export',
      category: 'vivre-avec',
      status: 'draft',
      blocks: [{ type: 'paragraph', text: 'Ne doit pas apparaître.' }],
    });

    const result = await exportStaticSite({
      store,
      renderPage,
      publicDir: path.join(PROJECT_ROOT, 'public'),
      exportDir,
      uploadsDir: path.join(dataDir, 'uploads'),
      dataDir,
    });

    assert.equal(result.ok, true);
    assert.ok(result.fileCount > 15);

    const expectedHtmlFiles = [
      'index.html',
      path.join('articles', 'index.html'),
      path.join('comprendre', 'index.html'),
      path.join('a-propos', 'index.html'),
      path.join('ressources', 'index.html'),
      '404.html',
      path.join('themes', 'comprendre-endometriose', 'index.html'),
      path.join('themes', 'idees-sombres', 'index.html'),
      path.join('articles', 'endometriose-expliquee-sans-jargon', 'index.html'),
      path.join('articles', 'parler-des-idees-sombres-sans-tabou', 'index.html'),
    ];

    for (const rel of expectedHtmlFiles) {
      const html = await fs.readFile(path.join(exportDir, rel), 'utf8');
      assert.equal(html.includes('/admin'), false, `Found /admin in exported ${rel}`);
      assert.equal(html.includes('/api/'), false, `Found /api/ in exported ${rel}`);
      assert.equal(html.includes('Brouillon invisible export'), false, `Found draft in exported ${rel}`);
    }

    const exportedArticlesHtml = await fs.readFile(path.join(exportDir, 'articles', 'index.html'), 'utf8');
    assert.ok(exportedArticlesHtml.includes('data-static-export="true"'));
    assert.ok(exportedArticlesHtml.includes('data-static-empty-state'));
    assert.ok(exportedArticlesHtml.includes('data-static-reset'));

    await fs.access(path.join(exportDir, 'styles', 'main.css'));
    await fs.access(path.join(exportDir, 'scripts', 'blog.js'));
    for (const preset of COVER_PRESETS) {
      const filename = path.basename(preset.imageUrl);
      await fs.access(path.join(exportDir, 'assets', 'covers', filename));
    }
  });

  it('validates data/site.json, data/articles.json, offline CSS/SVG palette rules, and R4 compliance', async () => {
    const site = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'site.json'), 'utf8'));
    const articlesDoc = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'articles.json'), 'utf8'));

    assert.equal(site.version, 1);
    assert.equal(site.categories.length, 6);
    assert.equal(articlesDoc.version, 1);
    assert.equal(articlesDoc.articles.length, 7);

    const featuredCount = articlesDoc.articles.filter((a) => a.featured).length;
    assert.equal(featuredCount, 1);

    for (const article of articlesDoc.articles) {
      assert.equal(article.status, 'published');
      assert.equal(isSafeSlug(article.slug), true);
      assert.equal(article.readingTimeMinutes, computeReadingTime(article.blocks));
      assert.equal(Number.isNaN(new Date(article.publishedAt).getTime()), false);
      if (article.category === 'idees-sombres') {
        assert.equal(article.showSupportBanner, true);
      }
      const coverRel = article.cover.imageUrl.replace(/^\//, '');
      await fs.access(path.join(PROJECT_ROOT, 'public', coverRel));
    }

    // Design tokens: zero raw white/black in main.css & covers/*.svg, zero external font/script URLs
    const css = await fs.readFile(path.join(PROJECT_ROOT, 'public', 'styles', 'main.css'), 'utf8');
    const cssWithoutSvgNs = css.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '');
    assert.equal(/#(?:ffffff|fff|000000|000)\b/i.test(css), false);
    assert.equal(/https?:\/\//i.test(cssWithoutSvgNs), false);

    // WCAG 2.1 AA contrast (>= 4.5:1) parsed from main.css for papier & soir terracotta tokens/buttons
    const srgbChannel = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const relativeLuminance = (hex) => {
      const r = srgbChannel(parseInt(hex.slice(1, 3), 16));
      const g = srgbChannel(parseInt(hex.slice(3, 5), 16));
      const b = srgbChannel(parseInt(hex.slice(5, 7), 16));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrastRatio = (hexA, hexB) => {
      const [l1, l2] = [relativeLuminance(hexA), relativeLuminance(hexB)].sort((a, b) => b - a);
      return (l1 + 0.05) / (l2 + 0.05);
    };
    const parseCssBlockVar = (blockText, varName) => {
      const match = blockText.match(new RegExp(`${varName}:\\s*(#[0-9A-Fa-f]{6})\\b`));
      assert.ok(match, `Missing ${varName} in CSS block`);
      return match[1];
    };

    const papierBlock = css.match(/:root,\s*html\[data-reading-theme="papier"\]\s*\{([\s\S]*?)\}/);
    assert.ok(papierBlock, 'Missing papier theme block in main.css');
    const papierBgPaper = parseCssBlockVar(papierBlock[1], '--bg-paper');
    const papierBgParchment = parseCssBlockVar(papierBlock[1], '--bg-parchment');
    const papierBgRose = parseCssBlockVar(papierBlock[1], '--bg-rose-support');
    const papierInkOnAccent = parseCssBlockVar(papierBlock[1], '--ink-on-accent');
    const papierTerracotta = parseCssBlockVar(papierBlock[1], '--accent-terracotta');
    const papierTerracottaHover = parseCssBlockVar(papierBlock[1], '--accent-terracotta-hover');

    for (const surface of [papierBgPaper, papierBgParchment, papierBgRose, papierInkOnAccent]) {
      assert.ok(
        contrastRatio(papierTerracotta, surface) >= 4.5,
        `Papier --accent-terracotta (${papierTerracotta}) vs ${surface} below 4.5:1`
      );
      assert.ok(
        contrastRatio(papierTerracottaHover, surface) >= 4.5,
        `Papier --accent-terracotta-hover (${papierTerracottaHover}) vs ${surface} below 4.5:1`
      );
    }

    const soirBtnMatch = css.match(/html\[data-reading-theme="soir"\]\s*\.btn-primary\s*\{([\s\S]*?)\}/);
    const soirBtnHoverMatch = css.match(/html\[data-reading-theme="soir"\]\s*\.btn-primary:hover\s*\{([\s\S]*?)\}/);
    assert.ok(soirBtnMatch && soirBtnHoverMatch, 'Missing soir .btn-primary rules in main.css');
    for (const btnBlock of [soirBtnMatch[1], soirBtnHoverMatch[1]]) {
      const bgMatch = btnBlock.match(/(?:^|[\s;])background:\s*(#[0-9A-Fa-f]{6})\b/);
      const fgMatch = btnBlock.match(/(?:^|[\s;])color:\s*(#[0-9A-Fa-f]{6})\b/);
      assert.ok(bgMatch && fgMatch, 'Missing background/color in soir .btn-primary rule');
      assert.ok(
        contrastRatio(fgMatch[1], bgMatch[1]) >= 4.5,
        `Soir button contrast (${fgMatch[1]} on ${bgMatch[1]}) below 4.5:1`
      );
    }

    const comfortBtnBlock = css.match(/\.comfort-btn\s*\{([\s\S]*?)\}/);
    assert.ok(comfortBtnBlock && /min-height:\s*44px\b/.test(comfortBtnBlock[1]), '.comfort-btn must enforce min-height: 44px');

    for (const preset of COVER_PRESETS) {
      const svgPath = path.join(PROJECT_ROOT, 'public', preset.imageUrl.replace(/^\//, ''));
      const svg = await fs.readFile(svgPath, 'utf8');
      const svgWithoutNs = svg.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '');
      assert.equal(/#(?:ffffff|fff|000000|000)\b/i.test(svg), false, `Raw black/white in ${preset.id}`);
      assert.equal(/https?:\/\//i.test(svgWithoutNs), false, `External URL in ${preset.id}`);
      assert.equal(/<script\b/i.test(svg), false, `<script> in ${preset.id}`);
      assert.equal(/<text\b/i.test(svg), false, `<text> in ${preset.id}`);
    }

    // Dynamic R4 scan across M2 files
    const tokenA = String.fromCharCode(97, 105);
    const tokenI = String.fromCharCode(105, 97);
    const forbiddenPatterns = [
      new RegExp(['vibe', 'coding'].join('\\s*'), 'i'),
      new RegExp(['genere', 'par', tokenI].join('\\s+'), 'i'),
      new RegExp(['généré', 'par', tokenI].join('\\s+'), 'i'),
      new RegExp(['generated', 'by', tokenA].join('\\s+'), 'i'),
      new RegExp(['intelligence', 'artificielle'].join('\\s+'), 'i'),
      new RegExp(['chat', 'gpt'].join(''), 'i'),
      new RegExp(['clau', 'de'].join(''), 'i'),
      new RegExp(['gem', 'ini'].join(''), 'i'),
      new RegExp(['open', tokenA].join(''), 'i'),
      new RegExp(['anthro', 'pic'].join(''), 'i'),
      new RegExp(['co', 'pilot'].join(''), 'i'),
      new RegExp(`\\b${['l', 'l', 'm'].join('')}\\b`, 'i'),
      new RegExp(`\\b${tokenA}\\b`, 'i'),
      new RegExp(`\\b${tokenI}\\b`, 'i'),
    ];

    const filesToScan = [
      'package.json',
      'src/templates.js',
      'src/routes.js',
      'public/styles/main.css',
      'public/scripts/blog.js',
      'data/site.json',
      'data/articles.json',
      'tests/public.test.js',
      ...COVER_PRESETS.map((p) => `public${p.imageUrl}`),
    ];

    for (const relPath of filesToScan) {
      const content = await fs.readFile(path.join(PROJECT_ROOT, relPath), 'utf8');
      for (const regex of forbiddenPatterns) {
        assert.equal(regex.test(content), false, `Forbidden pattern ${regex} matched in ${relPath}`);
      }
    }
  });
});
