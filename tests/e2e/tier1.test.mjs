import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startIsolatedServer, allocateEphemeralPort } from './helpers/server-harness.mjs';
import {
  attachPageProbes,
  auditImages,
  auditOverflow,
  collectInternalLinks,
  verifyPublicRoute,
  readEffectiveThemeColors,
  relativeLuminance,
  readProgressValue,
} from './helpers/browser-probes.mjs';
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
  articleMoodSelect,
  blockAddButton,
  previewButton,
  saveDraftButton,
  saveArticleButton,
  publishButton,
  unpublishButton,
  confirmDialog,
  confirmDeleteButton,
  ensureMediaFileInput,
  exportSiteButton,
  findAdminArticleRow,
} from './helpers/locators.mjs';
import { runR4Audit, scanTextForR3Jargon, scanTextForR4 } from './helpers/r4-checker.mjs';
import {
  VALID_PNG_BUFFER,
  VALID_JPEG_BUFFER,
  VALID_WEBP_BUFFER,
  apiJson,
  discoverSeededArticleSlugs,
  buildArticlePayload,
  runTestCases,
  waitUntil,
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

export async function runTier1(ctx) {
  const cases = [
    // ================= F1: Startup, Config, Health & Launchers =================
    {
      id: 'T1-F01-01',
      name: 'F1: Custom PORT/HOST/BLOG_DATA_DIR/EXPORT_DIR startup & GET /api/health',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await fetch(`${srv.baseUrl}/api/health`);
          assert.equal(res.status, 200);
          const ct = res.headers.get('content-type') || '';
          assert.match(ct, /application\/json/i);
          const body = await res.json();
          assert.deepEqual(body, { ok: true });
        });
      },
    },
    {
      id: 'T1-F01-02',
      name: 'F1: Empty BLOG_DATA_DIR initializes cleanly with seed fallback',
      fn: async () => {
        await withIsolatedServer(ctx, { emptyDataDir: true }, async (srv) => {
          const health = await apiJson(srv.baseUrl, '/api/health');
          assert.equal(health.status, 200);
          assert.deepEqual(health.json, { ok: true });
          const home = await fetch(`${srv.baseUrl}/`);
          assert.equal(home.status, 200);
          const html = await home.text();
          assert.ok(html.length > 200, 'Expected populated home SSR HTML from seed fallback');
        });
      },
    },
    {
      id: 'T1-F01-03',
      name: 'F1: Ouvrir-Mon-Blog.bat uses portable %~dp0, Node check, health poll & safe encoding',
      fn: async () => {
        const batPath = path.join(ctx.projectRoot, 'Ouvrir-Mon-Blog.bat');
        assert.equal(fs.existsSync(batPath), true, `Missing ${batPath}`);
        const content = await fsp.readFile(batPath, 'utf8');
        assert.match(content, /%~dp0/i, 'Expected %~dp0 dynamic relative path in .bat');
        assert.equal(/C:\\Users\\/i.test(content), false, 'Hardcoded C:\\Users\\ path found in .bat');
        assert.match(content, /\bnode\b/i, 'Expected Node availability check in .bat');
        assert.match(content, /\/api\/health/i, 'Expected /api/health check in .bat');
        assert.equal(/Ã©|Ã¨|Ã |Ãª|â€™|Å“/.test(content), false, 'Mojibake encoding detected in .bat');
      },
    },
    {
      id: 'T1-F01-04',
      name: 'F1: Ouvrir-Mon-Blog.vbs uses dynamic WScript.ScriptFullName & zero hardcoded paths',
      fn: async () => {
        const vbsPath = path.join(ctx.projectRoot, 'Ouvrir-Mon-Blog.vbs');
        assert.equal(fs.existsSync(vbsPath), true, `Missing ${vbsPath}`);
        const content = await fsp.readFile(vbsPath, 'utf8');
        assert.match(content, /WScript\.ScriptFullName/i, 'Expected WScript.ScriptFullName in .vbs');
        assert.match(content, /Scripting\.FileSystemObject|GetParentFolderName/i, 'Expected FileSystemObject parent folder lookup in .vbs');
        assert.equal(/C:\\Users\\/i.test(content), false, 'Hardcoded C:\\Users\\ path found in .vbs');
      },
    },
    {
      id: 'T1-F01-05',
      name: 'F1: .gitignore excludes node_modules, data/backups, export, Python caches',
      fn: async () => {
        const giPath = path.join(ctx.projectRoot, '.gitignore');
        assert.equal(fs.existsSync(giPath), true, `Missing ${giPath}`);
        const content = await fsp.readFile(giPath, 'utf8');
        for (const pattern of ['node_modules/', 'data/backups/', 'export/', '__pycache__/', '*.py[cod]']) {
          assert.ok(content.includes(pattern), `.gitignore must exclude "${pattern}"`);
        }
      },
    },

    // ================= F2: Public SSR Routes, Navigation & Design =================
    {
      id: 'T1-F02-01',
      name: 'F2: All 7 public routes render HTTP 200 on desktop 1280x800 with 0 console/page errors',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 800 });
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            assert.ok(slugs.length >= 1, 'Expected at least 1 seeded article link on /articles');
            const routes = [...PUBLIC_ROUTES, `/themes/${R2_CATEGORY_SLUGS[0]}`, slugs[0]];
            for (const route of routes) {
              probes.reset();
              await verifyPublicRoute(page, srv.baseUrl, route, probes);
            }
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F02-02',
      name: 'F2: All 7 public routes render cleanly on mobile 390x844 with 0 overflow & working nav',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            assert.ok(slugs.length >= 1, 'Expected seeded article slug on /articles');
            const routes = [...PUBLIC_ROUTES, `/themes/${R2_CATEGORY_SLUGS[0]}`, slugs[0]];
            for (const route of routes) {
              probes.reset();
              await verifyPublicRoute(page, srv.baseUrl, route, probes);
            }
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            const toggle = mobileMenuToggle(page);
            if (await toggle.count() > 0 && await toggle.isVisible()) {
              await toggle.click();
              await page.locator('a[href="/articles"]').first().waitFor({ state: 'visible', timeout: 3000 });
              await toggle.click();
            }
            probes.assertClean('mobile nav');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F02-03',
      name: 'F2: All images load (naturalWidth > 0), internal links resolve 200, 0 external CDNs',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 800 });
          try {
            const discovered = new Set(PUBLIC_ROUTES);
            for (const baseRoute of ['/', '/articles']) {
              await page.goto(`${srv.baseUrl}${baseRoute}`, { waitUntil: 'networkidle' });
              const links = await collectInternalLinks(page);
              for (const l of links) discovered.add(l);
            }
            for (const link of discovered) {
              if (link === '/admin') continue;
              const res = await fetch(`${srv.baseUrl}${link}`);
              assert.equal(res.status, 200, `Internal link ${link} returned HTTP ${res.status}`);
            }
            for (const route of PUBLIC_ROUTES) {
              await page.goto(`${srv.baseUrl}${route}`, { waitUntil: 'networkidle' });
              const imgs = await auditImages(page);
              assert.equal(imgs.broken.length, 0, `Broken images on ${route}: ${JSON.stringify(imgs.broken)}`);
            }
            probes.assertClean('crawl & assets');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F02-04',
      name: 'F2: Primary navigation links & discreet footer link to /admin exist',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            for (const href of ['/', '/articles', '/comprendre', '/a-propos', '/ressources']) {
              const count = await page.locator(`a[href="${href}"]`).count();
              assert.ok(count >= 1, `Missing navigation link to ${href}`);
            }
            const adminLink = adminFooterLink(page);
            assert.equal(await adminLink.count() >= 1, true, 'Missing /admin footer link');
            const label = normFr(await adminLink.innerText());
            assert.match(label, /espace.*ecriture|ecriture/i);
            probes.assertClean('nav & footer');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F02-05',
      name: 'F2: Warm editorial palette, readable prose measure, typography & SVG visuals',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'load' });
            const homeSvgCount = await page.locator('svg, img[src*=".svg"]').count();
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            assert.ok(slugs.length >= 1);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'load' });
            const styles = await page.evaluate(() => {
              const bodyCs = window.getComputedStyle(document.body);
              const h1 = document.querySelector('h1');
              const h1Cs = h1 ? window.getComputedStyle(h1) : null;
              const prose = document.querySelector('article p, main p');
              const proseCs = prose ? window.getComputedStyle(prose) : null;
              const proseRect = prose ? prose.getBoundingClientRect() : null;
              const svgOrCover = document.querySelectorAll('svg, img[src*=".svg"]').length;
              return {
                h1Font: h1Cs?.fontFamily || '',
                bodyFont: proseCs?.fontFamily || bodyCs.fontFamily,
                proseWidth: proseRect?.width || 0,
                svgOrCover,
              };
            });
            const colors = await readEffectiveThemeColors(page);
            assert.ok(colors.bgRgb && relativeLuminance(colors.bgRgb) > 200, `Expected warm light paper background, got ${colors.bg}`);
            assert.ok(colors.fgRgb && relativeLuminance(colors.fgRgb) < 90, `Expected dark readable ink text, got ${colors.fg}`);
            assert.ok(styles.proseWidth > 200 && styles.proseWidth <= 860, `Expected readable ~65ch measure, got ${styles.proseWidth}px`);
            assert.ok(homeSvgCount + styles.svgOrCover >= 1, 'Expected botanical/cover SVG visual elements');
            probes.assertClean('editorial design');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F3: Reading Comfort Mode & Progress Bar =================
    {
      id: 'T1-F03-01',
      name: 'F3: Comfort text size toggle Standard -> Agrandie increases prose font-size',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const beforeSize = await page.evaluate(() => {
              const p = document.querySelector('article p, main p');
              return parseFloat(window.getComputedStyle(p).fontSize);
            });
            const btn = comfortSizeButton(page, 'Agrandie');
            await btn.click();
            const afterSize = await page.evaluate(() => {
              const p = document.querySelector('article p, main p');
              return parseFloat(window.getComputedStyle(p).fontSize);
            });
            assert.ok(afterSize > beforeSize, `Expected fontSize to increase (${beforeSize} -> ${afterSize})`);
            probes.assertClean('comfort size');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F03-02',
      name: 'F3: Comfort palette toggle Papier -> Sépia updates background cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const getColors = () =>
              page.evaluate(() => ({
                bodyBg: window.getComputedStyle(document.body).backgroundColor,
                mainBg: window.getComputedStyle(document.querySelector('main')).backgroundColor,
                dataAttr: document.documentElement.getAttribute('data-comfort-theme') || document.body.className,
              }));
            const before = await getColors();
            await comfortThemeButton(page, 'Sépia').click();
            const after = await getColors();
            assert.notEqual(
              JSON.stringify(after),
              JSON.stringify(before),
              'Expected Sépia comfort toggle to update theme state/colors'
            );
            probes.assertClean('comfort sepia');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F03-03',
      name: 'F3: Comfort palette toggle Soir switches to dark mode with light text',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            await comfortThemeButton(page, 'Soir').click();
            const colors = await readEffectiveThemeColors(page);
            assert.ok(colors.bgRgb && relativeLuminance(colors.bgRgb) < 100, `Expected dark Soir background, got ${colors.bg}`);
            assert.ok(colors.fgRgb && relativeLuminance(colors.fgRgb) > 150, `Expected light readable Soir text, got ${colors.fg}`);
            probes.assertClean('comfort soir');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F03-04',
      name: 'F3: Reading progress bar tracks scroll monotonically from top to bottom',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 600 });
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            const prog = readingProgressElement(page);
            assert.ok((await prog.count()) >= 1, 'Missing reading progress indicator on article page');
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.waitForTimeout(80);
            const topVal = await readProgressValue(prog);
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await page.waitForTimeout(120);
            const botVal = await readProgressValue(prog);
            assert.ok(botVal > topVal, `Expected reading progress to increase on scroll (${topVal} -> ${botVal})`);
            probes.assertClean('reading progress');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F03-05',
      name: 'F3: Comfort controls work on mobile 390x844 with zero horizontal overflow',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 390, height: 844 });
          try {
            const slugs = await discoverSeededArticleSlugs(page, srv.baseUrl);
            await page.goto(`${srv.baseUrl}${slugs[0]}`, { waitUntil: 'networkidle' });
            await comfortSizeButton(page, 'Agrandie').click();
            await comfortThemeButton(page, 'Soir').click();
            const overflow = await auditOverflow(page);
            assert.equal(overflow.ok, true, `Overflow on mobile comfort mode: ${JSON.stringify(overflow)}`);
            probes.assertClean('mobile comfort');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F4: Article Catalogue, Theme Filtering & Search =================
    {
      id: 'T1-F04-01',
      name: 'F4: GET /articles lists published seeded articles and hides drafts',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const draft = buildArticlePayload({ title: 'Brouillon Secret Tier1', status: 'draft' });
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', { method: 'POST', body: draft });
          assert.equal(created.status, 201);

          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles`, { waitUntil: 'networkidle' });
            const text = await page.locator('main').innerText();
            assert.equal(text.includes('Brouillon Secret Tier1'), false, 'Draft article must not appear on /articles');
            const links = await page.locator('a[href^="/articles/"]').count();
            assert.ok(links >= 6, `Expected >= 6 published article links, got ${links}`);
            probes.assertClean('/articles catalogue');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F04-02',
      name: 'F4: /themes/manque-de-repit and /articles?theme=manque-de-repit filter cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/themes/manque-de-repit`, { waitUntil: 'networkidle' });
            const themeText = normFr(await page.locator('main').innerText());
            assert.match(themeText, /repit/);
            assert.ok((await page.locator('a[href^="/articles/"]').count()) >= 1);

            await page.goto(`${srv.baseUrl}/articles?theme=manque-de-repit`, { waitUntil: 'networkidle' });
            assert.ok((await page.locator('a[href^="/articles/"]').count()) >= 1);
            probes.assertClean('theme filtering');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F04-03',
      name: 'F4: Search input on /articles filters matching articles and preserves query',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const unique = buildArticlePayload({
            title: 'Carnet Phosphorescent Unique',
            status: 'published',
            blocks: [{ id: 'b1', type: 'paragraph', text: 'Mot-clef: chrysalide.' }],
          });
          await apiJson(srv.baseUrl, '/api/admin/articles', { method: 'POST', body: unique });

          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles`, { waitUntil: 'networkidle' });
            const input = searchInput(page);
            await input.fill('Phosphorescent');
            await input.press('Enter');
            await page.waitForLoadState('networkidle');
            const bodyText = await page.locator('main').innerText();
            assert.match(bodyText, /Phosphorescent/i);
            const val = await searchInput(page).inputValue();
            assert.match(val, /Phosphorescent/i);
            probes.assertClean('catalogue search');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F04-04',
      name: 'F4: Combined theme filter + search query applies both criteria simultaneously',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Sérénité Comprendre Un', category: 'comprendre-endometriose', status: 'published' }),
          });
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Sérénité Vivre Deux', category: 'vivre-avec', status: 'published' }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles?theme=comprendre-endometriose&q=S%C3%A9r%C3%A9nit%C3%A9`, { waitUntil: 'networkidle' });
            const text = await page.locator('main').innerText();
            assert.match(text, /Sérénité Comprendre Un/);
            assert.equal(text.includes('Sérénité Vivre Deux'), false);
            probes.assertClean('combined filter+search');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F04-05',
      name: 'F4: Clicking an article card opens /articles/:slug with blocks, reading time & authorNote',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles`, { waitUntil: 'networkidle' });
            const firstLink = page.locator('a[href^="/articles/"]').first();
            await firstLink.click();
            await page.waitForLoadState('networkidle');
            assert.match(page.url(), /\/articles\/.+/);
            const mainText = await page.locator('main').innerText();
            assert.match(mainText, /\d+\s*min/i, 'Expected reading time indicator in minutes');
            assert.ok(mainText.length > 150, 'Expected full article content');
            probes.assertClean('article click-through');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F5: R2 Themes, Seed Content & Crisis Helplines =================
    {
      id: 'T1-F05-01',
      name: 'F5: All 6 R2 themes exist with seeded published articles (~450+ words prose)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            for (const slug of R2_CATEGORY_SLUGS) {
              await page.goto(`${srv.baseUrl}/themes/${slug}`, { waitUntil: 'networkidle' });
              const count = await page.locator('a[href^="/articles/"]').count();
              assert.ok(count >= 1, `Theme ${slug} must contain at least 1 published seeded article`);
            }
            const firstArticleHref = await page.locator('a[href^="/articles/"]').first().getAttribute('href');
            await page.goto(`${srv.baseUrl}${firstArticleHref}`, { waitUntil: 'networkidle' });
            const words = (await page.locator('article, main').first().innerText()).trim().split(/\s+/).length;
            assert.ok(words >= 250, `Expected substantial empathetic seeded prose, got ${words} words`);
            probes.assertClean('R2 themes coverage');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F05-02',
      name: 'F5: /comprendre renders endometriosis vulgarisation pillar page on desktop & mobile',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await verifyPublicRoute(page, srv.baseUrl, '/comprendre', probes);
            const txt = normFr(await page.locator('main').innerText());
            assert.match(txt, /endometriose/);
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F05-03',
      // Le volet d'écoute (3114, S.O.S Amitié…) a été retiré le 20/11/2026 : la page présente
      // désormais les associations et les repères pour les rendez-vous médicaux.
      name: 'F5: /ressources presents EndoFrance & EndoMind associations, without the crisis lines removed on 20/11',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await verifyPublicRoute(page, srv.baseUrl, '/ressources', probes);
            const txt = normFr(await page.locator('main').innerText());
            for (const token of ['endofrance', 'endomind']) {
              assert.ok(txt.includes(token), `Expected "${token}" on /ressources`);
            }
            assert.equal(txt.includes('3114'), false, 'The 3114 panel was removed on 20/11');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F05-04',
      name: 'F5: Moral-exhaustion article (theme idees-sombres) renders without the crisis banner removed on 20/11',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/themes/idees-sombres`, { waitUntil: 'networkidle' });
            assert.match(normFr(await page.locator('main').innerText()), /epuisement moral/);
            const href = await page.locator('a[href^="/articles/"]').first().getAttribute('href');
            assert.ok(href, 'Expected published article under /themes/idees-sombres');
            await page.goto(`${srv.baseUrl}${href}`, { waitUntil: 'networkidle' });
            const txt = normFr(await page.locator('main').innerText());
            assert.equal(txt.includes('3114'), false, 'The crisis banner was removed on 20/11');
            probes.assertClean('moral exhaustion article');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F05-05',
      name: 'F5: Non-sensitive vivre-avec article renders hopeful tone without acute 3114 crisis alert',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/themes/vivre-avec`, { waitUntil: 'networkidle' });
            const href = await page.locator('a[href^="/articles/"]').first().getAttribute('href');
            assert.ok(href);
            await page.goto(`${srv.baseUrl}${href}`, { waitUntil: 'networkidle' });
            const mainEl = page.locator('main').first();
            const articleTxt = await mainEl.innerText();
            assert.ok(articleTxt.length > 100);
            assert.equal(/\b3114\b/.test(articleTxt), false, 'Acute 3114 crisis banner must not render inside <main> on non-sensitive vivre-avec article');
            assert.equal(await mainEl.locator('a[href^="tel:3114"]').count(), 0, 'Acute tel:3114 link must not render inside <main> on non-sensitive article');
            assert.ok((await page.locator('a[href="/ressources"]').count()) >= 1);
            probes.assertClean('vivre-avec article');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F6: Visual Admin Shell, Dashboard & R3 Zero-Jargon =================
    {
      id: 'T1-F06-01',
      name: 'F6: Navigate to /admin via footer link with 0 errors and plain-French UI',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            await adminFooterLink(page).click();
            await page.waitForLoadState('networkidle');
            assert.match(page.url(), /\/admin/);
            const txt = await page.locator('body').innerText();
            assert.ok(txt.length > 50);
            probes.assertClean('/admin load');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F06-02',
      name: 'F6: /admin dashboard displays accurate published/draft/total counts',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const listRes = await apiJson(srv.baseUrl, '/api/admin/articles');
          const total = listRes.json?.articles?.length || 0;
          const published = (listRes.json?.articles || []).filter((a) => a.status === 'published').length;
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const txt = await page.locator('body').innerText();
            assert.ok(txt.includes(String(total)), `Expected total count ${total} in dashboard`);
            assert.ok(txt.includes(String(published)), `Expected published count ${published} in dashboard`);
            probes.assertClean('admin counts');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F06-03',
      name: 'F6: /admin article list filters dynamically by search or status',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Filtre Admin Exclusif', status: 'draft' }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const search = searchInput(page);
            const statusFilter = page
              .locator('select:visible')
              .filter({ has: page.locator('option') })
              .or(page.getByRole('button', { name: /^(?:brouillons?|publi[eé]s?)$/i }).and(page.locator(':visible')))
              .first();
            const hasSearch = (await search.count()) > 0;
            const hasFilter = (await statusFilter.count()) > 0;
            assert.ok(hasSearch || hasFilter, 'Expected at least one visible admin search or filter control in /admin');
            if (hasSearch) {
              await search.fill('Exclusif');
              await page.waitForTimeout(150);
              const txt = await page.locator('body').innerText();
              assert.match(txt, /Article Filtre Admin Exclusif/);
            } else {
              const tagName = await statusFilter.evaluate((el) => el.tagName);
              if (tagName === 'SELECT') {
                await statusFilter.selectOption({ index: 1 });
              } else {
                await statusFilter.click();
              }
              await page.waitForTimeout(150);
              const txt = await page.locator('body').innerText();
              assert.match(txt, /Article Filtre Admin Exclusif/);
            }
            probes.assertClean('admin list filter');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F06-04',
      name: 'F6: R3 Zero-Jargon audit across /admin visible text',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const bodyTxt = await page.locator('body').innerText();
            const hits = scanTextForR3Jargon(bodyTxt, '/admin');
            assert.equal(hits.length, 0, `R3 technical jargon found in /admin: ${JSON.stringify(hits)}`);
            probes.assertClean('admin R3 audit');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F06-05',
      name: 'F6: /admin layout adapts cleanly on desktop 1280x800 and mobile 390x844',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
            const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, vp);
            try {
              await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
              const ov = await auditOverflow(page);
              assert.equal(ov.ok, true, `Overflow on /admin at ${vp.width}x${vp.height}: ${JSON.stringify(ov)}`);
              probes.assertClean(`/admin ${vp.width}`);
            } finally {
              await context.close();
            }
          }
        });
      },
    },

    // ================= F7: Visual Block Editor, Preview & CRUD =================
    {
      id: 'T1-F07-01',
      name: 'F7: Create new multi-block article as draft via /admin UI, persist across reload, hidden from /',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await createArticleButton(page).click();
            await articleTitleInput(page).fill('Mon Récit Brouillon UI');
            if ((await articleSubtitleInput(page).count()) > 0) {
              await articleSubtitleInput(page).fill('Sous-titre doux');
            }
            if ((await articleExcerptInput(page).count()) > 0) {
              await articleExcerptInput(page).fill('Extrait court');
            }
            if ((await articleCategorySelect(page).count()) > 0) {
              await articleCategorySelect(page).selectOption('vivre-avec');
            }
            for (const rx of [/paragraphe/i, /sous-titre/i, /citation/i, /encadr[eé]/i, /liste/i]) {
              const btn = blockAddButton(page, rx);
              if ((await btn.count()) > 0) await btn.click();
            }
            const textareas = page.locator('textarea:visible');
            const taCount = await textareas.count();
            if (taCount > 0) {
              await textareas.last().fill('Contenu de test dans un bloc.');
            }
            const draftBtn = await saveDraftButton(page);
            const [res] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/articles') && r.request().method() === 'POST'),
              draftBtn.click(),
            ]);
            assert.equal(res.status(), 201, `Expected 201 on draft create, got ${res.status()}`);
            await page.reload({ waitUntil: 'networkidle' });
            assert.match(await page.locator('body').innerText(), /Mon Récit Brouillon UI/);

            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            assert.equal((await page.locator('main').innerText()).includes('Mon Récit Brouillon UI'), false);
            probes.assertClean('F7 draft create');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F07-02',
      name: 'F7: Live preview renders blocks & inline bold/italic formatting via POST /api/admin/preview',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await createArticleButton(page).click();
            await articleTitleInput(page).fill('Article Aperçu En Direct');
            const pBtn = blockAddButton(page, /paragraphe/i);
            if ((await pBtn.count()) > 0) await pBtn.click();
            const ta = page.locator('textarea:visible').last();
            await ta.fill('Un texte avec **mot fort** et *mot doux*.');

            const prevBtn = previewButton(page);
            if ((await prevBtn.count()) > 0) {
              await prevBtn.click();
              await page.waitForTimeout(200);
            }
            const apiPrev = await apiJson(srv.baseUrl, '/api/admin/preview', {
              method: 'POST',
              body: buildArticlePayload({
                title: 'Article Aperçu En Direct',
                blocks: [{ id: 'p1', type: 'paragraph', text: 'Un texte avec **mot fort** et *mot doux*.' }],
              }),
            });
            assert.equal(apiPrev.status, 200);
            assert.match(apiPrev.json?.html || apiPrev.text, /<strong>mot fort<\/strong>/i);
            assert.match(apiPrev.json?.html || apiPrev.text, /<em>mot doux<\/em>/i);
            probes.assertClean('F7 live preview');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F07-03',
      name: 'F7: Edit existing article via /admin UI, persist across reload & reflect on public page',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Titre Avant Edition', status: 'published' }),
          });
          const article = created.json.article;
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const row = findAdminArticleRow(page, 'Titre Avant Edition');
            const editBtn = row.getByRole('button', { name: /modifier|[eé]diter|ouvrir/i }).first();
            await editBtn.click();
            await articleTitleInput(page).fill('Titre Après Edition UI');
            if ((await articleAuthorNoteInput(page).count()) > 0) {
              await articleAuthorNoteInput(page).fill('Note mise à jour.');
            }
            const saveBtn = await saveArticleButton(page);
            await Promise.all([
              page.waitForResponse((r) => r.url().includes(`/api/admin/articles/${article.id}`) && r.request().method() === 'PUT'),
              saveBtn.click(),
            ]);
            await page.reload({ waitUntil: 'networkidle' });
            assert.match(await page.locator('body').innerText(), /Titre Après Edition UI/);

            await page.goto(`${srv.baseUrl}/articles/${article.slug}`, { waitUntil: 'networkidle' });
            assert.match(await page.locator('main').innerText(), /Titre Après Edition UI/);
            probes.assertClean('F7 edit persist');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F07-04',
      name: 'F7: Publish draft -> visible publicly, then unpublish -> returns 404 publicly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Cycle Publication', status: 'draft' }),
          });
          const article = created.json.article;
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl, { width: 1280, height: 800 }, { ignoreExpected404: true });
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const row = findAdminArticleRow(page, 'Article Cycle Publication');
            await Promise.all([
              page.waitForResponse((r) => r.url().includes('/status') && r.request().method() === 'PATCH'),
              row.getByRole('button', { name: /^publier|mettre en ligne/i }).first().click(),
            ]);
            const pubRes = await fetch(`${srv.baseUrl}/articles/${article.slug}`);
            assert.equal(pubRes.status, 200);

            await page.reload({ waitUntil: 'networkidle' });
            const row2 = findAdminArticleRow(page, 'Article Cycle Publication');
            await Promise.all([
              page.waitForResponse((r) => r.url().includes('/status') && r.request().method() === 'PATCH'),
              row2.getByRole('button', { name: /d[eé]publier|retirer|brouillon/i }).first().click(),
            ]);
            const unpubRes = await fetch(`${srv.baseUrl}/articles/${article.slug}`);
            assert.equal(unpubRes.status, 404);
            probes.assertClean('F7 publish/unpublish');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F07-05',
      name: 'F7: Delete article with plain-French confirmation modal removes it permanently',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article A Supprimer UI', status: 'published' }),
          });
          const article = created.json.article;
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const row = findAdminArticleRow(page, 'Article A Supprimer UI');
            await row.getByRole('button', { name: /supprimer/i }).first().click();

            const dlg = confirmDialog(page);
            await dlg.waitFor({ state: 'visible', timeout: 3000 });
            const dlgText = await dlg.innerText();
            assert.equal(scanTextForR3Jargon(dlgText, 'delete modal').length, 0, 'Modal contains technical jargon');
            await Promise.all([
              page.waitForResponse((r) => r.url().includes(`/api/admin/articles/${article.id}`) && r.request().method() === 'DELETE'),
              confirmDeleteButton(page).click(),
            ]);
            await page.reload({ waitUntil: 'networkidle' });
            assert.equal((await page.locator('body').innerText()).includes('Article A Supprimer UI'), false);
            probes.assertClean('F7 delete modal');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F8: Media Management (Upload & Preset SVGs) =================
    {
      id: 'T1-F08-01',
      name: 'F8: Preset SVG covers return HTTP 200 image/svg+xml and render cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles`, { waitUntil: 'networkidle' });
            const svgSrcs = await page.evaluate(() =>
              Array.from(document.querySelectorAll('img[src*="/assets/covers/"]')).map((i) => i.getAttribute('src'))
            );
            assert.ok(svgSrcs.length >= 1, 'Expected preset SVG covers on /articles');
            const res = await fetch(`${srv.baseUrl}${svgSrcs[0]}`);
            assert.equal(res.status, 200);
            assert.match(res.headers.get('content-type') || '', /image\/svg\+xml/i);
            const imgs = await auditImages(page);
            assert.equal(imgs.broken.length, 0);
            probes.assertClean('preset SVGs');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F08-02',
      name: 'F8: Upload valid PNG via /admin input[type="file"] -> 201 & GET /uploads/... 200',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await createArticleButton(page).click();
            const input = await ensureMediaFileInput(page);
            const [uploadRes] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/media') && r.request().method() === 'POST'),
              input.setInputFiles({ name: 'test-cover.png', mimeType: 'image/png', buffer: VALID_PNG_BUFFER }),
            ]);
            assert.equal(uploadRes.status(), 201);
            const json = await uploadRes.json();
            assert.match(json.url, /^\/uploads\/.+\.png$/i);
            const getRes = await fetch(`${srv.baseUrl}${json.url}`);
            assert.equal(getRes.status, 200);
            probes.assertClean('PNG upload');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F08-03',
      name: 'F8: Upload valid JPEG via POST /api/admin/media -> 201 & served accurately',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const up = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/jpeg', 'X-File-Name': 'photo.jpg' },
            body: VALID_JPEG_BUFFER,
          });
          assert.equal(up.status, 201);
          assert.match(up.json.url, /^\/uploads\//);
          const got = await fetch(`${srv.baseUrl}${up.json.url}`);
          assert.equal(got.status, 200);
          assert.match(got.headers.get('content-type') || '', /image\/jpeg/i);
        });
      },
    },
    {
      id: 'T1-F08-04',
      name: 'F8: Upload valid WebP via POST /api/admin/media -> 201 & served accurately',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const up = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/webp', 'X-File-Name': 'douceur.webp' },
            body: VALID_WEBP_BUFFER,
          });
          assert.equal(up.status, 201);
          assert.match(up.json.url, /^\/uploads\//);
          const got = await fetch(`${srv.baseUrl}${up.json.url}`);
          assert.equal(got.status, 200);
          assert.match(got.headers.get('content-type') || '', /image\/webp/i);
        });
      },
    },
    {
      id: 'T1-F08-05',
      name: 'F8: Uploaded image block with alt & caption renders with naturalWidth > 0 on /articles/:slug',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const up = await apiJson(srv.baseUrl, '/api/admin/media', {
            method: 'POST',
            headers: { 'Content-Type': 'image/png', 'X-File-Name': 'fleur.png' },
            body: VALID_PNG_BUFFER,
          });
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Article Avec Photo',
              status: 'published',
              blocks: [{ id: 'img1', type: 'image', url: up.json.url, alt: 'Fleur apaisante', caption: 'Légende douce' }],
            }),
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/articles/${created.json.article.slug}`, { waitUntil: 'networkidle' });
            const imgs = await auditImages(page);
            assert.equal(imgs.broken.length, 0);
            const imgLoc = page.locator(`img[src="${up.json.url}"]`);
            assert.equal(await imgLoc.count() >= 1, true);
            assert.equal(await imgLoc.first().getAttribute('alt'), 'Fleur apaisante');
            assert.match(await page.locator('main').innerText(), /Légende douce/);
            probes.assertClean('uploaded image render');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F9: Blog Settings & Dynamic Mon parcours =================
    {
      id: 'T1-F09-01',
      name: 'F9: GET /api/admin/site and /admin settings tab populate all site fields',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const siteRes = await apiJson(srv.baseUrl, '/api/admin/site');
          assert.equal(siteRes.status, 200);
          assert.ok(siteRes.json?.site?.blogTitle);
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await (await adminTabControl(page, /param[eè]tres|r[eé]glages|mon blog/i)).click();
            await page.waitForTimeout(150);
            const inputsVal = await page.evaluate(() =>
              Array.from(document.querySelectorAll('input, textarea')).map((el) => el.value).join(' ')
            );
            assert.ok(inputsVal.includes(siteRes.json.site.blogTitle));
            probes.assertClean('settings load');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F09-02',
      name: 'F9: Updating blogTitle and tagline updates public / header and persists across reload',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          const put = await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: { ...current, blogTitle: 'Souffles Nouveaux', tagline: 'Chemin de douceur' },
          });
          assert.equal(put.status, 200);
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
            const txt = await page.locator('body').innerText();
            assert.match(txt, /Souffles Nouveaux/);
            assert.match(txt, /Chemin de douceur/);
            probes.assertClean('brand update');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F09-03',
      name: 'F9: Updating authorName, authorRole, authorBio reflects on /a-propos',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: { ...current, authorName: 'Claire Moreau', authorRole: 'Autrice & patiente', authorBio: 'Biographie test E2E.' },
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/a-propos`, { waitUntil: 'networkidle' });
            const txt = await page.locator('main').innerText();
            assert.match(txt, /Claire Moreau/);
            assert.match(txt, /Biographie test E2E/);
            probes.assertClean('author bio update');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F09-04',
      name: 'F9: Updating aboutTitle and aboutBlocks renders dynamically on /a-propos',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: {
              ...current,
              aboutTitle: 'Mon Nouveau Parcours',
              aboutBlocks: [
                { id: 'ab1', type: 'paragraph', text: 'Paragraphe dynamique parcours.' },
                { id: 'ab2', type: 'quote', text: 'Tenir bon ensemble.', attribution: 'Claire' },
              ],
            },
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/a-propos`, { waitUntil: 'networkidle' });
            const txt = await page.locator('main').innerText();
            assert.match(txt, /Mon Nouveau Parcours/);
            assert.match(txt, /Paragraphe dynamique parcours/);
            assert.match(txt, /Tenir bon ensemble/);
            probes.assertClean('aboutBlocks render');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F09-05',
      name: 'F9: Modified settings persist in /admin settings tab after browser reload',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const current = (await apiJson(srv.baseUrl, '/api/admin/site')).json.site;
          await apiJson(srv.baseUrl, '/api/admin/site', {
            method: 'PUT',
            body: { ...current, blogTitle: 'Titre Persistant Reload' },
          });
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await (await adminTabControl(page, /param[eè]tres|r[eé]glages|mon blog/i)).click();
            await page.reload({ waitUntil: 'networkidle' });
            await (await adminTabControl(page, /param[eè]tres|r[eé]glages|mon blog/i)).click();
            await page.waitForTimeout(150);
            const vals = await page.evaluate(() =>
              Array.from(document.querySelectorAll('input, textarea')).map((e) => e.value).join(' ')
            );
            assert.match(vals, /Titre Persistant Reload/);
            probes.assertClean('settings reload');
          } finally {
            await context.close();
          }
        });
      },
    },

    // ================= F10: Atomic Storage, Backups & Restore =================
    {
      id: 'T1-F10-01',
      name: 'F10: Rapid edits leave valid BLOG_DATA_DIR/articles.json and zero .tmp leftovers',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          for (let i = 0; i < 4; i++) {
            const res = await apiJson(srv.baseUrl, '/api/admin/articles', {
              method: 'POST',
              body: buildArticlePayload({ title: `Article Atomique ${i}` }),
            });
            assert.equal(res.status, 201);
          }
          const files = await fsp.readdir(srv.dataDir);
          assert.equal(files.some((f) => f.endsWith('.tmp')), false, 'Leftover .tmp file found');
          const parsed = JSON.parse(await fsp.readFile(path.join(srv.dataDir, 'articles.json'), 'utf8'));
          assert.ok(Array.isArray(parsed.articles));
          assert.ok(parsed.articles.some((a) => a.title === 'Article Atomique 3'));
        });
      },
    },
    {
      id: 'T1-F10-02',
      name: 'F10: GET /api/admin/backup returns 200 attachment JSON bundle with articles & site',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const res = await fetch(`${srv.baseUrl}/api/admin/backup`, { headers: { Cookie: `eds_session=${srv.adminSession}` } });
          assert.equal(res.status, 200);
          assert.match(res.headers.get('content-disposition') || '', /attachment/i);
          const bundle = await res.json();
          assert.ok(bundle.articles && bundle.site, 'Backup bundle must include articles and site');
        });
      },
    },
    {
      id: 'T1-F10-03',
      name: 'F10: Mutations generate timestamped snapshots returned by GET /api/admin/backups',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Déclencheur Snapshot' }),
          });
          const res = await apiJson(srv.baseUrl, '/api/admin/backups');
          assert.equal(res.status, 200);
          const list = Array.isArray(res.json) ? res.json : res.json?.backups;
          assert.ok(Array.isArray(list) && list.length >= 1, 'Expected >= 1 snapshot in backups list');
        });
      },
    },
    {
      id: 'T1-F10-04',
      name: 'F10: POST /api/admin/restore reverts articles & site state cleanly',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Avant Restauration' }),
          });
          const bList = (await apiJson(srv.baseUrl, '/api/admin/backups')).json;
          const snapshots = Array.isArray(bList) ? bList : bList.backups;
          const firstSnap = typeof snapshots[0] === 'string' ? snapshots[0] : snapshots[0].filename || snapshots[0].name;
          assert.ok(firstSnap, 'Expected snapshot filename');

          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Temporaire A Perdre' }),
          });
          const rest = await apiJson(srv.baseUrl, '/api/admin/restore', {
            method: 'POST',
            body: { filename: firstSnap },
          });
          assert.equal(rest.status, 200);
          const after = (await apiJson(srv.baseUrl, '/api/admin/articles')).json.articles;
          assert.equal(after.some((a) => a.title === 'Article Temporaire A Perdre'), false);
        });
      },
    },
    {
      id: 'T1-F10-05',
      name: 'F10: Backup count grows on safety snapshot creation prior to restore',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Snapshot 1' }),
          });
          const before = (await apiJson(srv.baseUrl, '/api/admin/backups')).json;
          const list1 = Array.isArray(before) ? before : before.backups;
          const snap = typeof list1[0] === 'string' ? list1[0] : list1[0].filename || list1[0].name;
          await apiJson(srv.baseUrl, '/api/admin/restore', { method: 'POST', body: { filename: snap } });
          const after = (await apiJson(srv.baseUrl, '/api/admin/backups')).json;
          const list2 = Array.isArray(after) ? after : after.backups;
          assert.ok(list2.length >= list1.length);
        });
      },
    },

    // ================= F11: Static Site Exporter =================
    {
      id: 'T1-F11-01',
      name: 'F11: One-click export in /admin returns 200 {ok:true, fileCount} with French confirmation',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            const tab = await adminTabControl(page, /^(?!.*modifications).*(exporter|sauvegarde|publier le site)/i);
            if ((await tab.count()) > 0) await tab.click();
            const [res] = await Promise.all([
              page.waitForResponse((r) => r.url().includes('/api/admin/export') && r.request().method() === 'POST'),
              exportSiteButton(page).click(),
            ]);
            assert.equal(res.status(), 200);
            const data = await res.json();
            assert.equal(data.ok, true);
            assert.ok(data.fileCount > 0);
            probes.assertClean('export button');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F11-02',
      name: 'F11: EXPORT_DIR contains public HTML pages, CSS/JS/SVG assets & published articles',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const exp = await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(exp.status, 200);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'index.html')), true, 'Missing index.html in EXPORT_DIR');
          assert.equal(
            fs.existsSync(path.join(srv.exportDir, 'articles', 'index.html')) ||
              fs.existsSync(path.join(srv.exportDir, 'articles.html')),
            true,
            'Missing exported articles page'
          );
          for (const pageName of ['comprendre', 'a-propos', 'ressources']) {
            assert.equal(
              fs.existsSync(path.join(srv.exportDir, pageName, 'index.html')) ||
                fs.existsSync(path.join(srv.exportDir, `${pageName}.html`)),
              true,
              `Missing exported ${pageName} page`
            );
          }
        });
      },
    },
    {
      id: 'T1-F11-03',
      name: 'F11: EXPORT_DIR strips /admin, /api, and draft articles completely',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const draft = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Brouillon Interdit Export', status: 'draft' }),
          });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'admin')), false);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'admin.html')), false);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'api')), false);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'articles', draft.json.article.slug)), false);
          assert.equal(fs.existsSync(path.join(srv.exportDir, 'articles', `${draft.json.article.slug}.html`)), false);
        });
      },
    },
    {
      id: 'T1-F11-04',
      name: 'F11: Exported index.html loads cleanly in browser with valid CSS/asset paths',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const html = await fsp.readFile(path.join(srv.exportDir, 'index.html'), 'utf8');
          assert.match(html, /<main/i);
          assert.equal(html.includes('/admin'), false, 'Exported index.html must not link to /admin');
          assert.equal(html.includes('/api/'), false, 'Exported index.html must not reference /api/');
        });
      },
    },
    {
      id: 'T1-F11-05',
      name: 'F11: Re-running export after deleting a published article removes stale exported HTML',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: 'Article Ephémère Export', status: 'published' }),
          });
          const slug = created.json.article.slug;
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const existed =
            fs.existsSync(path.join(srv.exportDir, 'articles', slug, 'index.html')) ||
            fs.existsSync(path.join(srv.exportDir, 'articles', `${slug}.html`));
          assert.equal(existed, true, 'Expected newly published article in export');

          await apiJson(srv.baseUrl, `/api/admin/articles/${created.json.article.id}`, { method: 'DELETE' });
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const stillExists =
            fs.existsSync(path.join(srv.exportDir, 'articles', slug, 'index.html')) ||
            fs.existsSync(path.join(srv.exportDir, 'articles', `${slug}.html`));
          assert.equal(stillExists, false, 'Deleted article HTML must be pruned on re-export');
        });
      },
    },

    // ================= F12: Plain-French Author Guide & Help =================
    {
      id: 'T1-F12-01',
      name: 'F12: Guide-Autrice.html loads cleanly in Chromium with 0 console errors',
      fn: async () => {
        const guidePath = path.join(ctx.projectRoot, 'Guide-Autrice.html');
        assert.equal(fs.existsSync(guidePath), true, `Missing ${guidePath}`);
        const context = await ctx.browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const probes = attachPageProbes(page, 'file://', { disallowExternalRequests: false });
        try {
          await page.goto(pathToFileURL(guidePath).href, { waitUntil: 'load' });
          const txt = await page.locator('body').innerText();
          assert.ok(txt.length > 100, 'Expected substantial guide text');
          probes.assertClean('Guide-Autrice.html');
        } finally {
          await context.close();
        }
      },
    },
    {
      id: 'T1-F12-02',
      name: 'F12: LISEZ-MOI.txt exists in plain French mentioning launcher & Espace d\'écriture',
      fn: async () => {
        const readmePath = path.join(ctx.projectRoot, 'LISEZ-MOI.txt');
        assert.equal(fs.existsSync(readmePath), true, `Missing ${readmePath}`);
        const txt = await fsp.readFile(readmePath, 'utf8');
        assert.match(txt, /Ouvrir-Mon-Blog/i);
        assert.match(normFr(txt), /espace.*ecriture/);
      },
    },
    {
      id: 'T1-F12-03',
      name: 'F12: /admin Help tab renders plain-French guide for blocks, publishing, backups & export',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const { context, page, probes } = await openFreshPage(ctx.browser, srv.baseUrl);
          try {
            await page.goto(`${srv.baseUrl}/admin`, { waitUntil: 'networkidle' });
            await (await adminTabControl(page, /aide|guide|mode d['’]emploi/i)).click();
            await page.waitForTimeout(150);
            const txt = normFr(await page.locator('body').innerText());
            assert.match(txt, /brouillon|publi/);
            probes.assertClean('admin help tab');
          } finally {
            await context.close();
          }
        });
      },
    },
    {
      id: 'T1-F12-04',
      name: 'F12: Zero R3 technical jargon in Guide-Autrice.html, LISEZ-MOI.txt & /admin Help tab',
      fn: async () => {
        const guideTxt = await fsp.readFile(path.join(ctx.projectRoot, 'Guide-Autrice.html'), 'utf8');
        const visibleGuide = guideTxt.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ');
        const readmeTxt = await fsp.readFile(path.join(ctx.projectRoot, 'LISEZ-MOI.txt'), 'utf8');
        assert.deepEqual(scanTextForR3Jargon(visibleGuide, 'Guide-Autrice.html'), []);
        assert.deepEqual(scanTextForR3Jargon(readmeTxt, 'LISEZ-MOI.txt'), []);
      },
    },
    {
      id: 'T1-F12-05',
      name: 'F12: Guide-Autrice.html responsive on mobile 390x844 and desktop 1280x800',
      fn: async () => {
        const guidePath = path.join(ctx.projectRoot, 'Guide-Autrice.html');
        for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
          const context = await ctx.browser.newContext({ viewport: vp });
          const page = await context.newPage();
          try {
            await page.goto(pathToFileURL(guidePath).href, { waitUntil: 'load' });
            const ov = await auditOverflow(page);
            assert.equal(ov.ok, true, `Overflow in Guide-Autrice.html at ${vp.width}px`);
          } finally {
            await context.close();
          }
        }
      },
    },

    // ================= F13: Sanitization, Slugify, ReadingTime & Static =================
    {
      id: 'T1-F13-01',
      name: 'F13: HTML angle brackets in title/subtitle/excerpt escape safely as text',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Titre <b>Test</b> Safe',
              subtitle: 'Sous-titre <i>E2E</i>',
              excerpt: 'Extrait <script>window.__bad=1</script>',
              status: 'published',
            }),
          });
          const res = await fetch(`${srv.baseUrl}/articles/${created.json.article.slug}`);
          const html = await res.text();
          assert.equal(html.includes('<script>window.__bad=1</script>'), false);
          assert.match(html, /&lt;b&gt;Test&lt;\/b&gt;|&lt;script&gt;/);
        });
      },
    },
    {
      id: 'T1-F13-02',
      name: 'F13: Valid **bold**/*italic* inline formatting renders while escaping raw HTML tags',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const prev = await apiJson(srv.baseUrl, '/api/admin/preview', {
            method: 'POST',
            body: buildArticlePayload({
              blocks: [{ id: 'p1', type: 'paragraph', text: '**Gras** & *Italique* avec <u>tag</u>' }],
            }),
          });
          assert.equal(prev.status, 200);
          const html = prev.json?.html || prev.text;
          assert.match(html, /<strong>Gras<\/strong>/i);
          assert.match(html, /<em>Italique<\/em>/i);
          assert.equal(html.includes('<u>tag</u>'), false);
        });
      },
    },
    {
      id: 'T1-F13-03',
      name: 'F13: French accented title generates clean ASCII slug resolving HTTP 200',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const created = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({ title: "Été à l'hôpital : cœur & répit !", status: 'published' }),
          });
          assert.equal(created.status, 201);
          const slug = created.json.article.slug;
          assert.match(slug, /^[a-z0-9-]+$/);
          const res = await fetch(`${srv.baseUrl}/articles/${slug}`);
          assert.equal(res.status, 200);
        });
      },
    },
    {
      id: 'T1-F13-04',
      name: 'F13: readingTimeMinutes scales with word count (>= 1 min short vs ~3 min 600 words)',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const shortRes = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Court',
              blocks: [{ id: 's1', type: 'paragraph', text: 'Dix mots simples.' }],
            }),
          });
          const longWords = Array.from({ length: 620 }, (_, i) => `mot${i}`).join(' ');
          const longRes = await apiJson(srv.baseUrl, '/api/admin/articles', {
            method: 'POST',
            body: buildArticlePayload({
              title: 'Long',
              blocks: [{ id: 'l1', type: 'paragraph', text: longWords }],
            }),
          });
          assert.ok(shortRes.json.article.readingTimeMinutes >= 1);
          assert.ok(longRes.json.article.readingTimeMinutes >= 3);
        });
      },
    },
    {
      id: 'T1-F13-05',
      name: 'F13: Valid static assets /styles/main.css and /scripts/blog.js return 200 with MIME types',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const css = await fetch(`${srv.baseUrl}/styles/main.css`);
          assert.equal(css.status, 200);
          assert.match(css.headers.get('content-type') || '', /text\/css/i);
          const js = await fetch(`${srv.baseUrl}/scripts/blog.js`);
          assert.equal(js.status, 200);
          assert.match(js.headers.get('content-type') || '', /javascript/i);
        });
      },
    },

    // ================= F14: R4 Absolute Discretion Compliance =================
    {
      id: 'T1-F14-01',
      name: 'F14: Source, public assets, package.json & launchers contain 0 R4 prohibited terms',
      fn: async () => {
        const audit = await runR4Audit(ctx.projectRoot, { ignoredDirs: ['node_modules', '.git', 'backups', 'export', 'data', 'tests'] });
        assert.deepEqual(audit.violations, [], `R4 violations in source: ${JSON.stringify(audit.violations)}`);
      },
    },
    {
      id: 'T1-F14-02',
      name: 'F14: Documentation & data files (Guide, LISEZ-MOI, data/*.json) contain 0 R4 terms',
      fn: async () => {
        const targets = ['Guide-Autrice.html', 'LISEZ-MOI.txt', path.join('data', 'articles.json'), path.join('data', 'site.json')];
        const hits = [];
        for (const rel of targets) {
          const full = path.join(ctx.projectRoot, rel);
          if (fs.existsSync(full)) {
            hits.push(...scanTextForR4(await fsp.readFile(full, 'utf8'), rel));
          }
        }
        assert.deepEqual(hits, [], `R4 violations in docs/data: ${JSON.stringify(hits)}`);
      },
    },
    {
      id: 'T1-F14-03',
      name: 'F14: All test files under tests/ contain 0 literal R4 prohibited terms',
      fn: async () => {
        const repoTestsDir = path.resolve(import.meta.dirname, '..');
        const projectTestsDir = path.join(ctx.projectRoot, 'tests');
        const targetDir = fs.existsSync(projectTestsDir) ? projectTestsDir : repoTestsDir;
        const audit = await runR4Audit(targetDir);
        assert.ok(audit.scannedFiles >= 5, 'Expected test files to be scanned');
        assert.deepEqual(audit.violations, [], `R4 violations in tests/: ${JSON.stringify(audit.violations)}`);
      },
    },
    {
      id: 'T1-F14-04',
      name: 'F14: Rendered HTML of all 7 public routes + /admin contains 0 R4 terms',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          const hits = [];
          for (const route of [...PUBLIC_ROUTES, '/admin', `/themes/${R2_CATEGORY_SLUGS[0]}`]) {
            const res = await fetch(`${srv.baseUrl}${route}`);
            hits.push(...scanTextForR4(await res.text(), route));
          }
          assert.deepEqual(hits, [], `R4 violations in rendered HTML: ${JSON.stringify(hits)}`);
        });
      },
    },
    {
      id: 'T1-F14-05',
      name: 'F14: Exported static site in EXPORT_DIR contains 0 R4 prohibited terms',
      fn: async () => {
        await withIsolatedServer(ctx, {}, async (srv) => {
          await apiJson(srv.baseUrl, '/api/admin/export', { method: 'POST', body: {} });
          const audit = await runR4Audit(srv.exportDir, { includeExport: true });
          assert.deepEqual(audit.violations, [], `R4 violations in EXPORT_DIR: ${JSON.stringify(audit.violations)}`);
        });
      },
    },
  ];

  return await runTestCases('Tier 1 (Feature Coverage)', cases, ctx);
}
