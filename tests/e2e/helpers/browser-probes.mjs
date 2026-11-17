import assert from 'node:assert/strict';

/**
 * Attaches console.error, pageerror, HTTP response, and external request probes to a Playwright page.
 */
export function attachPageProbes(page, baseUrl, options = {}) {
  const consoleErrors = [];
  const pageErrors = [];
  const httpErrors = [];
  const externalRequests = [];
  const allowedOrigin = baseUrl ? new URL(baseUrl).origin : null;

  const onConsole = (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (options.ignoreExpected404 && /status of 404/i.test(text)) {
        return;
      }
      consoleErrors.push(text);
    }
  };
  const onPageError = (err) => {
    pageErrors.push(err?.message || String(err));
  };
  const onResponse = (res) => {
    const status = res.status();
    const url = res.url();
    if (options.ignoreExpected404 && status === 404) {
      return;
    }
    if (status >= 400) {
      httpErrors.push({ status, url });
    }
  };
  const onRequest = (req) => {
    const url = req.url();
    if (
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('about:') ||
      url.startsWith('file:')
    ) {
      return;
    }
    if (allowedOrigin) {
      try {
        const reqOrigin = new URL(url).origin;
        if (reqOrigin !== allowedOrigin) {
          externalRequests.push(url);
        }
      } catch {
        // ignore invalid URL
      }
    }
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('response', onResponse);
  page.on('request', onRequest);

  return {
    consoleErrors,
    pageErrors,
    httpErrors,
    externalRequests,
    reset() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      httpErrors.length = 0;
      externalRequests.length = 0;
    },
    detach() {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('response', onResponse);
      page.off('request', onRequest);
    },
    assertClean(contextLabel = 'page') {
      assert.equal(
        pageErrors.length,
        0,
        `${contextLabel}: unexpected pageerror(s): ${pageErrors.join(' | ')}`
      );
      assert.equal(
        consoleErrors.length,
        0,
        `${contextLabel}: unexpected console.error(s): ${consoleErrors.join(' | ')}`
      );
      assert.equal(
        httpErrors.length,
        0,
        `${contextLabel}: unexpected HTTP >= 400 responses: ${JSON.stringify(httpErrors)}`
      );
      if (options.disallowExternalRequests !== false && allowedOrigin) {
        assert.equal(
          externalRequests.length,
          0,
          `${contextLabel}: unexpected external network dependencies: ${externalRequests.join(', ')}`
        );
      }
    },
  };
}

export async function auditImages(page) {
  return await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('img'));
    const broken = [];
    for (const img of imgs) {
      const style = window.getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (!img.complete || img.naturalWidth <= 0) {
        broken.push({
          src: img.getAttribute('src') || '',
          alt: img.getAttribute('alt') || '',
          complete: img.complete,
          naturalWidth: img.naturalWidth,
        });
      }
    }
    return { total: imgs.length, broken };
  });
}

export async function auditOverflow(page, tolerance = 2) {
  return await page.evaluate((tol) => {
    const innerWidth = window.innerWidth;
    const docScrollWidth = document.documentElement.scrollWidth;
    const bodyScrollWidth = document.body ? document.body.scrollWidth : 0;
    const scrollWidth = Math.max(docScrollWidth, bodyScrollWidth);

    const htmlOx = window.getComputedStyle(document.documentElement).overflowX;
    const bodyOx = document.body ? window.getComputedStyle(document.body).overflowX : 'visible';
    const clipsX = htmlOx === 'hidden' || htmlOx === 'clip' || bodyOx === 'hidden' || bodyOx === 'clip';

    const clippedOffenders = [];
    if (clipsX) {
      const mainEl = document.querySelector('main') || document.body;
      if (mainEl) {
        const candidates = mainEl === document.body
          ? Array.from(mainEl.querySelectorAll('*'))
          : [mainEl, ...Array.from(mainEl.querySelectorAll('*'))];
        for (const el of candidates) {
          const cs = window.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
          if (el.getAttribute('aria-hidden') === 'true') continue;
          if (el.closest('[hidden], [aria-hidden="true"], dialog:not([open])')) continue;
          if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
          let ancestor = el.parentElement;
          let insideScrollable = false;
          while (ancestor && ancestor !== mainEl) {
            const acs = window.getComputedStyle(ancestor);
            if (acs.overflowX === 'auto' || acs.overflowX === 'scroll') {
              insideScrollable = true;
              break;
            }
            ancestor = ancestor.parentElement;
          }
          if (insideScrollable) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (rect.right > innerWidth + tol) {
            clippedOffenders.push({
              tag: el.tagName.toLowerCase(),
              right: Math.round(rect.right),
              width: Math.round(rect.width),
            });
            if (clippedOffenders.length >= 5) break;
          }
        }
      }
    }

    return {
      scrollWidth,
      docScrollWidth,
      bodyScrollWidth,
      innerWidth,
      clippedOffenders,
      ok: scrollWidth <= innerWidth + tol && clippedOffenders.length === 0,
    };
  }, tolerance);
}

export function parseCssRgb(colorStr) {
  const s = String(colorStr || '').trim();
  if (!s || s === 'transparent') return null;
  const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
  if (!m) return null;
  let alpha = 1;
  if (m[4] !== undefined) {
    alpha = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  }
  if (alpha === 0) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), alpha };
}

export function relativeLuminance(rgb) {
  if (!rgb) return 0;
  return 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
}

export async function readEffectiveThemeColors(page) {
  const raw = await page.evaluate(() => {
    const isTransparent = (str) => {
      const s = String(str || '').trim();
      if (!s || s === 'transparent') return true;
      const m = s.match(/rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
      if (!m) return true;
      if (m[1] !== undefined) {
        const a = m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
        if (a === 0) return true;
      }
      return false;
    };

    const bgTargets = [document.body, document.documentElement, document.querySelector('main')];
    let bg = '';
    for (const el of bgTargets) {
      if (!el) continue;
      const c = window.getComputedStyle(el).backgroundColor;
      if (!isTransparent(c)) {
        bg = c;
        break;
      }
    }

    const fgTargets = [
      document.querySelector('article p, main p, main'),
      document.body,
      document.documentElement,
    ];
    let fg = '';
    for (const el of fgTargets) {
      if (!el) continue;
      const c = window.getComputedStyle(el).color;
      if (!isTransparent(c)) {
        fg = c;
        break;
      }
    }

    return {
      bg,
      fg,
      dataAttr: document.documentElement.getAttribute('data-comfort-theme') || document.body?.className || '',
    };
  });

  return {
    ...raw,
    bgRgb: parseCssRgb(raw.bg),
    fgRgb: parseCssRgb(raw.fg),
  };
}

export async function readProgressValue(progLocator) {
  return await progLocator.evaluate((el) => {
    if (el.hasAttribute('aria-valuenow')) {
      const v = Number(el.getAttribute('aria-valuenow'));
      if (!Number.isNaN(v)) return v;
    }
    if (el.tagName === 'PROGRESS') {
      return Number(el.value);
    }
    const dataAttr = el.getAttribute('data-reading-progress');
    if (dataAttr !== null && dataAttr !== '' && !Number.isNaN(Number(dataAttr))) {
      return Number(dataAttr);
    }

    const readCssProgress = (target) => {
      const w = target.style.width;
      if (w && w.endsWith('%')) return parseFloat(w);
      const tr = window.getComputedStyle(target).transform;
      if (tr && tr !== 'none') {
        const m = tr.match(/matrix\(([^,]+),/);
        if (m) return parseFloat(m[1]) * 100;
      }
      return null;
    };

    const fillChild = el.querySelector('[data-reading-progress], [style*="width"], [style*="transform"], div, span');
    if (fillChild) {
      const childAttr = fillChild.getAttribute('data-reading-progress');
      if (childAttr !== null && childAttr !== '' && !Number.isNaN(Number(childAttr))) {
        return Number(childAttr);
      }
      const childCss = readCssProgress(fillChild);
      if (childCss !== null) return childCss;
      const parentRect = el.getBoundingClientRect();
      const childRect = fillChild.getBoundingClientRect();
      if (parentRect.width > 0) return (childRect.width / parentRect.width) * 100;
    }

    const selfCss = readCssProgress(el);
    if (selfCss !== null) return selfCss;

    const rect = el.getBoundingClientRect();
    const parentRect = el.parentElement?.getBoundingClientRect();
    if (parentRect && parentRect.width > 0) return (rect.width / parentRect.width) * 100;
    return rect.width;
  });
}

export async function collectInternalLinks(page) {
  return await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    const links = new Set();
    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) {
        continue;
      }
      if (href.startsWith('/')) {
        links.add(href.split('#')[0]);
      }
    }
    return Array.from(links);
  });
}

export async function verifyPublicRoute(page, baseUrl, routePath, probes) {
  const res = await page.goto(`${baseUrl}${routePath}`, { waitUntil: 'load' });
  assert.ok(res, `No response for ${routePath}`);
  assert.equal(res.status(), 200, `Expected HTTP 200 for ${routePath}, got ${res.status()}`);

  const mainText = await page.locator('main').first().innerText();
  assert.ok(mainText.trim().length > 20, `Expected non-empty <main> content on ${routePath}`);

  const h1Visible = await page.locator('h1').first().isVisible();
  assert.equal(h1Visible, true, `Expected visible <h1> on ${routePath}`);

  const imgs = await auditImages(page);
  assert.equal(
    imgs.broken.length,
    0,
    `Broken images on ${routePath}: ${JSON.stringify(imgs.broken)}`
  );

  const overflow = await auditOverflow(page);
  assert.equal(
    overflow.ok,
    true,
    `Horizontal overflow on ${routePath}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}${overflow.clippedOffenders?.length ? ` clipped=${JSON.stringify(overflow.clippedOffenders)}` : ''}`
  );

  if (probes) {
    probes.assertClean(routePath);
  }
}
