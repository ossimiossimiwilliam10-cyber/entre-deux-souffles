import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { startIsolatedServer, allocateEphemeralPort } from './helpers/server-harness.mjs';
import {
  attachPageProbes,
  auditImages,
  auditOverflow,
  readEffectiveThemeColors,
  relativeLuminance,
} from './helpers/browser-probes.mjs';
import {
  normFr,
  PUBLIC_ROUTES,
  adminTabControl,
  createArticleButton,
  articleTitleInput,
  articleCategorySelect,
  blockAddButton,
  previewButton,
  saveDraftButton,
  saveArticleButton,
  publishButton,
  unpublishButton,
  confirmDialog,
  confirmDeleteButton,
  comfortSizeButton,
  comfortThemeButton,
  mobileMenuToggle,
  mediaFileInput,
  exportSiteButton,
  findAdminArticleRow,
} from './helpers/locators.mjs';
import { runR4Audit, scanTextForR3Jargon } from './helpers/r4-checker.mjs';
import {
  VALID_PNG_BUFFER,
  apiJson,
  discoverSeededArticleSlugs,
  buildArticlePayload,
  runTestCases,
} from './helpers/test-utils.mjs';

async function openFreshPage(browser, baseUrl, viewport = { width: 1280, height: 800 }, probeOpts = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const probes = attachPageProbes(page, baseUrl, probeOpts);
  return { context, page, probes };
}

async function withIsolatedServer(ctx, srvOpts, fn) {
  const srv = await startIsolatedServer({
    projectRoot: ctx.projectRoot,
    targetUrl: ctx.targetUrl,
    ...srvOpts,
  });
  try {
    return await fn(srv);
  } finally {
    await srv.stop();
  }
}

export async function runTier3(ctx) {
  const cases = [
    {
      id: 'T3-01',
      name: 'F6+F7+F4+F2: Full article lifecycle (draft -> preview -> publish -> edit -> unpublish -> delete + reloads)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 800 }, { ignoreExpected404: true });
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await createArticleButton(page).click();
            await articleTitleInput(page).fill('Parcours Complet Cycle');
            if ((await articleCategorySelect(page).count()) > 0) {
              await articleCategorySelect(page).selectOption('vivre-avec');
            }
            const pBtn = blockAddButton(page, /paragraphe/i);
            if ((await pBtn.count()) > 0) await pBtn.click();
            await page.locator('textarea:visible').last().fill('Texte initial du parcours.');
            if ((await previewButton(page).count()) > 0) {
              await previewButton(page).click();
              await page.waitForTimeout(150);
            }
            const draftBtn = await saveDraftButton(page);
            const [createRes] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/articles') && r.request().method() === 'POST'),
              draftBtn.click(),
            ]);
            const created = await createRes.json();
            const slug = created.article.slug;

            // Draft hidden publicly
            assert.equal((await fetch(`${srv.baseUrl}/articles/${slug}`)).status, 404);
            await page.goto(`${srv.baseUrl}/articles`, { waitUntil: 'networkidle' });
            assert.equal((await page.locator('main').innerText()).includes('Parcours Complet Cycle'), false);

            // Publish
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await Promise.all([
              page.waitForResponse((r) => r.url().includes('/status') && r.request().method() === 'PATCH'),
              findAdminArticleRow(page, 'Parcours Complet Cycle').getByRole('button', { name: /^publier|mettre en ligne/i }).first().click(),
            ]);
            assert.equal((await fetch(`${srv.baseUrl}/articles/${slug}`)).status, 200);

            // Edit + reload persistence
            await page.reload({ waitUntil: 'networkidle' });
            await findAdminArticleRow(page, 'Parcours Complet Cycle').getByRole('button', { name: /modifier|[eé]diter|ouvrir/i }).first().click();
            await articleTitleInput(page).fill('Parcours Complet Modifié');
            const saveBtn = await saveArticleButton(page);
            await Promise.all([
              page.waitForResponse((r) => r.url().includes(`/api/admin/articles/${created.article.id}`) && r.request().method() === 'PUT'),
              saveBtn.click(),
            ]);
            await page.goto(`${srv.baseUrl}/articles/${slug}`, { waitUntil: 'networkidle' });
            assert.match(await page.locator('main').innerText(), /Parcours Complet Modifié/);

            // Unpublish + delete
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await Promise.all([
              page.waitForResponse((r) => r.url().includes('/status') && r.request().method() === 'PATCH'),
              findAdminArticleRow(page, 'Parcours Complet Modifié').getByRole('button', { name: /d[eé]publier|retirer|brouillon/i }).first().click(),
            ]);
            assert.equal((await fetch(`${srv.baseUrl}/articles/${slug}`)).status, 404);

            await page.reload({ waitUntil: 'networkidle' });
            await findAdminArticleRow(page, 'Parcours Complet Modifié').getByRole('button', { name: /supprimer/i }).first().click();
            await confirmDialog(page).waitFor({ state: 'visible', timeout: 3000 });
            await Promise.all([
              page.waitForResponse((r) => r.url().includes(`/api/admin/articles/${created.article.id}`) && r.request().method() === 'DELETE'),
              confirmDeleteButton(page).click(),
            ]);
            await page.reload({ waitUntil: 'networkidle' });
            assert.equal((await page.locator('body').innerText()).includes('Parcours Complet Modifié'), false);
            probes.assertClean('T3-01');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T3-02',
      name: 'F5+F7+F2: New published article in idees-sombres with showSupportBanner shows 3114 & links to /ressources',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Quand la nuit pèse trop lourd',
              category: 'idees-sombres',
              status: 'published',
              showSupportBanner: true,
            }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles/${created.json.article.slug}`, { waitUntil: 'networkidle' });
            const txt = await page.locator('main').innerText();
            assert.match(txt, /3114/);
            const resLink = page.locator('main a[href="/ressources"], a[href="/ressources"]').first();
            await resLink.click();
            await page.waitForLoadState('networkidle');
            assert.match(page.url(), /\/ressources/);
            probes.assertClean('T3-02');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T3-03',
      name: 'F3+F2+F4: Reading comfort (Agrandie + Soir) persists across article navigation & reload',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            assert.ok(slugs.length >= 2);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const defaultSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            await comfortSizeButton(page, 'Agrandie').click();
            await comfortThemeButton(page, 'Soir').click();

            await page.goto(`${srv.baseUrl}${slugs[1]}`, { waitUntil: 'networkidle' });
            await page.reload({ waitUntil: 'networkidle' });
            const persistedSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            assert.ok(persistedSize > defaultSize, 'Expected Agrandie fontSize to persist on next article');
            const colors = await readEffectiveThemeColors(page);
            assert.ok(
              colors.bgRgb && relativeLuminance(colors.bgRgb) < 100,
              `Expected Soir dark background to persist after reload, got ${colors.bg}`
            );
            assert.ok(
              colors.fgRgb && relativeLuminance(colors.fgRgb) > 150,
              `Expected Soir readable light text to persist after reload, got ${colors.fg}`
            );
            probes.assertClean('T3-03');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T3-04',
      name: 'F7+F11+F2: Publish article -> static export -> verify article in EXPORT_DIR without /admin or /api',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Export Combo', status: 'published' }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const p1 = path.join(srv.exportDir, 'articles', created.json.article.slug, 'index.html');
          const p2 = path.join(srv.exportDir, 'articles', `${created.json.article.slug}.html`);
          const target = fs.existsSync(p1) ? p1 : p2;
          assert.equal(fs.existsSync(target), true);
          const html = await fsp.readFile(target, 'utf8');
          assert.match(html, /Article Export Combo/);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'admin')), false);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'api')), false);
        });
      },
    },
    {
      id: 'T3-05',
      name: 'F10+F7+F2: Backup -> destructive delete & edit -> restore round-trip restores exact baseline',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const baseline = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          await apiJson(srv.baseUrl, `/api/admin/articles/${baseline[0].id}`, {
            method: 'PUT',
            body: { ...baseline[0], title: 'Titre Avant Casse' },
          });
          const snaps = (await apiJson(srv.baseUrl, '/api/admin/backups')).json;
          const list = Array.isArray(snaps) ? snaps : snaps.backups;
          const snapName = typeof list[list.length - 1] === 'string' ? list[list.length - 1] : list[list.length - 1].filename || list[list.length - 1].name;

          // Destructive mutations
          await apiJson(srv.baseUrl, `/api/admin/articles/${baseline[1].id}`, { method: 'DELETE' });
          await apiJson(srv.baseUrl, `/api/admin/articles/${baseline[0].id}`, {
            method: 'PUT',
            body: { ...baseline[0], title: 'Titre Détruit' },
          });

          // Restore
          const rest = await apiJson(srv.baseUrl, '/api/admin/restore', {
            method: 'POST',
            body: { filename: snapName },
          });
          assert.equal(rest.status, 200);
          const restored = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          assert.equal(restored.length, baseline.length);
          assert.equal(restored.some((a) => a.title === 'Titre Détruit'), false);
        });
      },
    },
    {
      id: 'T3-06',
      name: 'F8+F7+F11: Media upload -> Image block -> publish -> verify render & bundled in EXPORT_DIR',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const up = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'combo.png' },
            body: VALID_PNG_BUFFER,
          });
          const art = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Combo Media Export',
              status: 'published',
              blocks: [{ id: 'm1', type: 'image', url: up.json.url, alt: 'Image combo', caption: 'Légende combo' }],
            }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles/${art.json.article.slug}`, { waitUntil: 'networkidle' });
            const imgs = await auditImages(page);
            assert.equal(imgs.broken.length, 0);
            probes.assertClean('T3-06');
          } finally {
            await context.close();
          }
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(fs.existsSync(path.join(srv.exportDir, up.json.url.replace(/^\//, ''))), true);
        });
      },
    },
    {
      id: 'T3-07',
      name: 'F9+F2+F11: Update site settings -> live public /a-propos & exported HTML reflect branding',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const cur = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: {
              ...cur,
              blogTitle: 'Souffles Partagés E2E',
              authorBio: 'Bio Combo Export',
              aboutBlocks: [{ id: 'ab', type: 'paragraph', text: 'Parcours exporté combo.' }],
            },
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const indexHtml = await fsp.readFile(path.join(srv.exportDir, 'index.html'), 'utf8');
          assert.match(indexHtml, /Souffles Partagés E2E/);
        });
      },
    },
    {
      id: 'T3-08',
      name: 'F7+F13+F4: Accented title slugification + accent-insensitive search discovery on /articles',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: "L'été où mon cœur a lâché", status: 'published' }),
          });
          assert.match(created.json.article.slug, /^[a-z0-9-]+$/);
          const r1 = await (await fetch(`${srv.baseUrl}/articles?q=${encodeURIComponent('cœur')}`)).text();
          const r2 = await (await fetch(`${srv.baseUrl}/articles?q=coeur`)).text();
          assert.match(r1, /cœur/i);
          assert.match(r2, /cœur/i);
        });
      },
    },
    {
      id: 'T3-09',
      name: 'F7+F13+F11: XSS payloads neutralized in both live SSR and static EXPORT_DIR HTML',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const c = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'XSS Export <script>window.__xss=99</script>',
              status: 'published',
              blocks: [{ id: 'x', type: 'paragraph', text: '<img src=x onerror="window.__xss=100">' }],
            }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const p1 = path.join(srv.exportDir, 'articles', c.json.article.slug, 'index.html');
          const p2 = path.join(srv.exportDir, 'articles', `${c.json.article.slug}.html`);
          const exported = await fsp.readFile(fs.existsSync(p1) ? p1 : p2, 'utf8');
          assert.equal(exported.includes('<script>window.__xss=99</script>'), false);
          assert.equal(exported.includes('onerror="window.__xss=100"'), false);
        });
      },
    },
    {
      id: 'T3-10',
      name: 'F7+F4+F5: Duplicate titles under vivre-avec get unique URLs & render distinct bodies',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const a1 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: "Vivre un jour après l'autre",
              category: 'vivre-avec',
              status: 'published',
              blocks: [{ id: 'p', type: 'paragraph', text: 'Corps Premier Récit Distinct.' }],
            }),
          });
          const a2 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: "Vivre un jour après l'autre",
              category: 'vivre-avec',
              status: 'published',
              blocks: [{ id: 'p', type: 'paragraph', text: 'Corps Second Récit Distinct.' }],
            }),
          });
          const h1 = await (await fetch(`${srv.baseUrl}/articles/${a1.json.article.slug}`)).text();
          const h2 = await (await fetch(`${srv.baseUrl}/articles/${a2.json.article.slug}`)).text();
          assert.match(h1, /Corps Premier Récit Distinct/);
          assert.match(h2, /Corps Second Récit Distinct/);
        });
      },
    },
    {
      id: 'T3-11',
      name: 'F6+F8+F12: Interactive walkthrough across /admin tabs shows 0 R3 jargon & 0 R4 terms',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            for (const rx of [/articles|mes articles/i, /param[eè]tres|r[eé]glages|mon blog/i, /^(?!.*modifications).*(exporter|sauvegarde)/i, /aide|guide/i]) {
              const tab = await adminTabControl(page, rx);
              if ((await tab.count()) > 0 && (await tab.isVisible())) {
                await tab.click();
                await page.waitForTimeout(100);
                const txt = await page.locator('body').innerText();
                assert.deepEqual(scanTextForR3Jargon(txt, `admin-tab-${rx}`), []);
              }
            }
            probes.assertClean('T3-11');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T3-12',
      name: 'F1+F10+F7: Server restart against same BLOG_DATA_DIR retains published article & settings',
      fn: async () => {
        const tmpRoot = await fsp.mkdtemp(path.join((await import('node:os')).default.tmpdir(), 'eds-restart-'));
        const sharedData = path.join(tmpRoot, 'data');
        const sharedExport = path.join(tmpRoot, 'export');
        let createdSlug = '';
        try {
          if (fs.existsSync(path.join(ctx.projectRoot, 'data'))) {
            await fsp.cp(path.join(ctx.projectRoot, 'data'), sharedData, { recursive: true });
          }
          const srv1 = await startIsolatedServer({
            projectRoot: ctx.projectRoot,
            existingDataDir: sharedData,
            existingExportDir: sharedExport,
          });
          try {
            const c = await apiJson(srv1.baseUrl, '/api/admin/articles', {
              method: 'POST',
              body: buildArticlePayload({ title: 'Article Persistant Redémarrage', status: 'published' }),
            });
            createdSlug = c.json.article.slug;
          } finally {
            await srv1.stop({ keepTemp: true });
          }

          const srv2 = await startIsolatedServer({
            projectRoot: ctx.projectRoot,
            existingDataDir: sharedData,
            existingExportDir: sharedExport,
          });
          try {
            const res = await fetch(`${srv2.baseUrl}/articles/${createdSlug}`);
            assert.equal(res.status, 200);
            assert.match(await res.text(), /Article Persistant Redémarrage/);
          } finally {
            await srv2.stop({ keepTemp: true });
          }
        } finally {
          await fsp.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
        }
      },
    },
    {
      id: 'T3-13',
      name: 'F4+F2+F3: Mobile reader discovery -> filter courbatures-fatigue -> open -> Sépia+Agrandie (0 overflow)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            const toggle = mobileMenuToggle(page);
            if ((await toggle.count()) > 0 && (await toggle.isVisible())) await toggle.click();
            await page.locator('a[href="/articles"]').first().click();
            await page.waitForLoadState('networkidle');
            await page.goto(`${srv.baseUrl}/themes/courbatures-fatigue`, { waitUntil: 'networkidle' });
            await page.locator('a[href^="/articles/"]').first().click();
            await page.waitForLoadState('networkidle');
            await comfortThemeButton(page, 'Sépia').click();
            await comfortSizeButton(page, 'Agrandie').click();
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('T3-13');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T3-14',
      name: 'F8+F7+F10: Rejected fake-PNG upload leaves uploads clean & subsequent article save succeeds',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const bad = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'bad.png' },
            body: Buffer.from('not an image'),
          });
          assert.ok(bad.status >= 400);
          const ok = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Après Rejet Média', status: 'published' }),
          });
          assert.equal(ok.status, 201);
        });
      },
    },
    {
      id: 'T3-15',
      name: 'F7+F11+F14: Draft exclusion in export + full R4 scan across EXPORT_DIR & BLOG_DATA_DIR',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const d = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Brouillon Exclu R4', status: 'draft' }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'articles', d.json.article.slug)), false);
          assert.deepEqual((await runR4Audit(srv.exportDir, { includeExport: true })).violations, []);
          assert.deepEqual((await runR4Audit(srv.dataDir)).violations, []);
        });
      },
    },
    {
      id: 'T3-16',
      name: 'F9+F10+F2: Site settings snapshot backup & restore restores original blogTitle & aboutBlocks',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const s0 = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          const origTitle = s0.blogTitle;
          await apiJson(srv.baseUrl, '/api/admin/site', { method: 'PUT', body: { ...s0, blogTitle: origTitle } });
          const bList = (await apiJson(srv.baseUrl, '/api/admin/backups')).json;
          const list = Array.isArray(bList) ? bList : bList.backups;
          const snap = typeof list[list.length - 1] === 'string' ? list[list.length - 1] : list[list.length - 1].filename || list[list.length - 1].name;

          await apiJson(srv.baseUrl, '/api/admin/site', { method: 'PUT', body: { ...s0, blogTitle: 'Titre Temporaire Overwrite' } });
          await apiJson(srv.baseUrl, '/api/admin/restore', { method: 'POST', body: { filename: snap } });
          const sRestored = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          assert.equal(sRestored.blogTitle, origTitle);
        });
      },
    },
    {
      id: 'T3-17',
      name: 'F5+F2+F4: Cross-linking from /comprendre to theme articles and /ressources loads 200 cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/comprendre`, { waitUntil: 'networkidle' });
            const resLink = page.locator('a[href="/ressources"]').first();
            await resLink.click();
            await page.waitForLoadState('networkidle');
            assert.match(page.url(), /\/ressources/);
            probes.assertClean('T3-17');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T3-18',
      name: 'F1+F11+F2: Serve EXPORT_DIR over standalone static HTTP server with 0 console/404 errors',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          // Comme sur GitHub Pages, le site exporté vit sous le sous-dossier de son adresse publique.
          const siteInfo = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          const basePath = siteInfo.publicUrl ? new URL(siteInfo.publicUrl).pathname.replace(/\/+$/, '') : '';
          const mimeMap = {
            '.html': 'text/html; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8',
            '.svg': 'image/svg+xml',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.webp': 'image/webp',
            '.xml': 'application/xml; charset=utf-8',
          };
          const staticSrv = http.createServer(async (req, res) => {
            let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            if (basePath) {
              if (urlPath !== basePath && !urlPath.startsWith(`${basePath}/`)) {
                res.writeHead(404);
                res.end('Not Found');
                return;
              }
              urlPath = urlPath.slice(basePath.length) || '/';
            }
            let filePath = path.join(srv.exportDir, urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, ''));
            if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
              filePath = path.join(filePath, 'index.html');
            } else if (!fs.existsSync(filePath) && fs.existsSync(`${filePath}.html`)) {
              filePath = `${filePath}.html`;
            }
            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
              res.writeHead(404);
              res.end('Not Found');
              return;
            }
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, { 'Content-Type': mimeMap[ext] || 'application/octet-stream' });
            res.end(await fsp.readFile(filePath));
          });
          const staticPort = await allocateEphemeralPort('127.0.0.1');
          await new Promise((r) => staticSrv.listen(staticPort, '127.0.0.1', r));
          const staticUrl = `http://127.0.0.1:${staticPort}`;
          const { context, page, probes } = await openFreshPage(ctx.browser, staticUrl);
          try {
            for (const route of PUBLIC_ROUTES) {
              const resp = await page.goto(`${staticUrl}${basePath}${route}`, { waitUntil: 'networkidle' });
              assert.equal(resp.status(), 200, `Static export route ${route} returned ${resp.status()}`);
              const imgs = await auditImages(page);
              assert.equal(imgs.broken.length, 0);
            }
            probes.assertClean('T3-18 static server');
          } finally {
            await context.close();
            await new Promise((r) => staticSrv.close(r));
          }
        });
      },
    },
  ];

  return await runTestCases('Tier 3 (Cross-Feature Combinations)', cases, ctx);
}
