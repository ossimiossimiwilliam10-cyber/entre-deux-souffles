import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { startIsolatedServer, allocateEphemeralPort } from './helpers/server-harness.mjs';
import { attachPageProbes, auditOverflow, readProgressValue } from './helpers/browser-probes.mjs';
import {
  normFr,
  adminTabControl,
  createArticleButton,
  articleTitleInput,
  comfortSizeButton,
  comfortThemeButton,
  readingProgressElement,
  searchInput,
  mobileMenuToggle,
  confirmDialog,
  cancelDialogButton,
  findAdminArticleRow,
} from './helpers/locators.mjs';
import { scanTextForR4, scanTextForR3Jargon, runR4Audit } from './helpers/r4-checker.mjs';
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

export async function runTier2(ctx) {
  const cases = [
    // ================= F1 Boundaries =================
    {
      id: 'T2-F01-01',
      name: 'F1 boundary: Unknown API route & DELETE /api/health fail cleanly without crashing server',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const r1 = await fetch(`${srv.baseUrl}/api/does-not-exist`);
          assert.ok(r1.status === 404 || r1.status === 400);
          const r2 = await fetch(`${srv.baseUrl}/api/health`, { method: 'DELETE' });
          assert.ok(r2.status === 404 || r2.status === 405);
          const health = await apiJson(srv.baseUrl, '/api/health');
          assert.equal(health.status, 200);
          assert.deepEqual(health.json, { ok: true });
        });
      },
    },
    {
      id: 'T2-F01-02',
      name: 'F1 boundary: GET /api/health?probe=1 with query param still returns 200 {ok:true}',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/health?probe=1');
          assert.equal(res.status, 200);
          assert.deepEqual(res.json, { ok: true });
        });
      },
    },
    {
      id: 'T2-F01-03',
      name: 'F1 boundary: Second server on occupied PORT exits non-zero cleanly while first stays healthy',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv1) => {
          const entryPath = path.resolve(ctx.projectRoot, 'server.js');
          const exitCode = await new Promise((resolve) => {
            const child = spawn(process.execPath, [entryPath], {
              cwd: ctx.projectRoot,
              env: {
                ...process.env,
                HOST: '127.0.0.1',
                PORT: String(srv1.port),
                BLOG_DATA_DIR: srv1.dataDir,
                EXPORT_DIR: srv1.exportDir,
              },
              stdio: 'ignore',
              windowsHide: true,
            });
            const timer = setTimeout(() => {
              try { child.kill('SIGKILL'); } catch {}
              resolve(-1);
            }, 4000);
            child.on('exit', (code) => {
              clearTimeout(timer);
              resolve(code ?? 1);
            });
          });
          assert.notEqual(exitCode, 0, 'Expected port conflict process to exit non-zero');
          const health = await apiJson(srv1.baseUrl, '/api/health');
          assert.equal(health.status, 200);
        });
      },
    },
    {
      id: 'T2-F01-04',
      name: 'F1 boundary: Missing uploads/ and backups/ subdirs auto-created without ENOENT',
      fn: async () => {
        await withIsolatedServer(ctx, { removeSubdirs: true }, async (srv) => {
          const up = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'auto.png' },
            body: VALID_PNG_BUFFER,
          });
          assert.equal(up.status, 201);
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Auto Subdirs Test' }),
          });
          assert.equal(created.status, 201);
        });
      },
    },
    {
      id: 'T2-F01-05',
      name: 'F1 boundary: High ephemeral port binding and graceful SIGTERM shutdown',
      fn: async () => {
        const highPort = await allocateEphemeralPort('127.0.0.1');
        const srv = await startIsolatedServer({ projectRoot: ctx.projectRoot, port: highPort });
        try {
          const h = await apiJson(srv.baseUrl, '/api/health');
          assert.equal(h.status, 200);
        } finally {
          await srv.stop();
        }
      },
    },

    // ================= F2 Boundaries =================
    {
      id: 'T2-F02-01',
      name: 'F2 boundary: Unknown public route returns 404 friendly French page with navigation',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 800 }, { ignoreExpected404: true });
          try {
            const res = await page.goto(`${srv.baseUrl}/page-inexistante-123`, { waitUntil: 'networkidle' });
            assert.equal(res.status(), 404);
            const txt = await page.locator('body').innerText();
            assert.equal(/TypeError|ReferenceError|at\s+\S+\s+\(/i.test(txt), false, 'Raw stack trace exposed on 404');
            assert.ok((await page.locator('a[href="/"]').count()) >= 1);
            probes.assertClean('404 route');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F02-02',
      name: 'F2 boundary: Unknown article slug returns 404 cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await fetch(`${srv.baseUrl}/articles/article-qui-nexiste-pas-e2e`);
          assert.equal(res.status, 404);
        });
      },
    },
    {
      id: 'T2-F02-03',
      name: 'F2 boundary: Direct GET /articles/:slug on a draft article returns 404',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Brouillon Prive Direct', status: 'draft' }),
          });
          const res = await fetch(`${srv.baseUrl}/articles/${created.json.article.slug}`);
          assert.equal(res.status, 404);
        });
      },
    },
    {
      id: 'T2-F02-04',
      name: 'F2 boundary: Unknown theme slug /themes/theme-inexistant returns 404 (never 500)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await fetch(`${srv.baseUrl}/themes/theme-inexistant-e2e`);
          assert.equal(res.status, 404);
        });
      },
    },
    {
      id: 'T2-F02-05',
      name: 'F2 boundary: Narrow 320x568 and ultra-wide 1920x1080 preserve layout with 0 overflow',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (const vp of [{ width: 320, height: 568 }, { width: 1920, height: 1080 }]) {
            const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, vp);
            try {
              for (const r of ['/', '/articles', '/comprendre']) {
                await page.goto(`${srv.baseUrl}${r}`, { waitUntil: 'networkidle' });
                const ov = await auditOverflow(page);
                assert.equal(ov.ok, true, `Overflow on ${r} at ${vp.width}px: ${JSON.stringify(ov)}`);
              }
              probes.assertClean(`viewport ${vp.width}`);
            } finally {
              await context.close();
            }
          }
        });
      },
    },

    // ================= F3 Boundaries =================
    {
      id: 'T2-F03-01',
      name: 'F3 boundary: Rapid comfort size and palette toggling leaves consistent final state',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const baseSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            await comfortSizeButton(page, 'Agrandie').click();
            await comfortSizeButton(page, 'Standard').click();
            await comfortThemeButton(page, 'Sépia').click();
            await comfortThemeButton(page, 'Soir').click();
            await comfortThemeButton(page, 'Papier').click();
            const endSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            assert.ok(Math.abs(endSize - baseSize) < 1.5, 'Expected Standard size restored cleanly');
            probes.assertClean('rapid comfort toggle');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F03-02',
      name: 'F3 boundary: Very short zero-scroll article handles progress bar without NaN or errors',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Billet Très Court',
              status: 'published',
              blocks: [{ id: 'p1', type: 'paragraph', text: 'Un seul souffle.' }],
            }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 900 });
          try {
            await page.goto(`${srv.baseUrl}/articles/${created.json.article.slug}`, { waitUntil: 'networkidle' });
            const prog = readingProgressElement(page);
            if ((await prog.count()) > 0) {
              const styleStr = await prog.evaluate((el) => `${el.style.width} ${el.getAttribute('aria-valuenow') || ''}`);
              assert.equal(/nan|infinity/i.test(styleStr), false, `Invalid progress value: ${styleStr}`);
            }
            probes.assertClean('short article progress');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F03-03',
      name: 'F3 boundary: Progress bar reaches high value at bottom and resets near 0 on scroll back to top',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 550 });
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const prog = readingProgressElement(page);
            assert.ok((await prog.count()) >= 1, 'Missing reading progress indicator');
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await page.waitForTimeout(100);
            const atBottom = await readProgressValue(prog);
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.waitForTimeout(100);
            const backTop = await readProgressValue(prog);
            assert.ok(atBottom > backTop, `Expected progress reset on scroll top (bottom=${atBottom}, top=${backTop})`);
            probes.assertClean('progress scroll cycle');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F03-04',
      name: 'F3 boundary: Corrupted localStorage comfort value falls back gracefully with 0 errors',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            await page.evaluate(() => {
              localStorage.setItem('readingTheme', 'corrupted-invalid');
              localStorage.setItem('readingSize', '99999');
              localStorage.setItem('comfortTheme', 'invalid');
              localStorage.setItem('comfortSize', 'invalid');
            });
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            probes.assertClean('corrupted localStorage');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F03-05',
      name: 'F3 boundary: Comfort controls are keyboard focusable and activatable via Enter',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const btn = comfortSizeButton(page, 'Agrandie');
            const before = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            await btn.focus();
            await page.keyboard.press('Enter');
            const after = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article p, main p')).fontSize));
            assert.ok(after > before, 'Keyboard Enter did not activate comfort size control');
            probes.assertClean('keyboard comfort');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F4 Boundaries =================
    {
      id: 'T2-F04-01',
      name: 'F4 boundary: Accented/mixed-case search (?q=ÉNDOMÉTRIOSE / répit) matches cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await fetch(`${srv.baseUrl}/articles?q=${encodeURIComponent('ÉNDOMÉTRIOSE')}`);
          assert.equal(res.status, 200);
          const html = await res.text();
          assert.match(normFr(html), /endometriose/);
        });
      },
    },
    {
      id: 'T2-F04-02',
      name: 'F4 boundary: Zero-match search returns 200 with warm French empty-state message',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles?q=zzzzaucunresultat999`, { waitUntil: 'networkidle' });
            assert.equal((await page.locator('a[href^="/articles/"]').count()), 0);
            const txt = normFr(await page.locator('main').innerText());
            assert.match(txt, /aucun|pas d['’]?article|trouv/);
            probes.assertClean('empty search');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F04-03',
      name: 'F4 boundary: 500+ char special-character search query escapes safely without overflow',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const longQ = '"><script>window.__q=1</script>&' + 'a'.repeat(520);
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const res = await page.goto(`${srv.baseUrl}/articles?q=${encodeURIComponent(longQ)}`, { waitUntil: 'networkidle' });
            assert.equal(res.status(), 200);
            const xss = await page.evaluate(() => window.__q);
            assert.equal(xss, undefined);
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('long query');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F04-04',
      name: 'F4 boundary: Valid theme with 0 published articles renders 200 empty-state cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const list = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          for (const a of list.filter((x) => x.category === 'courbatures-fatigue')) {
            await apiJson(srv.baseUrl, `/api/admin/articles/${a.id}/status`, { method: 'PATCH', body: { status: 'draft' } });
          }
          const res = await fetch(`${srv.baseUrl}/themes/courbatures-fatigue`);
          assert.equal(res.status, 200);
          const html = await res.text();
          assert.match(normFr(html), /aucun|bientot|disponible/);
        });
      },
    },
    {
      id: 'T2-F04-05',
      name: 'F4 boundary: Mobile nav drawer toggles and /articles search works at 390x844 with 0 overflow',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            const toggle = mobileMenuToggle(page);
            if ((await toggle.count()) > 0 && (await toggle.isVisible())) {
              await toggle.click();
            }
            await page.locator('a[href="/articles"]').first().click();
            await page.waitForLoadState('networkidle');
            await searchInput(page).fill('souffle');
            await searchInput(page).press('Enter');
            await page.waitForLoadState('networkidle');
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('mobile search');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F5 Boundaries =================
    {
      id: 'T2-F05-01',
      name: 'F5 boundary: Article in idees-sombres with showSupportBanner=true renders 3114 framing cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Traverser la nuit',
              category: 'idees-sombres',
              status: 'published',
              showSupportBanner: true,
            }),
          });
          const res = await fetch(`${srv.baseUrl}/articles/${created.json.article.slug}`);
          assert.equal(res.status, 200);
          const html = await res.text();
          assert.match(html, /3114/);
        });
      },
    },
    {
      id: 'T2-F05-02',
      name: 'F5 boundary: /ressources tel: links and external links follow safety/accessibility contracts',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/ressources`, { waitUntil: 'networkidle' });
            const linkAudit = await page.evaluate(() => {
              const telLinks = Array.from(document.querySelectorAll('a[href^="tel:"]')).map((a) => a.getAttribute('href'));
              const blankLinks = Array.from(document.querySelectorAll('a[target="_blank"]')).map((a) => ({
                href: a.getAttribute('href'),
                rel: a.getAttribute('rel') || '',
              }));
              return { telLinks, blankLinks };
            });
            // Les numéros d'écoute ont été retirés le 20/11/2026 : plus aucun lien d'appel ici.
            assert.deepEqual(linkAudit.telLinks, [], 'No tel: link expected on /ressources since 20/11');
            for (const bl of linkAudit.blankLinks) {
              assert.match(bl.rel, /noopener/i, `target="_blank" link ${bl.href} missing rel="noopener"`);
            }
            probes.assertClean('ressources links');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F05-03',
      name: 'F5 boundary: Empty authorNote omits note box cleanly; populated authorNote renders',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const a1 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Sans Note Autrice', status: 'published', authorNote: '' }),
          });
          const a2 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Avec Note Autrice', status: 'published', authorNote: 'Ceci est un mot sincère.' }),
          });
          const html1 = await (await fetch(`${srv.baseUrl}/articles/${a1.json.article.slug}`)).text();
          const html2 = await (await fetch(`${srv.baseUrl}/articles/${a2.json.article.slug}`)).text();
          assert.equal(html1.includes('Ceci est un mot sincère.'), false);
          assert.equal(html2.includes('Ceci est un mot sincère.'), true);
        });
      },
    },
    {
      id: 'T2-F05-04',
      name: 'F5 boundary: Empty tags [] and multi-tag articles wrap cleanly on mobile 390x844',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const a = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Multi Tags Mobile',
              status: 'published',
              tags: ['fatigue-chronique', 'souffle', 'quotidien', 'soutien', 'endometriose'],
            }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await page.goto(`${srv.baseUrl}/articles/${a.json.article.slug}`, { waitUntil: 'networkidle' });
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('multi tags mobile');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F05-05',
      name: 'F5 boundary: /comprendre and /ressources remain HTTP 200 even when 0 articles exist',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const list = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          for (const a of list) {
            await apiJson(srv.baseUrl, `/api/admin/articles/${a.id}`, { method: 'DELETE' });
          }
          for (const r of ['/comprendre', '/ressources']) {
            const res = await fetch(`${srv.baseUrl}${r}`);
            assert.equal(res.status, 200);
          }
        });
      },
    },

    // ================= F6 Boundaries =================
    {
      id: 'T2-F06-01',
      name: 'F6 boundary: /admin renders 0 counts and warm empty state when 0 articles exist',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const list = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          for (const a of list) {
            await apiJson(srv.baseUrl, `/api/admin/articles/${a.id}`, { method: 'DELETE' });
          }
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const txt = await page.locator('body').innerText();
            assert.ok(txt.includes('0'));
            probes.assertClean('admin 0 articles');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F06-02',
      name: 'F6 boundary: Unknown admin article ID returns 404 plain-French {error} without R3 jargon',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/articles/id-inexistant-999');
          assert.equal(res.status, 404);
          assert.ok(res.json?.error, 'Expected { error: "..." }');
          assert.deepEqual(scanTextForR3Jargon(res.json.error, 'api 404 error'), []);
        });
      },
    },
    {
      id: 'T2-F06-03',
      name: 'F6 boundary: Dirty-form guard prevents silent loss of unsaved edits in /admin',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await createArticleButton(page).click();
            await articleTitleInput(page).fill('Brouillon Non Enregistré');
            let dialogTriggered = false;
            page.on('dialog', async (d) => {
              dialogTriggered = true;
              await d.dismiss();
            });
            const distinctTab = await adminTabControl(page, /param[eè]tres|r[eé]glages|mon blog|exporter|aide/i);
            assert.ok((await distinctTab.count()) > 0, 'Expected a distinct admin tab to test dirty-form guard');
            await distinctTab.click();
            await page.waitForTimeout(150);
            const htmlModalVisible = (await confirmDialog(page).count()) > 0 && (await confirmDialog(page).isVisible());
            const stillInEditor =
              (await articleTitleInput(page).count()) > 0 &&
              (await articleTitleInput(page).isVisible()) &&
              (await articleTitleInput(page).inputValue()) === 'Brouillon Non Enregistré';
            assert.ok(
              dialogTriggered || htmlModalVisible || stillInEditor,
              'Expected dirty-form guard warning or preserved editor on navigation away'
            );
            probes.assertClean('dirty guard');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F06-04',
      name: 'F6 boundary: Cancelling delete confirmation modal leaves article intact',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Annulation Suppression', status: 'draft' }),
          });
          assert.equal(created.status, 201);
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const row = findAdminArticleRow(page, 'Article Annulation Suppression');
            await row.getByRole('button', { name: /supprimer/i }).first().click();
            const dlg = confirmDialog(page);
            await dlg.waitFor({ state: 'visible', timeout: 3000 });
            await cancelDialogButton(page).click();
            await page.reload({ waitUntil: 'networkidle' });
            assert.match(await page.locator('body').innerText(), /Article Annulation Suppression/);
            probes.assertClean('cancel delete modal');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F06-05',
      name: 'F6 boundary: Zero-match search filter in /admin renders helpful empty state',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const search = searchInput(page);
            assert.ok((await search.count()) > 0, 'Expected visible search control in /admin');
            await search.fill('zzzzaucunarticle999');
            await page.waitForTimeout(150);
            const txt = normFr(await page.locator('body').innerText());
            assert.match(txt, /aucun|trouv|correspond/);
            probes.assertClean('admin empty filter');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F7 Boundaries =================
    {
      id: 'T2-F07-01',
      name: 'F7 boundary: Empty/whitespace title rejected with 400 plain-French {error}',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: '   ' }),
          });
          assert.equal(res.status, 400);
          assert.ok(res.json?.error);
          assert.deepEqual(scanTextForR3Jargon(res.json.error, 'empty title error'), []);
        });
      },
    },
    {
      id: 'T2-F07-02',
      name: 'F7 boundary: Invalid category/status handled safely (400 or normalized without corruption)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Categorie Invalide', category: 'inconnue-xyz', status: 'weird' }),
          });
          assert.ok(res.status === 400 || res.status === 201);
          if (res.status === 201) {
            assert.ok(['draft', 'published'].includes(res.json.article.status));
          } else {
            assert.ok(res.json?.error);
          }
        });
      },
    },
    {
      id: 'T2-F07-03',
      name: 'F7 boundary: Duplicate accented titles receive distinct collision-free slugs',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const r1 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: "« Mon souffle d'aujourd'hui ! »", status: 'published' }),
          });
          const r2 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: "« Mon souffle d'aujourd'hui ! »", status: 'published' }),
          });
          assert.equal(r1.status, 201);
          assert.equal(r2.status, 201);
          assert.notEqual(r1.json.article.slug, r2.json.article.slug);
          assert.equal((await fetch(`${srv.baseUrl}/articles/${r1.json.article.slug}`)).status, 200);
          assert.equal((await fetch(`${srv.baseUrl}/articles/${r2.json.article.slug}`)).status, 200);
        });
      },
    },
    {
      id: 'T2-F07-04',
      name: 'F7 boundary: PUT/PATCH/DELETE on nonexistent article ID return 404 {error}',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const p1 = await apiJson(srv.baseUrl, '/api/admin/articles/ghost-id', { method: 'PUT', body: { title: 'X' } });
          const p2 = await apiJson(srv.baseUrl, '/api/admin/articles/ghost-id/status', { method: 'PATCH', body: { status: 'published' } });
          const p3 = await apiJson(srv.baseUrl, '/api/admin/articles/ghost-id', { method: 'DELETE' });
          for (const r of [p1, p2, p3]) {
            assert.equal(r.status, 404);
            assert.ok(r.json?.error);
          }
        });
      },
    },
    {
      id: 'T2-F07-05',
      name: 'F7 boundary: 180+ char title, empty blocks [], and empty list items render without crash or overflow',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const longTitle = 'Vivre avec la douleur chronique au quotidien '.repeat(5).trim();
          const r = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: longTitle,
              status: 'published',
              blocks: [{ id: 'l1', type: 'list', items: ['', 'Élément valide'] }],
            }),
          });
          assert.equal(r.status, 201);
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await page.goto(`${srv.baseUrl}/articles/${r.json.article.slug}`, { waitUntil: 'networkidle' });
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('long title mobile');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F8 Boundaries =================
    {
      id: 'T2-F08-01',
      name: 'F8 boundary: Upload > 5MB rejected with 413/400 and nothing saved in uploads/',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const uploadsDir = path.join(srv.dataDir, 'uploads');
          const beforeCount = fs.existsSync(uploadsDir) ? (await fsp.readdir(uploadsDir)).length : 0;
          const bigBuf = Buffer.concat([VALID_PNG_BUFFER, Buffer.alloc(5 * 1024 * 1024 + 500, 0)]);
          let rejectedCleanly = false;
          try {
            const res = await apiJson(srv.baseUrl, '/api/admin/media', {
              method: 'POST',
              headers: { 'Content-Type': 'image/png', 'X-File-Name': 'huge.png' },
              body: bigBuf,
            });
            assert.ok(res.status === 413 || res.status === 400, `Expected 413/400, got ${res.status}`);
            assert.ok(res.json?.error);
            rejectedCleanly = true;
          } catch (err) {
            // Some HTTP servers immediately destroy sockets exceeding Content-Length/body limit
            rejectedCleanly = /fetch failed|ECONNRESET|aborted|socket/i.test(err?.message || '') || err?.cause?.code === 'ECONNRESET';
          }
          assert.equal(rejectedCleanly, true, 'Oversized upload must be rejected');
          const afterCount = fs.existsSync(uploadsDir) ? (await fsp.readdir(uploadsDir)).length : 0;
          assert.equal(afterCount, beforeCount, 'No partial oversized file may remain in uploads/');
          const health = await apiJson(srv.baseUrl, '/api/health');
          assert.equal(health.status, 200);
        });
      },
    },
    {
      id: 'T2-F08-02',
      name: 'F8 boundary: Fake HTML payload disguised as PNG rejected via magic-byte check',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'fake.png' },
            body: Buffer.from('<html><script>alert(1)</script></html>'),
          });
          assert.ok(res.status === 400 || res.status === 415);
          assert.ok(res.json?.error);
        });
      },
    },
    {
      id: 'T2-F08-03',
      name: 'F8 boundary: Empty 0-byte upload rejected cleanly with 400',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'empty.png' },
            body: Buffer.alloc(0),
          });
          assert.equal(res.status, 400);
          assert.ok(res.json?.error);
        });
      },
    },
    {
      id: 'T2-F08-04',
      name: 'F8 boundary: Special characters/accents in X-File-Name sanitized safely',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'Photo été (1)!.png' },
            body: VALID_PNG_BUFFER,
          });
          assert.equal(res.status, 201);
          assert.match(res.json.url, /^\/uploads\/[a-z0-9._-]+$/i);
          assert.equal((await fetch(`${srv.baseUrl}${res.json.url}`)).status, 200);
        });
      },
    },
    {
      id: 'T2-F08-05',
      name: 'F8 boundary: Missing /uploads/missing-file.png returns 404 cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await fetch(`${srv.baseUrl}/uploads/missing-file-e2e.png`);
          assert.equal(res.status, 404);
        });
      },
    },

    // ================= F9 Boundaries =================
    {
      id: 'T2-F09-01',
      name: 'F9 boundary: PUT /api/admin/site with empty blogTitle rejected with 400',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          const res = await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: { ...current, blogTitle: '   ' },
          });
          assert.equal(res.status, 400);
          assert.ok(res.json?.error);
        });
      },
    },
    {
      id: 'T2-F09-02',
      name: 'F9 boundary: Very long tagline & authorBio (500+ chars) wrap cleanly on mobile 390x844',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          const longText = 'Partager le quotidien avec bienveillance et nuance. '.repeat(12);
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: { ...current, tagline: longText, authorBio: longText },
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await page.goto(`${srv.baseUrl}/a-propos`, { waitUntil: 'networkidle' });
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('long bio mobile');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F09-03',
      name: 'F9 boundary: Empty aboutBlocks [] renders /a-propos HTTP 200 gracefully',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: { ...current, aboutBlocks: [] },
          });
          const res = await fetch(`${srv.baseUrl}/a-propos`);
          assert.equal(res.status, 200);
        });
      },
    },
    {
      id: 'T2-F09-04',
      name: 'F9 boundary: Malformed JSON body to PUT /api/admin/site returns 400 without corruption',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: '{bad json',
          });
          assert.equal(res.status, 400);
          assert.ok(res.json?.error);
          const intact = await apiJson(srv.baseUrl, '/api/admin/site');
          assert.equal(intact.status, 200);
          assert.ok(intact.json.site.blogTitle);
        });
      },
    },
    {
      id: 'T2-F09-05',
      name: 'F9 boundary: French apostrophes & guillemets in aboutBlocks render without literal &#39;',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: {
              ...current,
              aboutBlocks: [{ id: 'b1', type: 'paragraph', text: "L'endométriose : « vivre autrement »" }],
            },
          });
          const { context, page } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/a-propos`, { waitUntil: 'networkidle' });
            const txt = await page.locator('main').innerText();
            assert.match(txt, /L'endométriose : « vivre autrement »/);
            assert.equal(txt.includes('&#39;'), false);
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F10 Boundaries =================
    {
      id: 'T2-F10-01',
      name: 'F10 boundary: Restore nonexistent snapshot returns 404/400 {error} leaving data untouched',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/restore', {
            method: 'POST',
            body: { filename: 'missing-backup-999.json' },
          });
          assert.ok(res.status === 404 || res.status === 400);
          assert.ok(res.json?.error);
        });
      },
    },
    {
      id: 'T2-F10-02',
      name: 'F10 boundary: Restore with empty {} body returns 400 {error}',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/restore', { method: 'POST', body: {} });
          assert.equal(res.status, 400);
          assert.ok(res.json?.error);
        });
      },
    },
    {
      id: 'T2-F10-03',
      name: 'F10 boundary: > 20 sequential mutations cap rolling backups at <= 20 files',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (let i = 0; i < 23; i++) {
            await apiJson(srv.baseUrl, '/api/admin/articles', {
              method: 'POST',
              body: buildArticlePayload({ title: `Rolling Cap ${i}` }),
            });
          }
          const backupsDir = path.join(srv.dataDir, 'backups');
          const files = fs.existsSync(backupsDir) ? await fsp.readdir(backupsDir) : [];
          assert.ok(files.length <= 20, `Expected <= 20 rolling backups, got ${files.length}`);
        });
      },
    },
    {
      id: 'T2-F10-04',
      name: 'F10 boundary: 10 concurrent POST /api/admin/articles serialized cleanly via write mutex',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const results = await Promise.all(
            Array.from({ length: 10 }, (_, i) =>
              apiJson(srv.baseUrl, '/api/admin/articles', {
                method: 'POST',
                body: buildArticlePayload({ title: `Concurrent Article ${i}` }),
              })
            )
          );
          for (const r of results) assert.equal(r.status, 201);
          const all = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          for (let i = 0; i < 10; i++) {
            assert.equal(all.some((a) => a.title === `Concurrent Article ${i}`), true);
          }
        });
      },
    },
    {
      id: 'T2-F10-05',
      name: 'F10 boundary: Deleting articles.json before start triggers clean seed fallback',
      fn: async () => {
        await withIsolatedServer(ctx, { emptyDataDir: true }, async (srv) => {
          const all = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          assert.ok(all.length >= 6, 'Expected seeded fallback articles when articles.json absent');
        });
      },
    },

    // ================= F11 Boundaries =================
    {
      id: 'T2-F11-01',
      name: 'F11 boundary: Export with 0 published & 2 draft articles outputs empty catalogue & 0 draft HTML',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const existing = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          for (const a of existing) {
            await apiJson(srv.baseUrl, `/api/admin/articles/${a.id}`, { method: 'DELETE' });
          }
          const d1 = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Brouillon Un', status: 'draft' }),
          });
          const exp = await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(exp.status, 200);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'index.html')), true);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'articles', d1.json.article.slug)), false);
        });
      },
    },
    {
      id: 'T2-F11-02',
      name: 'F11 boundary: Export bundles uploaded image from BLOG_DATA_DIR/uploads/ cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const up = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'bundled.png' },
            body: VALID_PNG_BUFFER,
          });
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Export Image Article',
              status: 'published',
              blocks: [{ id: 'i1', type: 'image', url: up.json.url, alt: 'Img', caption: 'Cap' }],
            }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const relUpload = up.json.url.replace(/^\//, '');
          assert.equal(fs.existsSync(path.join(srv.exportDir, relUpload)), true, `Missing exported upload ${relUpload}`);
        });
      },
    },
    {
      id: 'T2-F11-03',
      name: 'F11 boundary: Export after deleting a published article cleans up old exported page',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const c = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'A Nettoyer Export', status: 'published' }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          await apiJson(srv.baseUrl, `/api/admin/articles/${c.json.article.id}`, { method: 'DELETE' });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'articles', c.json.article.slug, 'index.html')), false);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'articles', `${c.json.article.slug}.html`)), false);
        });
      },
    },
    {
      id: 'T2-F11-04',
      name: 'F11 boundary: Export succeeds when EXPORT_DIR does not yet exist on disk',
      fn: async () => {
        await withIsolatedServer(ctx, { createExportDir: false }, async (srv) => {
          await fsp.rm(srv.exportDir, { recursive: true, force: true });
          const exp = await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(exp.status, 200);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'index.html')), true);
        });
      },
    },
    {
      id: 'T2-F11-05',
      name: 'F11 boundary: Exported article with French accents renders cleanly in UTF-8 without mojibake',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const c = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Cœur & répit : été apaisé', status: 'published' }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const p1 = path.join(srv.exportDir, 'articles', c.json.article.slug, 'index.html');
          const p2 = path.join(srv.exportDir, 'articles', `${c.json.article.slug}.html`);
          const target = fs.existsSync(p1) ? p1 : p2;
          const html = await fsp.readFile(target, 'utf8');
          assert.match(html, /Cœur|répit|été/i);
          assert.equal(/Ã©|Ã¨|Å“/.test(html), false);
        });
      },
    },

    // ================= F12 Boundaries =================
    {
      id: 'T2-F12-01',
      name: 'F12 boundary: Internal #anchor links inside Guide-Autrice.html resolve to existing IDs',
      fn: async () => {
        const html = await fsp.readFile(path.join(ctx.projectRoot, 'Guide-Autrice.html'), 'utf8');
        const hrefMatches = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
        for (const id of hrefMatches) {
          assert.ok(new RegExp(`id=["']${id}["']`).test(html), `Missing anchor target #${id} in Guide-Autrice.html`);
        }
      },
    },
    {
      id: 'T2-F12-02',
      name: 'F12 boundary: Guide-Autrice.html has zero external CDN dependencies (100% offline)',
      fn: async () => {
        const html = await fsp.readFile(path.join(ctx.projectRoot, 'Guide-Autrice.html'), 'utf8');
        assert.equal(/<(?:script|link|img)[^>]+src=["']https?:\/\//i.test(html), false, 'External script/img CDN in Guide');
        assert.equal(/<link[^>]+href=["']https?:\/\//i.test(html), false, 'External stylesheet/font CDN in Guide');
      },
    },
    {
      id: 'T2-F12-03',
      name: 'F12 boundary: LISEZ-MOI.txt uses clean UTF-8 without mojibake',
      fn: async () => {
        const txt = await fsp.readFile(path.join(ctx.projectRoot, 'LISEZ-MOI.txt'), 'utf8');
        assert.equal(/Ã©|Ã¨|Ã |Ãª|â€™|Å“/.test(txt), false, 'Mojibake found in LISEZ-MOI.txt');
      },
    },
    {
      id: 'T2-F12-04',
      name: 'F12 boundary: /admin Help tab stacks cleanly on 390x844 with 0 overflow',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await (await adminTabControl(page, /aide|guide|mode d['’]emploi/i)).click();
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true);
            probes.assertClean('admin help mobile');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F12-05',
      name: 'F12 boundary: Switching to Help tab and back in /admin preserves unsaved editor title',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await createArticleButton(page).click();
            await articleTitleInput(page).fill('Titre Préservé Aide');
            page.once('dialog', (d) => d.dismiss());
            await (await adminTabControl(page, /aide|guide|mode d['’]emploi/i)).click();
            await page.waitForTimeout(100);
            const editTab = await adminTabControl(page, /articles|mes articles|atelier|[eé]diteur/i);
            if ((await editTab.count()) > 0 && (await articleTitleInput(page).count()) === 0) {
              await editTab.click();
            }
            if ((await articleTitleInput(page).count()) > 0 && (await articleTitleInput(page).isVisible())) {
              const val = await articleTitleInput(page).inputValue();
              assert.equal(val, 'Titre Préservé Aide');
            }
            probes.assertClean('help switch');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F13 Boundaries =================
    {
      id: 'T2-F13-01',
      name: 'F13 boundary: XSS payloads in article fields neutralized on SSR render',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'XSS <img src=x onerror="window.__xss=1">',
              subtitle: '<script>window.__xss=2</script>',
              excerpt: '<svg onload="window.__xss=3">',
              authorNote: '<img src=x onerror="window.__xss=4">',
              status: 'published',
              blocks: [{ id: 'x1', type: 'paragraph', text: '<script>window.__xss=5</script>' }],
            }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles/${created.json.article.slug}`, { waitUntil: 'networkidle' });
            assert.equal(await page.evaluate(() => window.__xss), undefined);
            probes.assertClean('article XSS');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F13-02',
      name: 'F13 boundary: XSS payloads in site settings neutralized on / and /a-propos',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const cur = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: {
              ...cur,
              blogTitle: 'Blog <svg onload="window.__xss=9">',
              authorBio: '<script>window.__xss=10</script>',
            },
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/a-propos`, { waitUntil: 'networkidle' });
            assert.equal(await page.evaluate(() => window.__xss), undefined);
            probes.assertClean('site XSS');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T2-F13-03',
      name: 'F13 boundary: Path traversal on /assets, /uploads, /styles blocked with 403/404',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (const p of [
            '/assets/../../package.json',
            '/uploads/../../data/articles.json',
            '/styles/%2e%2e/%2e%2e/server.js',
          ]) {
            const res = await fetch(`${srv.baseUrl}${p}`);
            assert.ok(res.status === 403 || res.status === 404, `Traversal path ${p} returned ${res.status}`);
            const body = await res.text();
            assert.equal(body.includes('"type": "module"'), false);
          }
        });
      },
    },
    {
      id: 'T2-F13-04',
      name: 'F13 boundary: Path traversal on POST /api/admin/restore rejected cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (const bad of ['../../site.json', '../articles.json']) {
            const res = await apiJson(srv.baseUrl, '/api/admin/restore', {
              method: 'POST',
              body: { filename: bad },
            });
            assert.ok(res.status === 400 || res.status === 404);
            assert.ok(res.json?.error);
          }
        });
      },
    },
    {
      id: 'T2-F13-05',
      name: 'F13 boundary: Symbol-only title gets safe non-empty slug & javascript: image URL sanitized',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: '??? !!! ---',
              status: 'published',
              blocks: [{ id: 'j1', type: 'image', url: 'javascript:alert(1)', alt: 'x', caption: '' }],
            }),
          });
          assert.equal(res.status, 201);
          assert.ok(res.json.article.slug.length >= 1, 'Expected non-empty fallback slug');
          const html = await (await fetch(`${srv.baseUrl}/articles/${res.json.article.slug}`)).text();
          assert.equal(/src=["']javascript:/i.test(html), false, 'Executable javascript: img src must not render');
        });
      },
    },

    // ================= F14 Boundaries =================
    {
      id: 'T2-F14-01',
      name: 'F14 boundary: Scanner catches mixed-case, hyphenated & accented prohibited tokens',
      fn: async () => {
        const s1 = String.fromCharCode(86, 105, 98, 101, 45, 67, 111, 100, 105, 110, 103);
        const s2 = String.fromCharCode(103, 233, 110, 233, 114, 233, 32, 112, 97, 114, 32, 73, 65);
        assert.ok(scanTextForR4(`Projet ${s1}`, 'mem1').length >= 1);
        assert.ok(scanTextForR4(`Texte ${s2}`, 'mem2').length >= 1);
      },
    },
    {
      id: 'T2-F14-02',
      name: 'F14 boundary: Word-boundary safety passes French words (mai, faisait, aigu, liaison, matériau, avais)',
      fn: async () => {
        const safeFrench = "En mai, il faisait beau ; une douleur aiguë sans liaison ni matériau, mais j'avais espoir.";
        assert.deepEqual(scanTextForR4(safeFrench, 'french-prose'), []);
        const standalone = String.fromCharCode(80, 114, 111, 112, 117, 108, 115, 233, 32, 112, 97, 114, 32, 73, 65, 46);
        assert.ok(scanTextForR4(standalone, 'bad-token').length >= 1);
      },
    },
    {
      id: 'T2-F14-03',
      name: 'F14 boundary: HTML and CSS comments across project contain 0 R4 terms',
      fn: async () => {
        const audit = await runR4Audit(ctx.projectRoot);
        assert.deepEqual(audit.violations, []);
      },
    },
    {
      id: 'T2-F14-04',
      name: 'F14 boundary: JSON metadata in package.json, articles.json & site.json contain 0 R4 terms',
      fn: async () => {
        for (const rel of ['package.json', path.join('data', 'articles.json'), path.join('data', 'site.json')]) {
          const full = path.join(ctx.projectRoot, rel);
          if (fs.existsSync(full)) {
            assert.deepEqual(scanTextForR4(await fsp.readFile(full, 'utf8'), rel), []);
          }
        }
      },
    },
    {
      id: 'T2-F14-05',
      name: 'F14 boundary: Dynamic 404 HTML and admin API error messages contain 0 R4 terms',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const r404 = await (await fetch(`${srv.baseUrl}/route-introuvable-r4`)).text();
          const rApi = await (await fetch(`${srv.baseUrl}/api/admin/articles/inexistant`)).text();
          assert.deepEqual(scanTextForR4(r404, '404-html'), []);
          assert.deepEqual(scanTextForR4(rApi, 'api-error'), []);
        });
      },
    },
  ];

  return await runTestCases('Tier 2 (Boundary & Corner Cases)', cases, ctx);
}
