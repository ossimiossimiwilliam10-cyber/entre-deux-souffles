import fs from 'node:fs';
import path from 'node:path';
import { loadPlaywright } from './helpers/playwright-loader.mjs';
import { ServerNotFoundError, latestAdminSession } from './helpers/server-harness.mjs';
import { runTier1 } from './tier1.test.mjs';
import { runTier2 } from './tier2.test.mjs';
import { runTier3 } from './tier3.test.mjs';
import { runTier4 } from './tier4.test.mjs';

function parseArgs(argv) {
  const opts = {
    tiers: [1, 2, 3, 4],
    projectRoot: path.resolve(import.meta.dirname, '..', '..'),
    baseUrl: process.env.E2E_TARGET_URL || '',
    headed: false,
    timeout: 15000,
  };

  for (const arg of argv) {
    if (arg.startsWith('--tier=')) {
      const raw = arg.slice('--tier='.length);
      const tokens = raw.split(',').map((s) => s.trim());
      if (tokens.length === 0 || tokens.some((t) => !['1', '2', '3', '4'].includes(t))) {
        throw new Error(`Invalid --tier value "${raw}". Expected 1, 2, 3, 4 or comma-separated list.`);
      }
      opts.tiers = [...new Set(tokens.map(Number))];
    } else if (arg.startsWith('--project-root=')) {
      opts.projectRoot = path.resolve(arg.slice('--project-root='.length));
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length).trim();
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg.startsWith('--timeout=')) {
      const ms = Number(arg.slice('--timeout='.length));
      if (!Number.isFinite(ms) || ms <= 0) {
        throw new Error(`Invalid --timeout value "${arg}"`);
      }
      opts.timeout = ms;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node tests/e2e/run_e2e.mjs [--tier=1|2|3|4|1,2] [--project-root=<dir>] [--base-url=<url>] [--headed] [--timeout=<ms>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const entryName = process.env.E2E_SERVER_ENTRY || 'server.js';
  const entryPath = path.resolve(opts.projectRoot, entryName);

  if (!opts.baseUrl && !fs.existsSync(entryPath)) {
    const err = new ServerNotFoundError(entryPath);
    console.error(`[ERROR] ${err.code}: ${err.message}`);
    process.exit(1);
  }

  const pw = await loadPlaywright({ projectRoot: opts.projectRoot });
  const browser = await pw.chromium.launch({ headless: !opts.headed });

  // Chaque nouveau navigateur d'essai reçoit la session du dernier serveur d'essai démarré :
  // l'Espace d'écriture s'ouvre alors comme pour l'autrice connectée.
  const openContext = browser.newContext.bind(browser);
  browser.newContext = async (contextOptions) => {
    const context = await openContext(contextOptions);
    const session = latestAdminSession();
    if (session) {
      await context.addCookies([{ name: 'eds_session', value: session.token, url: session.baseUrl }]);
    }
    return context;
  };

  const tierMap = {
    1: runTier1,
    2: runTier2,
    3: runTier3,
    4: runTier4,
  };

  let totalPassed = 0;
  let totalFailed = 0;
  let totalCount = 0;
  const startTime = Date.now();

  try {
    const ctx = {
      projectRoot: opts.projectRoot,
      targetUrl: opts.baseUrl,
      browser,
      timeout: opts.timeout,
    };

    for (const tierNum of opts.tiers) {
      const runner = tierMap[tierNum];
      const summary = await runner(ctx);
      totalPassed += summary.passed;
      totalFailed += summary.failed;
      totalCount += summary.total;
    }
  } finally {
    await browser.close();
  }

  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(`\n========================================`);
  console.log(`E2E TOTAL: ${totalPassed}/${totalCount} passed, ${totalFailed} failed (${elapsedSec}s)`);
  console.log(`========================================`);
  process.exit(totalFailed === 0 ? 0 : 1);
}

main().catch((err) => {
  if (err && err.code === 'E2E_SERVER_NOT_FOUND') {
    console.error(`[ERROR] ${err.code}: ${err.message}`);
  } else {
    console.error('[FATAL]', err?.stack || err);
  }
  process.exit(1);
});
