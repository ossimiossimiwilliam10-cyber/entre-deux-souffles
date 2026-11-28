import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { getConfig, loadConfig, MAX_UPLOAD_BYTES, PROJECT_ROOT } from '../src/config.js';
import { exportStaticSite } from '../src/exporter.js';
import {
  computeReadingTime,
  escapeHtml,
  formatInlineText,
  isSafeSlug,
  safeResolvePath,
  sanitizeUrl,
  slugify,
} from '../src/sanitize.js';
import * as store from '../src/store.js';
import { startServer } from '../server.js';

const tempDirs = [];

async function makeTempDir(prefix = 'eds-unit-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('config.js', () => {
  it('provides expected defaults and constants', () => {
    assert.equal(MAX_UPLOAD_BYTES, 5 * 1024 * 1024);
    const cfg = getConfig({});
    assert.equal(cfg.port, 3000);
    assert.equal(cfg.host, '127.0.0.1');
    // Les vraies données vivent hors du dépôt (public) ; data/ ne garde que les textes d'exemple.
    assert.equal(cfg.dataDir, path.join(PROJECT_ROOT, '.donnees'));
    assert.equal(cfg.localDir, path.join(PROJECT_ROOT, '.local'));
    assert.equal(cfg.exportDir, path.join(PROJECT_ROOT, 'export'));
    assert.equal(cfg.publicDir, path.join(PROJECT_ROOT, 'public'));
    assert.equal(cfg.maxUploadBytes, 5 * 1024 * 1024);
    assert.equal(cfg.maxJsonBodyBytes, 2 * 1024 * 1024);
    assert.equal(cfg.maxBackups, 20);
  });

  it('supports ephemeral port 0 and env overrides', () => {
    const cfgZero = getConfig({ PORT: '0' });
    assert.equal(cfgZero.port, 0);

    const cfgOverride = loadConfig({ port: 0, host: '127.0.0.1' });
    assert.equal(cfgOverride.port, 0);

    const custom = getConfig({
      PORT: '4123',
      HOST: '0.0.0.0',
      BLOG_DATA_DIR: path.join(os.tmpdir(), 'custom-data'),
      EXPORT_DIR: path.join(os.tmpdir(), 'custom-export'),
      PUBLIC_DIR: path.join(os.tmpdir(), 'custom-public'),
    });
    assert.equal(custom.port, 4123);
    assert.equal(custom.host, '0.0.0.0');
    assert.equal(custom.dataDir, path.resolve(path.join(os.tmpdir(), 'custom-data')));
    assert.equal(custom.exportDir, path.resolve(path.join(os.tmpdir(), 'custom-export')));
    assert.equal(custom.publicDir, path.resolve(path.join(os.tmpdir(), 'custom-public')));
  });

  it('falls back to port 3000 on invalid PORT values', () => {
    for (const badPort of ['abc', '-5', '99999', '3000abc', '3.14']) {
      assert.equal(getConfig({ PORT: badPort }).port, 3000);
    }
  });
});

describe('sanitize.js', () => {
  it('escapeHtml escapes special characters in a single pass', () => {
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
    assert.equal(escapeHtml(42), '42');
    assert.equal(
      escapeHtml(`<a href="x" title='y'>&lt;test&gt;</a>`),
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;lt;test&amp;gt;&lt;/a&gt;'
    );
  });

  it('sanitizeUrl permits safe local/external URLs and rejects dangerous schemes', () => {
    assert.equal(sanitizeUrl('/uploads/photo-1.jpg'), '/uploads/photo-1.jpg');
    assert.equal(sanitizeUrl('/assets/covers/aube.svg'), '/assets/covers/aube.svg');
    assert.equal(sanitizeUrl('https://endofrance.org/infos'), 'https://endofrance.org/infos');

    const badUrls = [
      '',
      'javascript:alert(1)',
      'java\tscript:alert(1)',
      '\u0000javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.example/a.png',
      '/uploads/../secret.json',
      '/uploads/%2e%2e/secret.json',
      '/uploads/%252e%252e%252fsecret',
      '/assets/%252E%252E%255Csecret',
      '/uploads/x"onerror="alert(1)',
      "/uploads/x'onerror='alert(1)",
      '/uploads/x<script>',
      '/uploads/x%22test.png',
      'C:\\Windows\\win.ini',
      'relative/path.png',
    ];
    for (const url of badUrls) {
      assert.equal(sanitizeUrl(url), '', `Expected rejection for ${url}`);
    }
  });

  it('formatInlineText neutralizes XSS while formatting safe emphasis', () => {
    const xss = formatInlineText(
      '<script>alert(1)</script> <img src=x onerror=alert(1)> <svg onload=alert(1)> <strong onclick="alert(1)">clic</strong>'
    );
    assert.equal(xss.includes('<script'), false);
    assert.equal(xss.includes('<img'), false);
    assert.equal(xss.includes('<svg'), false);
    assert.equal(xss.includes('<strong onclick'), false);
    assert.match(xss, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(xss, /&lt;img src=x onerror=alert\(1\)&gt;/);

    assert.equal(
      formatInlineText('Un texte **très important**, *doux* et ***essentiel***.'),
      'Un texte <strong>très important</strong>, <em>doux</em> et <strong><em>essentiel</em></strong>.'
    );
    assert.equal(
      formatInlineText('**a *b* c**'),
      '<strong>a <em>b</em> c</strong>'
    );
    assert.equal(formatInlineText('2 * 3 * 4'), '2 * 3 * 4');
    assert.equal(formatInlineText('<strong>déjà</strong>'), '<strong>déjà</strong>');
  });

  it('slugify handles French accents, ligatures, punctuation, and fallback', () => {
    assert.equal(
      slugify("L'endométriose : cœur, œuf, æther & répit !"),
      'l-endometriose-coeur-oeuf-aether-repit'
    );
    assert.equal(slugify('??? --- !!!'), 'article');
    assert.equal(slugify('??', 'vide'), 'vide');
    const longSlug = slugify('mot-'.repeat(60));
    assert.ok(longSlug.length <= 100);
    assert.equal(longSlug.endsWith('-'), false);
  });

  it('isSafeSlug enforces safe route slugs', () => {
    assert.equal(isSafeSlug('mon-premier-carnet-2026'), true);
    assert.equal(isSafeSlug('admin'), false);
    assert.equal(isSafeSlug('api'), false);
    assert.equal(isSafeSlug('../secret'), false);
    assert.equal(isSafeSlug(''), false);
  });

  it('computeReadingTime calculates minimum 1 min and scales across blocks', () => {
    assert.equal(computeReadingTime([]), 1);
    assert.equal(computeReadingTime([{ type: 'paragraph', text: 'Bonjour.' }]), 1);

    const words450 = Array.from({ length: 450 }, () => 'mot').join(' ');
    const minutes = computeReadingTime([
      { type: 'heading', text: 'Titre court' },
      { type: 'paragraph', text: words450 },
      { type: 'quote', text: 'Une phrase', attribution: 'Autrice' },
      { type: 'callout', title: 'Repère', text: 'Un repère utile' },
      { type: 'list', items: ['Point un', 'Point deux'] },
    ]);
    assert.equal(minutes, 3);
  });

  it('safeResolvePath prevents traversal, null bytes, and drive escapes', () => {
    const base = path.join(os.tmpdir(), 'eds-safe-root');
    assert.equal(
      safeResolvePath(base, 'styles/main.css'),
      path.resolve(base, 'styles/main.css')
    );

    const attacks = [
      '../../etc/passwd',
      '..\\..\\Windows\\win.ini',
      '%2e%2e%2fsecret.txt',
      '%252e%252e/secret.txt',
      'img.png\0.jpg',
      'img.png%00.jpg',
      '/etc/passwd',
      '\\Windows\\System32',
      'D:\\evil.txt',
      'C:evil.txt',
      `../${path.basename(base)}-evil/file.txt`,
    ];
    for (const attack of attacks) {
      assert.equal(safeResolvePath(base, attack), null, `Expected null for ${attack}`);
    }
  });
});

describe('store.js', () => {
  it('initializes isolated dataDir with default site and seed fallback', async () => {
    const dataDir = await makeTempDir('eds-store-init-');
    await store.initStore({ dataDir });

    const site = await store.getSite();
    assert.equal(site.blogTitle, 'Entre deux souffles');
    assert.equal(site.categories.length, 6);

    const articles = await store.listArticles();
    assert.equal(articles.length, 1);
    assert.equal(articles[0].status, 'published');

    const emptyDir = await makeTempDir('eds-store-empty-');
    await store.initStore({ dataDir: emptyDir, emptySeed: true });
    assert.deepEqual(await store.listArticles(), []);
  });

  it('supports full CRUD, unique slugs, status lifecycle, and French validation errors', async () => {
    const dataDir = await makeTempDir('eds-store-crud-');
    await store.initStore({ dataDir, emptySeed: true });

    const a1 = await store.createArticle({
      title: 'Mon vécu',
      category: 'vivre-avec',
      mood: 'temoignage',
      status: 'draft',
      blocks: [{ type: 'paragraph', text: 'Un texte sincère sur le quotidien.' }],
      extraInjectedField: 'ignored',
    });
    const a2 = await store.createArticle({
      title: 'Mon vécu',
      category: 'manque-de-repit',
      status: 'published',
      blocks: [{ type: 'paragraph', text: 'Deuxième texte.' }],
    });
    const a3 = await store.createArticle({
      title: 'Mon vécu',
      category: 'courbatures-fatigue',
      status: 'published',
      blocks: [{ type: 'paragraph', text: 'Corps épuisé et courbatures.' }],
    });

    assert.equal(a1.slug, 'mon-vecu');
    assert.equal(a2.slug, 'mon-vecu-2');
    assert.equal(a3.slug, 'mon-vecu-3');
    assert.equal(a1.extraInjectedField, undefined);
    assert.equal(a1.publishedAt, null);
    assert.ok(a2.publishedAt);

    const byId = await store.getArticleById(a1.id);
    assert.equal(byId.title, 'Mon vécu');
    const bySlug = await store.getArticleBySlug('mon-vecu-2');
    assert.equal(bySlug.id, a2.id);

    const filteredQuery = await store.listArticles({ query: 'epuise' });
    assert.equal(filteredQuery.length, 1);
    assert.equal(filteredQuery[0].id, a3.id);

    const published = await store.setArticleStatus(a1.id, 'published');
    assert.equal(published.status, 'published');
    assert.ok(published.publishedAt);

    const preservedPubDate = published.publishedAt;
    const updated = await store.updateArticle(a1.id, {
      title: 'Mon vécu revisité',
      blocks: [{ type: 'paragraph', text: 'Texte enrichi avec de nouveaux mots.' }],
    });
    assert.equal(updated.slug, 'mon-vecu');
    assert.equal(updated.createdAt, a1.createdAt);
    assert.equal(updated.publishedAt, preservedPubDate);

    const backToDraft = await store.setArticleStatus(a1.id, 'draft');
    assert.equal(backToDraft.status, 'draft');
    assert.equal(backToDraft.publishedAt, null);

    await assert.rejects(
      () => store.createArticle({ title: '', blocks: [{ type: 'paragraph', text: 'x' }] }),
      (err) => err instanceof store.StoreError && err.statusCode === 400
    );
    await assert.rejects(
      () => store.setArticleStatus(a1.id, 'archived'),
      (err) => err instanceof store.StoreError && err.statusCode === 400
    );
    await assert.rejects(
      () => store.deleteArticle('missing-id'),
      (err) => err instanceof store.StoreError && err.statusCode === 404
    );

    const delRes = await store.deleteArticle(a1.id);
    assert.equal(delRes.ok, true);
    assert.equal(await store.getArticleById(a1.id), null);
  });

  it('serializes 20 concurrent writes with zero lost updates and caps rolling backups at 20', async () => {
    const dataDir = await makeTempDir('eds-store-mutex-');
    await store.initStore({ dataDir, emptySeed: true });

    const creates = Array.from({ length: 20 }, (_, i) =>
      store.createArticle({
        title: `Carnet parallèle ${i + 1}`,
        category: 'vivre-avec',
        status: 'published',
        blocks: [{ type: 'paragraph', text: `Contenu numéro ${i + 1}.` }],
      })
    );

    const created = await Promise.all(creates);
    assert.equal(created.length, 20);

    const persisted = await store.listArticles();
    assert.equal(persisted.length, 20);
    assert.equal(new Set(persisted.map((a) => a.id)).size, 20);
    assert.equal(new Set(persisted.map((a) => a.slug)).size, 20);

    for (let i = 0; i < 6; i += 1) {
      await store.updateSite({ tagline: `Sous-titre ${i + 1}` });
    }

    const backups = await store.listBackups();
    assert.ok(backups.length <= 20, `Expected <= 20 backups, got ${backups.length}`);
    for (const b of backups) {
      assert.equal(b.filename.includes(':'), false);
    }

    const physicalBackups = await fs.readdir(path.join(dataDir, 'backups'));
    assert.ok(physicalBackups.length <= 20);
  });

  it('restores backups safely, exports bundles, and updates site settings', async () => {
    const dataDir = await makeTempDir('eds-store-backup-');
    await store.initStore({ dataDir, emptySeed: true });

    const original = await store.createArticle({
      title: 'Article original',
      category: 'comprendre-endometriose',
      status: 'published',
      blocks: [{ type: 'paragraph', text: 'Texte de référence.' }],
    });

    await store.deleteArticle(original.id);
    assert.equal((await store.listArticles()).length, 0);

    const backups = await store.listBackups();
    assert.ok(backups.length >= 1);

    await assert.rejects(
      () => store.restoreBackup('../articles.json'),
      (err) => err instanceof store.StoreError && err.statusCode === 400
    );

    const restored = await store.restoreBackup(backups[0].filename);
    assert.equal(restored.ok, true);
    assert.equal((await store.listArticles()).length, 1);

    const updatedSite = await store.updateSite({
      blogTitle: 'Entre deux souffles — Édition',
      authorBio: 'Nouvelle présentation chaleureuse.',
    });
    assert.equal(updatedSite.blogTitle, 'Entre deux souffles — Édition');
    assert.equal(updatedSite.categories.length, 6);

    const bundle = await store.exportBackupBundle();
    assert.equal(bundle.version, 1);
    assert.equal(bundle.site.blogTitle, 'Entre deux souffles — Édition');
    assert.equal(bundle.articles.length, 1);
  });

  it('reserves admin and api slugs so generated slugs are never skipped on export', async () => {
    const dataDir = await makeTempDir('eds-store-reserved-slugs-');
    await store.initStore({ dataDir, emptySeed: true });

    const adminArticle = await store.createArticle({
      title: 'Admin',
      category: 'vivre-avec',
      status: 'published',
      blocks: [{ type: 'paragraph', text: 'Contenu de test.' }],
    });
    const apiArticle = await store.createArticle({
      title: 'API',
      category: 'vivre-avec',
      status: 'published',
      blocks: [{ type: 'paragraph', text: 'Autre contenu.' }],
    });

    assert.equal(adminArticle.slug, 'admin-2');
    assert.equal(apiArticle.slug, 'api-2');
    assert.equal(isSafeSlug(adminArticle.slug), true);
    assert.equal(isSafeSlug(apiArticle.slug), true);
  });
});

describe('exporter.js', () => {
  it('exports published pages and safe assets while stripping drafts, admin, api, and stale files', async () => {
    const rootTmp = await makeTempDir('eds-export-');
    const dataDir = path.join(rootTmp, 'data');
    const publicDir = path.join(rootTmp, 'public');
    const exportDir = path.join(rootTmp, 'export');
    const uploadsDir = path.join(dataDir, 'uploads');

    await store.initStore({ dataDir, emptySeed: true });
    await store.createArticle({
      title: 'Premier récit publié',
      category: 'vivre-avec',
      status: 'published',
      blocks: [{ type: 'paragraph', text: 'Contenu public visible.' }],
    });
    await store.createArticle({
      title: 'Second récit publié',
      category: 'idees-sombres',
      status: 'published',
      showSupportBanner: true,
      blocks: [{ type: 'paragraph', text: 'Parler des idées sombres et du 3114.' }],
    });
    await store.createArticle({
      title: 'Brouillon Confidentiel',
      category: 'manque-de-repit',
      status: 'draft',
      blocks: [{ type: 'paragraph', text: 'Ne doit jamais apparaître.' }],
    });

    await fs.mkdir(path.join(publicDir, 'styles'), { recursive: true });
    await fs.mkdir(path.join(publicDir, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(publicDir, 'assets', 'covers'), { recursive: true });
    await fs.mkdir(path.join(publicDir, 'admin'), { recursive: true });
    await fs.mkdir(path.join(publicDir, 'admin-extra'), { recursive: true });
    await fs.mkdir(path.join(publicDir, 'api'), { recursive: true });
    await fs.mkdir(path.join(publicDir, 'api-v2'), { recursive: true });

    await fs.writeFile(path.join(publicDir, 'styles', 'main.css'), 'body{color:#26211E}', 'utf8');
    await fs.writeFile(path.join(publicDir, 'styles', 'admin.css'), '/* secret */', 'utf8');
    await fs.writeFile(path.join(publicDir, 'scripts', 'blog.js'), 'console.log("ok");', 'utf8');
    await fs.writeFile(path.join(publicDir, 'scripts', 'admin.js'), '/* secret */', 'utf8');
    await fs.writeFile(path.join(publicDir, 'scripts', 'api-helper.js'), '/* secret */', 'utf8');
    await fs.writeFile(path.join(publicDir, 'assets', 'covers', 'sample.svg'), '<svg></svg>', 'utf8');
    await fs.writeFile(path.join(publicDir, 'admin', 'secret.html'), '<h1>admin</h1>', 'utf8');
    await fs.writeFile(path.join(publicDir, 'admin-extra', 'leak.html'), '<h1>leak</h1>', 'utf8');
    await fs.writeFile(path.join(publicDir, 'api', 'mock.json'), '{"ok":true}', 'utf8');
    await fs.writeFile(path.join(publicDir, 'api-v2', 'secret.json'), '{"ok":true}', 'utf8');
    await fs.writeFile(path.join(uploadsDir, 'photo.png'), 'PNG_DATA', 'utf8');

    await fs.mkdir(path.join(exportDir, 'articles', 'obsolete-slug'), { recursive: true });
    await fs.writeFile(path.join(exportDir, 'old-stale.txt'), 'stale', 'utf8');
    await fs.writeFile(path.join(exportDir, 'articles', 'obsolete-slug', 'index.html'), 'stale', 'utf8');

    const result = await exportStaticSite({
      store,
      publicDir,
      exportDir,
      uploadsDir,
    });

    assert.equal(result.ok, true);
    assert.ok(result.fileCount > 10);
    assert.equal(result.exportDir, path.resolve(exportDir));

    const expectedFiles = [
      'index.html',
      path.join('articles', 'index.html'),
      path.join('comprendre', 'index.html'),
      path.join('a-propos', 'index.html'),
      path.join('ressources', 'index.html'),
      '404.html',
      path.join('themes', 'vivre-avec', 'index.html'),
      path.join('articles', 'premier-recit-publie', 'index.html'),
      path.join('articles', 'second-recit-publie', 'index.html'),
      path.join('styles', 'main.css'),
      path.join('scripts', 'blog.js'),
      path.join('assets', 'covers', 'sample.svg'),
      path.join('uploads', 'photo.png'),
    ];
    for (const rel of expectedFiles) {
      await fs.access(path.join(exportDir, rel));
    }

    await assert.rejects(() => fs.access(path.join(exportDir, 'articles', 'brouillon-confidentiel', 'index.html')));
    await assert.rejects(() => fs.access(path.join(exportDir, 'old-stale.txt')));
    await assert.rejects(() => fs.access(path.join(exportDir, 'articles', 'obsolete-slug', 'index.html')));
    await assert.rejects(() => fs.access(path.join(exportDir, 'admin-extra', 'leak.html')));
    await assert.rejects(() => fs.access(path.join(exportDir, 'scripts', 'api-helper.js')));
    await assert.rejects(() => fs.access(path.join(exportDir, 'api-v2', 'secret.json')));

    const allExported = [];
    async function walk(dir) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          assert.equal(/^admin([-_.]|$)/i.test(entry.name), false);
          assert.equal(/^api([-_.]|$)/i.test(entry.name), false);
          await walk(full);
        } else {
          assert.equal(/^admin/i.test(entry.name), false);
          assert.equal(/^api([-_.]|$)/i.test(entry.name), false);
          allExported.push(full);
        }
      }
    }
    await walk(exportDir);

    for (const file of allExported) {
      if (file.endsWith('.html')) {
        const content = await fs.readFile(file, 'utf8');
        assert.equal(content.includes('Brouillon Confidentiel'), false);
        assert.equal(content.includes('/admin'), false);
        assert.equal(content.includes('/api/'), false);
      }
    }

    let seenStaticFlag = false;
    const customExportDir = path.join(rootTmp, 'export-custom');
    await exportStaticSite({
      store,
      publicDir,
      exportDir: customExportDir,
      uploadsDir,
      renderPage: (spec) => {
        if (spec.isStaticExport === true) {
          seenStaticFlag = true;
        }
        return `<!DOCTYPE html><html lang="fr"><body>${escapeHtml(spec.route)}</body></html>`;
      },
    });
    assert.equal(seenStaticFlag, true);
    const customHome = await fs.readFile(path.join(customExportDir, 'index.html'), 'utf8');
    assert.match(customHome, />\/</);
  });

  it('rejects unsafe exportDir targets (ancestors, descendants, and custom dataDir without env var)', async () => {
    const rootTmp = await makeTempDir('eds-export-guard-');
    const customDataDir = path.join(rootTmp, 'custom-data');
    const publicDir = path.join(rootTmp, 'public');
    const uploadsDir = path.join(customDataDir, 'uploads');

    await store.initStore({ dataDir: customDataDir, emptySeed: true });
    await fs.mkdir(publicDir, { recursive: true });
    await fs.writeFile(path.join(rootTmp, 'sentinel-parent.txt'), 'keep', 'utf8');
    await fs.writeFile(path.join(publicDir, 'keep.css'), 'body{}', 'utf8');
    await fs.writeFile(path.join(uploadsDir, 'keep.png'), 'PNG', 'utf8');

    const prevEnvDataDir = process.env.BLOG_DATA_DIR;
    delete process.env.BLOG_DATA_DIR;

    const expectedMsg = /ne peut pas être utilisé en toute sécurité/;
    try {
      // 1. Custom dataDir rejected when BLOG_DATA_DIR is unset (with dataDir omitted, derived from uploadsDir)
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: customDataDir, uploadsDir }),
        expectedMsg
      );
      // 2. Custom dataDir rejected when dataDir is passed explicitly
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: customDataDir, uploadsDir, dataDir: customDataDir }),
        expectedMsg
      );
      // 3. Ancestor/parent directory of publicDir / uploadsDir / customDataDir rejected
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: rootTmp, uploadsDir }),
        expectedMsg
      );
      // 4. Descendant subdirectories inside publicDir, uploadsDir, and dataDir rejected
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: path.join(publicDir, 'out'), uploadsDir }),
        expectedMsg
      );
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: path.join(uploadsDir, 'out'), uploadsDir }),
        expectedMsg
      );
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: path.join(customDataDir, 'out'), uploadsDir, dataDir: customDataDir }),
        expectedMsg
      );
      // 5. Project root, its parent, protected project subfolders, and filesystem root rejected
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: PROJECT_ROOT, uploadsDir }),
        expectedMsg
      );
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: path.dirname(PROJECT_ROOT), uploadsDir }),
        expectedMsg
      );
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: path.join(PROJECT_ROOT, 'src'), uploadsDir }),
        expectedMsg
      );
      await assert.rejects(
        () => exportStaticSite({ store, publicDir, exportDir: path.parse(rootTmp).root, uploadsDir }),
        expectedMsg
      );
    } finally {
      if (prevEnvDataDir !== undefined) {
        process.env.BLOG_DATA_DIR = prevEnvDataDir;
      } else {
        delete process.env.BLOG_DATA_DIR;
      }
    }

    // Confirm protected files were never deleted or modified
    assert.equal(await fs.readFile(path.join(rootTmp, 'sentinel-parent.txt'), 'utf8'), 'keep');
    assert.equal(await fs.readFile(path.join(publicDir, 'keep.css'), 'utf8'), 'body{}');
    assert.equal(await fs.readFile(path.join(uploadsDir, 'keep.png'), 'utf8'), 'PNG');
    await fs.access(path.join(customDataDir, 'articles.json'));
  });
});

describe('server.js', () => {
  it('serves /api/health and friendly 404 on an ephemeral port', async () => {
    const rootTmp = await makeTempDir('eds-server-');
    const dataDir = path.join(rootTmp, 'data');
    const exportDir = path.join(rootTmp, 'export');

    const { server, url } = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      exportDir,
      localDir: path.join(rootTmp, 'local'),
    });

    try {
      const healthRes = await fetch(`${url}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.match(healthRes.headers.get('content-type') || '', /application\/json/);
      assert.deepEqual(await healthRes.json(), { ok: true });

      const headRes = await fetch(`${url}/api/health`, { method: 'HEAD' });
      assert.equal(headRes.status, 200);

      const notFoundHtml = await fetch(`${url}/inexistant-abc`);
      assert.equal(notFoundHtml.status, 404);
      assert.match(notFoundHtml.headers.get('content-type') || '', /text\/html/);

      const notFoundApi = await fetch(`${url}/api/inexistant`);
      assert.equal(notFoundApi.status, 404);
      const apiBody = await notFoundApi.json();
      assert.equal(typeof apiBody.error, 'string');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('R4 compliance & portable Windows launchers', () => {
  it('contains zero forbidden terms across all M1 project files', async () => {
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
      '.gitignore',
      'server.js',
      'Ouvrir-Mon-Blog.bat',
      'Ouvrir-Mon-Blog.vbs',
      'src/config.js',
      'src/sanitize.js',
      'src/store.js',
      'src/exporter.js',
      'src/routes.js',
      'tests/unit.test.js',
    ];

    for (const relPath of filesToScan) {
      const content = await fs.readFile(path.join(PROJECT_ROOT, relPath), 'utf8');
      for (const regex of forbiddenPatterns) {
        assert.equal(
          regex.test(content),
          false,
          `Forbidden pattern ${regex} matched in ${relPath}`
        );
      }
    }
  });

  it('uses exclusively dynamic paths and proper Windows encodings in launchers', async () => {
    const batBuf = await fs.readFile(path.join(PROJECT_ROOT, 'Ouvrir-Mon-Blog.bat'));
    assert.equal(batBuf[0] === 0xef && batBuf[1] === 0xbb && batBuf[2] === 0xbf, false);
    const batText = batBuf.toString('utf8');
    assert.ok(batText.includes('\r\n'));
    assert.ok(batText.includes('%~dp0'));
    assert.ok(batText.includes('chcp 65001'));
    assert.ok(batText.includes('node -v'));
    assert.ok(batText.includes('/api/health'));
    assert.equal(/[A-Za-z]:\\Users\\/i.test(batText), false);

    const vbsBuf = await fs.readFile(path.join(PROJECT_ROOT, 'Ouvrir-Mon-Blog.vbs'));
    assert.equal([...vbsBuf].some((b) => b > 127), false);
    const vbsText = vbsBuf.toString('utf8');
    assert.ok(vbsText.includes('WScript.ScriptFullName'));
    assert.ok(vbsText.includes('GetParentFolderName'));
    assert.ok(vbsText.includes('/api/health'));
    assert.equal(/[A-Za-z]:\\Users\\/i.test(vbsText), false);
  });
});
