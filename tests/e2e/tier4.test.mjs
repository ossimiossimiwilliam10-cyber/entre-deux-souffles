import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startIsolatedServer } from './helpers/server-harness.mjs';
import { attachPageProbes, auditImages, auditOverflow, verifyPublicRoute } from './helpers/browser-probes.mjs';
import {
  normFr,
  R2_CATEGORY_SLUGS,
  PUBLIC_ROUTES,
  adminFooterLink,
  mobileMenuToggle,
  searchInput,
  comfortSizeButton,
  comfortThemeButton,
  readingProgressElement,
  adminTabControl,
  createArticleButton,
  articleTitleInput,
  articleSubtitleInput,
  articleExcerptInput,
  articleAuthorNoteInput,
  articleCategorySelect,
  blockAddButton,
  previewButton,
  saveDraftButton,
  saveArticleButton,
  saveSettingsButton,
  publishButton,
  ensureMediaFileInput,
  exportSiteButton,
  findAdminArticleRow,
} from './helpers/locators.mjs';
import { runR4Audit, scanTextForR3Jargon, scanTextForR4 } from './helpers/r4-checker.mjs';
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

export async function runTier4(ctx) {
  const cases = [
    {
      id: 'T4-01',
      name: 'Workload 1: Non-technical author writes multi-block article, previews, publishes, edits & exports',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            await adminFooterLink(page).click();
            await page.waitForLoadState('networkidle');
            assert.deepEqual(scanTextForR3Jargon(await page.locator('body').innerText(), 'T4-01 admin'), []);

            await createArticleButton(page).click();
            await articleTitleInput(page).fill('Récit Complet Autrice T4');
            if ((await articleSubtitleInput(page).count()) > 0) await articleSubtitleInput(page).fill('Sous-titre vécu');
            if ((await articleExcerptInput(page).count()) > 0) await articleExcerptInput(page).fill('Extrait du vécu.');
            if ((await articleCategorySelect(page).count()) > 0) await articleCategorySelect(page).selectOption('vivre-avec');

            for (const rx of [/paragraphe/i, /sous-titre/i, /citation/i, /encadr[eé]/i, /liste/i]) {
              const btn = blockAddButton(page, rx);
              if ((await btn.count()) > 0) await btn.click();
            }
            const tas = page.locator('textarea:visible');
            if ((await tas.count()) > 0) await tas.first().fill('Un texte avec **force** et *douceur*.');
            if ((await previewButton(page).count()) > 0) await previewButton(page).click();

            const draftBtn = await saveDraftButton(page);
            const [createRes] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/articles') && r.request().method() === 'POST'),
              draftBtn.click(),
            ]);
            const { article } = await createRes.json();

            // Verify draft hidden on /
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            assert.equal((await page.locator('main').innerText()).includes('Récit Complet Autrice T4'), false);

            // Publish
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await Promise.all([
              page.waitForResponse((r) => r.url().includes('/status') && r.request().method() === 'PATCH'),
              findAdminArticleRow(page, 'Récit Complet Autrice T4').getByRole('button', { name: /^publier|mettre en ligne/i }).first().click(),
            ]);
            await page.goto(`${srv.baseUrl}/articles/${article.slug}`, { waitUntil: 'networkidle' });
            assert.match(await page.locator('main').innerText(), /Récit Complet Autrice T4/);

            // Edit authorNote & export
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await findAdminArticleRow(page, 'Récit Complet Autrice T4').getByRole('button', { name: /modifier|[eé]diter|ouvrir/i }).first().click();
            if ((await articleAuthorNoteInput(page).count()) > 0) await articleAuthorNoteInput(page).fill('Note finale éditée.');
            const saveBtn = await saveArticleButton(page);
            await Promise.all([
              page.waitForResponse((r) => r.url().includes(`/api/admin/articles/${article.id}`) && r.request().method() === 'PUT'),
              saveBtn.click(),
            ]);

            const tab = await adminTabControl(page, /^(?!.*modifications).*(exporter|sauvegarde|publier le site)/i);
            if ((await tab.count()) > 0) await tab.click();
            await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/export') && r.request().method() === 'POST'),
              exportSiteButton(page).click(),
            ]);
            assert.equal(fs.existsSync(path.join(srv.exportDir, 'index.html')), true);
            assert.equal(fs.existsSync(path.join(srv.exportDir, 'admin')), false);
            probes.assertClean('T4-01');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T4-02',
      name: 'Workload 2: Mobile reader 390x844 seeks help (/ -> /comprendre -> idees-sombres -> 3114 -> /ressources)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await verifyPublicRoute(page, srv.baseUrl, '/', probes);
            const toggle = mobileMenuToggle(page);
            if ((await toggle.count()) > 0 && (await toggle.isVisible())) await toggle.click();
            await page.locator('a[href="/comprendre"]').first().click();
            await page.waitForLoadState('networkidle');
            assert.equal((await auditOverflow(page)).ok, true);

            await page.goto(`${srv.baseUrl}/themes/idees-sombres`, { waitUntil: 'networkidle' });
            await page.locator('a[href^="/articles/"]').first().click();
            await page.waitForLoadState('networkidle');
            assert.match(await page.locator('main').innerText(), /3114/);
            assert.equal((await auditOverflow(page)).ok, true);

            await page.locator('main a[href="/ressources"], a[href="/ressources"]:visible').first().click();
            await page.waitForLoadState('networkidle');
            const resTxt = normFr(await page.locator('main').innerText()).replace(/\./g, '');
            for (const token of ['3114', 'sos amitie', 'fil sante jeunes', '15', '112', 'endofrance', 'endomind']) {
              assert.ok(resTxt.includes(token), `Missing "${token}" on mobile /ressources`);
            }
            assert.equal((await auditOverflow(page)).ok, true);
            probes.assertClean('T4-02');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T4-03',
      name: 'Workload 3: Author updates Mon parcours & blog identity in /admin UI and verifies / & /a-propos',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await (await adminTabControl(page, /param[eè]tres|r[eé]glages|mon blog/i)).click();

            const titleField = page
              .getByLabel(/titre du blog|nom du blog/i)
              .or(page.getByPlaceholder(/titre du blog|nom du blog/i))
              .and(page.locator(':visible'))
              .first();
            assert.ok((await titleField.count()) > 0, 'Expected visible blogTitle field in /admin Settings');
            await titleField.fill('Entre deux souffles — Édition T4');

            const taglineField = page
              .getByLabel(/sous-titre|slogan|accroche|devise/i)
              .or(page.getByPlaceholder(/sous-titre|slogan|accroche/i))
              .and(page.locator(':visible'))
              .first();
            let filledTagline = false;
            if ((await taglineField.count()) > 0) {
              await taglineField.fill('Récits vrais & souffle retrouvé');
              filledTagline = true;
            }

            const aboutTitleField = page
              .getByLabel(/titre.*parcours|titre.*propos|mon parcours/i)
              .or(page.getByPlaceholder(/titre.*parcours|titre.*propos/i))
              .and(page.locator(':visible'))
              .first();
            let filledAboutTitle = false;
            if ((await aboutTitleField.count()) > 0) {
              await aboutTitleField.fill('Mon chemin avec la maladie');
              filledAboutTitle = true;
            }

            const bioField = page
              .getByLabel(/biographie|pr[eé]sentation|qui suis-je/i)
              .and(page.locator(':visible'))
              .first();
            let filledBio = false;
            if ((await bioField.count()) > 0) {
              await bioField.fill('Témoigner pour briser le silence.');
              filledBio = true;
            }

            const saveBtn = saveSettingsButton(page);
            assert.ok((await saveBtn.count()) > 0, 'Expected visible Save button inside Settings form');
            const [putRes] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/site') && r.request().method() === 'PUT'),
              saveBtn.click(),
            ]);
            assert.equal(putRes.status(), 200, `Expected HTTP 200 on PUT /api/admin/site, got ${putRes.status()}`);

            await page.reload({ waitUntil: 'networkidle' });
            await (await adminTabControl(page, /param[eè]tres|r[eé]glages|mon blog/i)).click();
            assert.equal(await titleField.inputValue(), 'Entre deux souffles — Édition T4');

            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            const homeTxt = await page.locator('body').innerText();
            assert.match(homeTxt, /Entre deux souffles — Édition T4/);
            if (filledTagline) assert.match(homeTxt, /Récits vrais & souffle retrouvé/);

            await page.goto(`${srv.baseUrl}/a-propos`, { waitUntil: 'networkidle' });
            const aboutTxt = await page.locator('main').innerText();
            if (filledAboutTitle) assert.match(aboutTxt, /Mon chemin avec la maladie/);
            if (filledBio) assert.match(aboutTxt, /Témoigner pour briser le silence/);
            probes.assertClean('T4-03');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T4-04',
      name: 'Workload 4: Backup creation, destructive edits/delete & safe restore recover baseline',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const initialArticles = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          assert.ok(initialArticles.length >= 6);
          const dlRes = await fetch(`${srv.baseUrl}/api/admin/backup`, { headers: { Cookie: `eds_session=${srv.adminSession}` } });
          assert.equal(dlRes.status, 200);
          await apiJson(srv.baseUrl, `/api/admin/articles/${initialArticles[0].id}`, {
            method: 'PUT',
            body: { ...initialArticles[0], title: 'Marqueur Avant Backup' },
          });
          const backupsRes = (await apiJson(srv.baseUrl, '/api/admin/backups')).json;
          const snaps = Array.isArray(backupsRes) ? backupsRes : backupsRes.backups;
          const snapFile = typeof snaps[snaps.length - 1] === 'string' ? snaps[snaps.length - 1] : snaps[snaps.length - 1].filename || snaps[snaps.length - 1].name;

          // Destructive actions
          await apiJson(srv.baseUrl, `/api/admin/articles/${initialArticles[1].id}`, { method: 'DELETE' });
          await apiJson(srv.baseUrl, `/api/admin/articles/${initialArticles[0].id}`, {
            method: 'PUT',
            body: { ...initialArticles[0], title: 'Titre Corrompu T4' },
          });
          assert.equal((await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles.length, initialArticles.length - 1);

          // Restore
          const rest = await apiJson(srv.baseUrl, '/api/admin/restore', { method: 'POST', body: { filename: snapFile } });
          assert.equal(rest.status, 200);
          const recovered = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          assert.equal(recovered.length, initialArticles.length);
          assert.equal(recovered.some((a) => a.title === 'Titre Corrompu T4'), false);
        });
      },
    },
    {
      id: 'T4-05',
      name: 'Workload 5: Clean-room visual, link, image & console audit across all routes on desktop + mobile',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
            const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, vp, { ignoreExpected404: false });
            try {
              const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
              const allRoutes = [
                ...PUBLIC_ROUTES,
                ...R2_CATEGORY_SLUGS.map((s) => `/themes/${s}`),
                ...slugs,
              ];
              for (const r of allRoutes) {
                probes.reset();
                await verifyPublicRoute(page, srv.baseUrl, r, probes);
              }
            } finally {
              await context.close();
            }
          }
        });
      },
    },
    {
      id: 'T4-06',
      name: 'Workload 6: Reader browses catalogue, filters theme, searches répit & uses comfort mode across articles',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 700 });
          try {
            await page.goto(`${srv.baseUrl}/themes/courbatures-fatigue`, { waitUntil: 'networkidle' });
            assert.ok((await page.locator('a[href^="/articles/"]').count()) >= 1);

            await page.goto(`${srv.baseUrl}/articles`, { waitUntil: 'networkidle' });
            await searchInput(page).fill('répit');
            await searchInput(page).press('Enter');
            await page.waitForLoadState('networkidle');
            const firstLink = page.locator('a[href^="/articles/"]').first();
            await firstLink.click();
            await page.waitForLoadState('networkidle');

            const baseSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            await comfortSizeButton(page, 'Agrandie').click();
            await comfortThemeButton(page, 'Soir').click();
            const newSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            assert.ok(newSize > baseSize);

            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await page.waitForTimeout(100);
            assert.ok((await readingProgressElement(page).count()) >= 1);
            probes.assertClean('T4-06');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T4-07',
      name: 'Workload 7: Author consults plain-French Guide, uploads custom PNG & exports bundled site',
      fn: async () => {
        const guidePath = path.join(ctx.projectRoot, 'Guide-Autrice.html');
        const guideHtml = await fsp.readFile(guidePath, 'utf8');
        const visibleGuide = guideHtml.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ');
        assert.deepEqual(scanTextForR3Jargon(visibleGuide, 'Guide-Autrice.html'), []);

        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await (await adminTabControl(page, /aide|guide/i)).click();
            assert.deepEqual(scanTextForR3Jargon(await page.locator('body').innerText(), 'admin help'), []);

            await (await adminTabControl(page, /articles|mes articles/i)).click();
            await createArticleButton(page).click();
            const uploadInput = await ensureMediaFileInput(page);
            const [upRes] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/media') && r.request().method() === 'POST'),
              uploadInput.setInputFiles({ name: 'autrice.png', mimeType: 'image/png', buffer: VALID_PNG_BUFFER }),
            ]);
            const upJson = await upRes.json();
            const artRes = await apiJson(srv.baseUrl, '/api/admin/articles', {
              method: 'POST',
              body: buildArticlePayload({
                title: 'Article Photo Autrice T4',
                status: 'published',
                blocks: [{ id: 'p1', type: 'image', url: upJson.url, alt: 'Photo douce', caption: 'Matin calme' }],
              }),
            });
            await page.goto(`${srv.baseUrl}/articles/${artRes.json.article.slug}`, { waitUntil: 'networkidle' });
            assert.equal((await auditImages(page)).broken.length, 0);

            await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
            assert.equal(fs.existsSync(path.join(srv.exportDir, upJson.url.replace(/^\//, ''))), true);
            probes.assertClean('T4-07');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T4-08',
      name: 'Workload 8: Portable launcher check, empty-seed recovery, all 6 R2 themes & full R4 compliance audit',
      fn: async () => {
        const bat = await fsp.readFile(path.join(ctx.projectRoot, 'Ouvrir-Mon-Blog.bat'), 'utf8');
        const vbs = await fsp.readFile(path.join(ctx.projectRoot, 'Ouvrir-Mon-Blog.vbs'), 'utf8');
        assert.equal(/C:\\Users\\/i.test(bat), false);
        assert.equal(/C:\\Users\\/i.test(vbs), false);

        await withIsolatedServer(ctx, { emptyDataDir: true }, async (srv) => {
          const health = await apiJson(srv.baseUrl, '/api/health');
          assert.deepEqual(health.json, { ok: true });
          for (const slug of R2_CATEGORY_SLUGS) {
            const r = await fetch(`${srv.baseUrl}/themes/${slug}`);
            assert.equal(r.status, 200);
          }
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const wsAudit = await runR4Audit(ctx.projectRoot);
          const expAudit = await runR4Audit(srv.exportDir, { includeExport: true });
          assert.deepEqual(wsAudit.violations, []);
          assert.deepEqual(expAudit.violations, []);
        });
      },
    },
  ];

  return await runTestCases('Tier 4 (Real-World Workloads)', cases, ctx);
}
