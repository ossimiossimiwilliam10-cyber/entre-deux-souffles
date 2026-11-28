import assert from 'node:assert/strict';
import { adminSessionFor } from './server-harness.mjs';

// Valid 1x1 RGB PNG (CRC-verified)
export const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

// Minimal valid JPEG (SOI + APP0 JFIF + DQT + SOF0 1x1 + DHT + SOS + EOI)
export const VALID_JPEG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  0x00, 0x03, 0x02, 0x02, 0x03, 0x02, 0x02, 0x03, 0x03, 0x03, 0x03, 0x04,
  0x03, 0x03, 0x04, 0x05, 0x08, 0x05, 0x05, 0x04, 0x04, 0x05, 0x0a, 0x07,
  0x07, 0x06, 0x08, 0x0c, 0x0a, 0x0c, 0x0c, 0x0b, 0x0a, 0x0b, 0x0b, 0x0d,
  0x0e, 0x12, 0x10, 0x0d, 0x0e, 0x11, 0x0e, 0x0b, 0x0b, 0x10, 0x16, 0x10,
  0x11, 0x13, 0x14, 0x15, 0x15, 0x15, 0x0c, 0x0f, 0x17, 0x18, 0x16, 0x14,
  0x18, 0x12, 0x14, 0x15, 0x14, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
  0x09, 0x0a, 0x0b, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f,
  0x00, 0xfb, 0xd5, 0x00, 0x00, 0x00, 0x00, 0xff, 0xd9,
]);

// Minimal valid 1x1 lossless WebP (RIFF....WEBPVP8L...)
export const VALID_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  0x56, 0x50, 0x38, 0x4c, 0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
  0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00,
]);

export async function apiJson(baseUrl, routePath, options = {}) {
  const headers = { ...(options.headers || {}) };
  // L'Espace d'écriture est protégé : les essais y entrent avec la session du serveur d'essai,
  // depuis une page du blog lui-même (en-tête Origin).
  const session = options.anonymous ? '' : adminSessionFor(baseUrl);
  if (session && /^\/(api\/)?admin/.test(routePath)) {
    headers.Cookie = headers.Cookie || `eds_session=${session}`;
    headers.Origin = headers.Origin || new URL(baseUrl).origin;
  }
  let body = options.body;
  if (body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body)) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: options.method || 'GET',
    headers,
    body,
    signal: AbortSignal.timeout(options.timeoutMs || 10000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

export async function discoverSeededArticleSlugs(page, baseUrl) {
  await page.goto(`${baseUrl}/articles`, { waitUntil: 'load' });
  const hrefs = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href^="/articles/"]'));
    return Array.from(
      new Set(
        anchors
          .map((a) => a.getAttribute('href') || '')
          .filter((h) => h.startsWith('/articles/') && h.length > '/articles/'.length)
          .map((h) => h.split('?')[0].split('#')[0])
      )
    );
  });
  return hrefs;
}

export async function runTestCases(tierLabel, cases, context) {
  let passed = 0;
  let failed = 0;
  const results = [];

  console.log(`\n=== ${tierLabel} (${cases.length} tests) ===`);
  for (const tc of cases) {
    const t0 = Date.now();
    try {
      await tc.fn(context);
      const ms = Date.now() - t0;
      passed += 1;
      results.push({ id: tc.id, name: tc.name, status: 'PASS', ms });
      console.log(`[PASS] ${tc.id} — ${tc.name} (${ms}ms)`);
    } catch (err) {
      const ms = Date.now() - t0;
      failed += 1;
      const msg = err?.message || String(err);
      results.push({ id: tc.id, name: tc.name, status: 'FAIL', ms, error: msg });
      console.error(`[FAIL] ${tc.id} — ${tc.name} (${ms}ms)\n  ${msg}`);
    }
  }
  console.log(`--- ${tierLabel} Summary: ${passed}/${cases.length} passed, ${failed} failed ---`);
  return { tier: tierLabel, total: cases.length, passed, failed, results };
}

export function buildArticlePayload(overrides = {}) {
  return {
    title: 'Un matin plus doux malgré la fatigue',
    subtitle: 'Apprivoiser le rythme du corps',
    excerpt: 'Prendre le temps d’écouter les signaux de son corps sans culpabilité.',
    category: 'vivre-avec',
    tags: ['repit', 'quotidien'],
    mood: 'temoignage',
    status: 'draft',
    featured: false,
    showSupportBanner: false,
    authorNote: 'Écrit avec douceur un dimanche matin.',
    blocks: [
      { id: 'b1', type: 'heading', text: 'Accueillir le réveil' },
      { id: 'b2', type: 'paragraph', text: 'Certains matins demandent **plus de patience** que d’autres.' },
      { id: 'b3', type: 'quote', text: 'Avancer à petits pas reste avancer.', attribution: 'Camille' },
      { id: 'b4', type: 'callout', title: 'Repère doux', text: 'Une bouillotte tiède et cinq minutes de respiration.' },
      { id: 'b5', type: 'list', items: ['Respirer lentement', 'Alléger la journée'] },
    ],
    ...overrides,
  };
}

export async function waitUntil(predicate, timeoutMs = 5000, intervalMs = 100, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await predicate();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  assert.fail(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}
