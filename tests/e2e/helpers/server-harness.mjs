import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';

export class ServerNotFoundError extends Error {
  constructor(entryPath) {
    super(
      `Server entry not found at "${entryPath}". ` +
        'Ensure server.js exists in projectRoot or provide --base-url / E2E_TARGET_URL / E2E_SERVER_ENTRY.'
    );
    this.name = 'ServerNotFoundError';
    this.code = 'E2E_SERVER_NOT_FOUND';
    this.entryPath = entryPath;
  }
}

/** Mot de passe des serveurs d'essai : l'Espace d'écriture est protégé, les essais s'y connectent. */
export const E2E_ADMIN_PASSWORD = 'mot de passe des essais';

const adminSessions = new Map();
let latestSession = null;

export function adminSessionFor(baseUrl) {
  return adminSessions.get(new URL(baseUrl).origin) || '';
}

export function latestAdminSession() {
  return latestSession;
}

function readSessionCookie(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const cookie of cookies) {
    const match = /^eds_session=([^;]+)/.exec(cookie);
    if (match) {
      return match[1];
    }
  }
  return '';
}

/** Choisit le mot de passe d'un serveur neuf (ou s'y connecte s'il en a déjà un) et garde la session. */
async function openAdminSession(baseUrl) {
  const post = (route, fields) => fetch(`${baseUrl}${route}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(5000),
  });
  let token = readSessionCookie(await post('/admin/premier-acces', {
    mot_de_passe: E2E_ADMIN_PASSWORD,
    confirmation: E2E_ADMIN_PASSWORD,
  }));
  if (!token) {
    token = readSessionCookie(await post('/admin/connexion', { mot_de_passe: E2E_ADMIN_PASSWORD }));
  }
  if (!token) {
    throw new Error(`Impossible d'ouvrir l'Espace d'écriture du serveur d'essai ${baseUrl}`);
  }
  adminSessions.set(new URL(baseUrl).origin, token);
  latestSession = { baseUrl, token };
  return token;
}

export async function allocateEphemeralPort(host = '127.0.0.1') {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function pollHealth(baseUrl, timeoutMs, isChildDead) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (isChildDead) {
      const deadInfo = isChildDead();
      if (deadInfo) {
        throw new Error(
          `Server exited prematurely before becoming healthy (code=${deadInfo.code}, signal=${deadInfo.signal}).\n` +
            `STDOUT:\n${deadInfo.stdout}\nSTDERR:\n${deadInfo.stderr}`
        );
      }
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (res.status === 200) {
        const body = await res.json().catch(() => null);
        if (body && body.ok === true) {
          return;
        }
      }
      lastErr = new Error(`Unexpected /api/health status ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `Timed out waiting for ${baseUrl}/api/health after ${timeoutMs}ms. Last error: ${lastErr?.message || lastErr}`
  );
}

/**
 * Starts an isolated blog server against temporary BLOG_DATA_DIR and EXPORT_DIR,
 * or connects to an existing E2E_TARGET_URL when provided.
 */
export async function startIsolatedServer(options = {}) {
  const projectRoot = path.resolve(options.projectRoot || path.resolve(import.meta.dirname, '..', '..', '..'));
  const targetUrl = options.targetUrl || process.env.E2E_TARGET_URL || '';

  if (targetUrl) {
    const parsed = new URL(targetUrl);
    const cleanBase = parsed.origin;
    await pollHealth(cleanBase, options.timeoutMs || 10000, null);
    return {
      baseUrl: cleanBase,
      port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
      host: parsed.hostname,
      projectRoot,
      dataDir: null,
      exportDir: null,
      tempRoot: null,
      isExternal: true,
      getLogs: () => ({ stdout: '', stderr: '' }),
      stop: async () => {},
    };
  }

  const serverEntry = options.serverEntry || process.env.E2E_SERVER_ENTRY || 'server.js';
  const entryPath = path.resolve(projectRoot, serverEntry);
  if (!fs.existsSync(entryPath)) {
    throw new ServerNotFoundError(entryPath);
  }

  const host = options.host || '127.0.0.1';
  const port = options.port !== undefined ? options.port : await allocateEphemeralPort(host);
  const timeoutMs = options.timeoutMs || 12000;

  let tempRoot = null;
  let ownsTempRoot = false;
  let dataDir = options.existingDataDir || null;
  let exportDir = options.existingExportDir || null;

  if (!dataDir || !exportDir) {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'eds-e2e-'));
    ownsTempRoot = true;
    if (!dataDir) dataDir = path.join(tempRoot, 'data');
    if (!exportDir) exportDir = path.join(tempRoot, 'export');
  }

  await fsp.mkdir(dataDir, { recursive: true });
  if (options.createExportDir !== false) {
    await fsp.mkdir(exportDir, { recursive: true });
  }

  if (!options.existingDataDir && !options.emptyDataDir) {
    const sourceDataDir = path.join(projectRoot, 'data');
    if (fs.existsSync(sourceDataDir)) {
      await fsp.cp(sourceDataDir, dataDir, {
        recursive: true,
        filter: (src) => {
          if (options.skipBackups && src.includes(`${path.sep}backups`)) {
            return false;
          }
          return true;
        },
      });
    }
    if (options.removeSubdirs) {
      await fsp.rm(path.join(dataDir, 'uploads'), { recursive: true, force: true });
      await fsp.rm(path.join(dataDir, 'backups'), { recursive: true, force: true });
    }
  }

  if (options.seedArticles) {
    await fsp.writeFile(
      path.join(dataDir, 'articles.json'),
      JSON.stringify(options.seedArticles, null, 2),
      'utf8'
    );
  }
  if (options.seedSite) {
    await fsp.writeFile(
      path.join(dataDir, 'site.json'),
      JSON.stringify(options.seedSite, null, 2),
      'utf8'
    );
  }

  let stdoutBuf = '';
  let stderrBuf = '';
  const appendBuf = (prev, chunk) => {
    const next = prev + chunk.toString('utf8');
    return next.length > 8192 ? next.slice(-8192) : next;
  };

  // Le mot de passe d'essai vit à côté des données d'essai, jamais dans le dossier local du blog.
  const localDir = options.localDir || path.join(tempRoot || path.dirname(dataDir), 'local-e2e');

  let exitedInfo = null;
  const child = spawn(process.execPath, [entryPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      HOST: host,
      PORT: String(port),
      BLOG_DATA_DIR: dataDir,
      BLOG_LOCAL_DIR: localDir,
      EXPORT_DIR: exportDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout?.on('data', (chunk) => {
    stdoutBuf = appendBuf(stdoutBuf, chunk);
  });
  child.stderr?.on('data', (chunk) => {
    stderrBuf = appendBuf(stderrBuf, chunk);
  });
  child.on('exit', (code, signal) => {
    exitedInfo = { code, signal, stdout: stdoutBuf, stderr: stderrBuf };
  });
  child.on('error', (err) => {
    exitedInfo = { code: -1, signal: err.message, stdout: stdoutBuf, stderr: stderrBuf };
  });

  let stopped = false;
  const stop = async (stopOpts = {}) => {
    if (stopped) return;
    stopped = true;
    try {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        await Promise.race([
          once(child, 'exit').catch(() => {}),
          new Promise((r) => setTimeout(r, 2500)),
        ]);
        if (child.exitCode === null && child.signalCode === null) {
          if (process.platform === 'win32' && child.pid) {
            try {
              execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
              });
            } catch {
              // ignore
            }
          } else {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
          await Promise.race([
            once(child, 'exit').catch(() => {}),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        }
      }
    } finally {
      if (ownsTempRoot && tempRoot && !stopOpts.keepTemp) {
        await fsp
          .rm(tempRoot, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 120,
          })
          .catch(() => {});
      }
    }
  };

  let actualPort = port;
  const baseUrl = `http://${host}:${actualPort}`;
  try {
    if (actualPort === 0) {
      // Wait for stdout announcement if PORT=0 is tested
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (exitedInfo) {
          throw new Error(
            `Server with PORT=0 exited early: code=${exitedInfo.code}\n${exitedInfo.stderr}`
          );
        }
        const match = stdoutBuf.match(/127\.0\.0\.1:(\d+)|localhost:(\d+)|port\s+(\d+)/i);
        if (match) {
          actualPort = Number(match[1] || match[2] || match[3]);
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!actualPort) {
        throw new Error(`Could not detect bound port when started with PORT=0. STDOUT:\n${stdoutBuf}`);
      }
      await pollHealth(`http://${host}:${actualPort}`, timeoutMs, () => exitedInfo);
    } else {
      await pollHealth(baseUrl, timeoutMs, () => exitedInfo);
    }
  } catch (err) {
    await stop();
    throw err;
  }

  const finalBaseUrl = `http://${host}:${actualPort}`;
  let adminSession = '';
  if (options.openAdminSession !== false) {
    try {
      adminSession = await openAdminSession(finalBaseUrl);
    } catch (err) {
      await stop();
      throw err;
    }
  }
  return {
    baseUrl: finalBaseUrl,
    port: actualPort,
    host,
    projectRoot,
    dataDir,
    localDir,
    adminSession,
    exportDir,
    tempRoot,
    isExternal: false,
    getLogs: () => ({ stdout: stdoutBuf, stderr: stderrBuf }),
    stop,
  };
}
