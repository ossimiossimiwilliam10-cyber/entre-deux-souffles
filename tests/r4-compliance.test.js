import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderAdminPage } from '../src/templates.js';
import { runR4Audit, scanTextForR3Jargon } from './e2e/helpers/r4-checker.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

describe('R4 & R3 Full Project Compliance (M3/M4)', () => {
  it('scans all text files in the project and finds zero R4 violations', async () => {
    const result = await runR4Audit(PROJECT_ROOT);
    assert.ok(result.scannedFiles >= 20, `Expected >= 20 files scanned, got ${result.scannedFiles}`);
    assert.deepEqual(
      result.violations,
      [],
      `R4 violations found: ${JSON.stringify(result.violations, null, 2)}`
    );
  });

  it('verifies Guide-Autrice.html, LISEZ-MOI.txt, and rendered /admin contain zero R3 technical jargon', async () => {
    const guideHtml = await fs.readFile(path.join(PROJECT_ROOT, 'Guide-Autrice.html'), 'utf8');
    const visibleGuide = guideHtml
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    assert.deepEqual(scanTextForR3Jargon(visibleGuide, 'Guide-Autrice.html'), []);

    const readmeTxt = await fs.readFile(path.join(PROJECT_ROOT, 'LISEZ-MOI.txt'), 'utf8');
    assert.deepEqual(scanTextForR3Jargon(readmeTxt, 'LISEZ-MOI.txt'), []);

    const site = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'site.json'), 'utf8'));
    const articlesDoc = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'articles.json'), 'utf8'));
    const adminHtml = renderAdminPage({ site, articles: articlesDoc.articles, backups: [] });
    const visibleAdmin = adminHtml
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    assert.deepEqual(scanTextForR3Jargon(visibleAdmin, '/admin'), []);
  });
});
