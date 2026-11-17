import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * Dynamically resolves Playwright (ESM) without requiring a local node_modules install.
 * Resolution order:
 * 1. process.env.PLAYWRIGHT_MODULE_PATH
 * 2. Local package resolution (`playwright` or `<projectRoot>/node_modules/playwright/index.mjs`)
 * 3. Windows global npm path under `%APPDATA%\npm\node_modules\playwright\index.mjs`
 * 4. `execSync('npm root -g')` fallback
 */
export async function loadPlaywright(options = {}) {
  const probed = [];
  const projectRoot = options.projectRoot || process.cwd();

  const normalizePw = (mod) => {
    if (!mod) return null;
    if (mod.chromium) return mod;
    if (mod.default && mod.default.chromium) return mod.default;
    return null;
  };

  // 1. Explicit env override
  const envPath = process.env.PLAYWRIGHT_MODULE_PATH;
  if (envPath) {
    probed.push(`PLAYWRIGHT_MODULE_PATH=${envPath}`);
    if (fs.existsSync(envPath)) {
      const mod = normalizePw(await import(pathToFileURL(envPath).href));
      if (mod) return mod;
    }
  }

  // 2. Local ESM import or <projectRoot>/node_modules
  try {
    probed.push('import("playwright")');
    const mod = normalizePw(await import('playwright'));
    if (mod) return mod;
  } catch {
    // Expected when project has zero local dependencies
  }

  const localCandidate = path.join(projectRoot, 'node_modules', 'playwright', 'index.mjs');
  probed.push(localCandidate);
  if (fs.existsSync(localCandidate)) {
    const mod = normalizePw(await import(pathToFileURL(localCandidate).href));
    if (mod) return mod;
  }

  // 3. Windows APPDATA global npm folder
  if (process.env.APPDATA) {
    const appDataCandidate = path.join(
      process.env.APPDATA,
      'npm',
      'node_modules',
      'playwright',
      'index.mjs'
    );
    probed.push(appDataCandidate);
    if (fs.existsSync(appDataCandidate)) {
      const mod = normalizePw(await import(pathToFileURL(appDataCandidate).href));
      if (mod) return mod;
    }
  }

  // 4. `npm root -g` fallback (uses execSync per Windows Node v24 safety)
  try {
    const globalRoot = execSync('npm root -g', {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
    if (globalRoot) {
      const globalCandidate = path.join(globalRoot, 'playwright', 'index.mjs');
      probed.push(globalCandidate);
      if (fs.existsSync(globalCandidate)) {
        const mod = normalizePw(await import(pathToFileURL(globalCandidate).href));
        if (mod) return mod;
      }
    }
  } catch {
    probed.push('execSync("npm root -g") failed');
  }

  throw new Error(
    `Playwright module could not be resolved. Probed:\n- ${probed.join('\n- ')}\n` +
      'Install playwright globally (`npm install -g playwright`) or set PLAYWRIGHT_MODULE_PATH.'
  );
}
