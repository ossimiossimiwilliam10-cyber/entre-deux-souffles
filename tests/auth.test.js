import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  createAuth,
  hashPassword,
  isLoopbackRequest,
  isSameOriginRequest,
  isSecureRequest,
  parseCookies,
  validateNewPassword,
  verifyPassword,
} from '../src/auth.js';
import { startServer } from '../server.js';

const tempDirs = [];
const PASSWORD = 'une phrase assez longue';

async function makeTempDir(prefix = 'eds-auth-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

/** Requête brute : permet de choisir l'en-tête Host et les en-têtes de relais. */
function request(baseUrl, { method = 'GET', pathName = '/', headers = {}, body = '' } = {}) {
  const target = new URL(pathName, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: { ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}), ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        }));
      }
    );
    req.on('error', reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function form(fields) {
  return new URLSearchParams(fields).toString();
}

function sessionFrom(res) {
  const cookie = [].concat(res.headers['set-cookie'] || [])[0] || '';
  return parseCookies(cookie.split(';')[0]).eds_session || '';
}

async function startIsolatedServer() {
  const rootTmp = await makeTempDir();
  const started = await startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(rootTmp, 'data'),
    exportDir: path.join(rootTmp, 'export'),
    localDir: path.join(rootTmp, 'local'),
  });
  return { ...started, rootTmp };
}

describe('auth.js : empreinte et règles du mot de passe', () => {
  it('reconnaît le bon mot de passe, refuse les autres et une empreinte altérée', async () => {
    const record = await hashPassword(PASSWORD);
    assert.equal(record.algo, 'scrypt');
    assert.equal(JSON.stringify(record).includes(PASSWORD), false);
    assert.equal(await verifyPassword(PASSWORD, record), true);
    assert.equal(await verifyPassword('une phrase assez longuE', record), false);
    assert.equal(await verifyPassword(PASSWORD, { ...record, hash: Buffer.alloc(64).toString('base64') }), false);
    assert.equal(await verifyPassword(PASSWORD, { ...record, N: 'beaucoup' }), false);
    assert.equal(await verifyPassword(PASSWORD, null), false);
  });

  it('explique en français ce qui ne va pas dans un nouveau mot de passe', () => {
    assert.match(validateNewPassword('court'), /au moins 10 caractères/);
    assert.match(validateNewPassword(' avec espace au début'), /espaces/);
    assert.match(validateNewPassword(PASSWORD, 'autre chose encore'), /pas identiques/);
    assert.equal(validateNewPassword(PASSWORD, PASSWORD), '');
  });

  it('distingue l’ordinateur du blog du lien de partage', () => {
    const local = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3000' } };
    assert.equal(isLoopbackRequest(local), true);
    assert.equal(isSecureRequest(local), false);
    const relayed = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3000', 'x-forwarded-for': '203.0.113.7' } };
    assert.equal(isLoopbackRequest(relayed), false);
    const tunnel = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'abc123.lhr.life' } };
    assert.equal(isLoopbackRequest(tunnel), false);
    assert.equal(isSecureRequest(tunnel), true);
    const distant = { socket: { remoteAddress: '192.168.1.20' }, headers: { host: 'localhost:3000' } };
    assert.equal(isLoopbackRequest(distant), false);
  });

  it('n’accepte une modification que depuis une page du blog lui-même', () => {
    const base = { headers: { host: 'abc123.lhr.life' } };
    assert.equal(isSameOriginRequest({ headers: { ...base.headers, origin: 'https://abc123.lhr.life' } }), true);
    assert.equal(isSameOriginRequest({ headers: { ...base.headers, origin: 'https://exemple.invalid' } }), false);
    assert.equal(isSameOriginRequest({ headers: { ...base.headers } }), false);
    assert.equal(isSameOriginRequest({ headers: { ...base.headers, origin: 'null' } }), false);
    assert.equal(isSameOriginRequest({ headers: { host: '127.0.0.1:3000', 'x-forwarded-host': 'abc123.lhr.life', origin: 'https://abc123.lhr.life' } }), true);
    assert.equal(isSameOriginRequest({ headers: { ...base.headers, referer: 'https://abc123.lhr.life/admin' } }), true);
  });

  it('bloque quinze minutes après cinq essais manqués, même avec le bon mot de passe', async () => {
    const rootTmp = await makeTempDir();
    let clock = Date.parse('2026-11-28T10:00:00Z');
    const auth = createAuth({ accessFile: path.join(rootTmp, 'acces.json'), now: () => clock });
    assert.equal(await auth.isConfigured(), false);
    assert.equal((await auth.setInitialPassword(PASSWORD, PASSWORD)).ok, true);
    assert.equal((await auth.setInitialPassword('un autre mot de passe', 'un autre mot de passe')).ok, false);

    for (let i = 1; i <= 4; i += 1) {
      const result = await auth.login('mauvais mot de passe');
      assert.equal(result.ok, false);
      assert.equal(result.remaining, 5 - i);
    }
    assert.equal((await auth.login('mauvais mot de passe')).locked, true);
    assert.equal((await auth.login(PASSWORD)).locked, true);

    clock += 15 * 60 * 1000 + 1;
    const ok = await auth.login(PASSWORD);
    assert.equal(ok.ok, true);
    assert.match(ok.token, /^[A-Za-z0-9_-]{40,}$/);
  });

  it('ferme une session restée inactive douze heures', async () => {
    const rootTmp = await makeTempDir();
    let clock = Date.parse('2026-11-28T10:00:00Z');
    const auth = createAuth({ accessFile: path.join(rootTmp, 'acces.json'), now: () => clock });
    const { token } = await auth.setInitialPassword(PASSWORD, PASSWORD);
    const req = { headers: { cookie: `eds_session=${token}` } };
    assert.equal(auth.hasValidSession(req), true);
    clock += 12 * 60 * 60 * 1000 + 1;
    assert.equal(auth.hasValidSession(req), false);
  });
});

describe('Espace d’écriture protégé (serveur)', () => {
  it('fait choisir le mot de passe sur l’ordinateur, puis exige la connexion', async () => {
    const { server, url, rootTmp } = await startIsolatedServer();
    try {
      const first = await request(url, { pathName: '/admin' });
      assert.equal(first.status, 200);
      assert.ok(first.text.includes('action="/admin/premier-acces"'));
      assert.ok(first.text.includes('noindex'));
      assert.match(first.headers['content-security-policy'] || '', /default-src 'self'/);
      assert.equal(first.headers['x-frame-options'], 'DENY');

      assert.equal((await request(url, { pathName: '/api/admin/articles' })).status, 401);

      const origin = url;
      const noOrigin = await request(url, {
        method: 'POST',
        pathName: '/admin/premier-acces',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ mot_de_passe: PASSWORD, confirmation: PASSWORD }),
      });
      assert.equal(noOrigin.status, 403);

      const tooShort = await request(url, {
        method: 'POST',
        pathName: '/admin/premier-acces',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
        body: form({ mot_de_passe: 'court', confirmation: 'court' }),
      });
      assert.equal(tooShort.status, 400);
      assert.ok(tooShort.text.includes('au moins 10 caractères'));

      const created = await request(url, {
        method: 'POST',
        pathName: '/admin/premier-acces',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
        body: form({ mot_de_passe: PASSWORD, confirmation: PASSWORD }),
      });
      assert.equal(created.status, 303);
      assert.equal(created.headers.location, '/admin');
      const cookie = [].concat(created.headers['set-cookie'])[0];
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.equal(/Secure/.test(cookie), false, 'pas de « Secure » en http sur l’ordinateur');
      const session = sessionFrom(created);
      assert.ok(session);

      const stored = await fs.readFile(path.join(rootTmp, 'local', 'acces.json'), 'utf8');
      assert.equal(stored.includes(PASSWORD), false);

      const withSession = { Cookie: `eds_session=${session}` };
      assert.equal((await request(url, { pathName: '/api/admin/articles', headers: withSession })).status, 200);
      const adminPage = await request(url, { pathName: '/admin', headers: withSession });
      assert.ok(adminPage.text.includes('id="admin-articles-tbody"'));
      assert.ok(adminPage.text.includes('action="/admin/deconnexion"'));

      const siteRes = await request(url, { pathName: '/api/admin/site', headers: withSession });
      const site = JSON.parse(siteRes.text).site;
      const putNoOrigin = await request(url, {
        method: 'PUT',
        pathName: '/api/admin/site',
        headers: { ...withSession, 'Content-Type': 'application/json' },
        body: JSON.stringify(site),
      });
      assert.equal(putNoOrigin.status, 403);
      const putForeign = await request(url, {
        method: 'PUT',
        pathName: '/api/admin/site',
        headers: { ...withSession, 'Content-Type': 'application/json', Origin: 'https://exemple.invalid' },
        body: JSON.stringify(site),
      });
      assert.equal(putForeign.status, 403);
      const putOk = await request(url, {
        method: 'PUT',
        pathName: '/api/admin/site',
        headers: { ...withSession, 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(site),
      });
      assert.equal(putOk.status, 200);

      const again = await request(url, {
        method: 'POST',
        pathName: '/admin/premier-acces',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
        body: form({ mot_de_passe: 'un tout autre mot', confirmation: 'un tout autre mot' }),
      });
      assert.equal(again.status, 303);
      assert.equal(await server.auth.login('un tout autre mot').then((r) => r.ok), false);

      const logout = await request(url, {
        method: 'POST',
        pathName: '/admin/deconnexion',
        headers: { ...withSession, Origin: origin },
      });
      assert.equal(logout.status, 303);
      assert.match([].concat(logout.headers['set-cookie'])[0], /Max-Age=0/);
      assert.equal((await request(url, { pathName: '/api/admin/articles', headers: withSession })).status, 401);
      const loginPage = await request(url, { pathName: '/admin', headers: withSession });
      assert.ok(loginPage.text.includes('action="/admin/connexion"'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('refuse de choisir le premier mot de passe depuis le lien de partage', async () => {
    const { server, url, rootTmp } = await startIsolatedServer();
    try {
      const viaTunnel = { Host: 'abc123.lhr.life', 'X-Forwarded-Proto': 'https' };
      const page = await request(url, { pathName: '/admin', headers: viaTunnel });
      assert.equal(page.status, 403);
      assert.ok(page.text.includes("n'est pas encore protégé") || page.text.includes('n&#39;est pas encore protégé'));
      assert.equal(page.text.includes('premier-acces'), false);

      const attempt = await request(url, {
        method: 'POST',
        pathName: '/admin/premier-acces',
        headers: { ...viaTunnel, Origin: 'https://abc123.lhr.life', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ mot_de_passe: PASSWORD, confirmation: PASSWORD }),
      });
      assert.equal(attempt.status, 403);
      await assert.rejects(fs.access(path.join(rootTmp, 'local', 'acces.json')));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('connecte par le lien de partage avec un témoin « Secure », et bloque après cinq échecs', async () => {
    const { server, url } = await startIsolatedServer();
    try {
      assert.equal((await server.auth.setInitialPassword(PASSWORD, PASSWORD)).ok, true);
      const viaTunnel = {
        Host: 'abc123.lhr.life',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://abc123.lhr.life',
        'Content-Type': 'application/x-www-form-urlencoded',
      };

      const good = await request(url, {
        method: 'POST',
        pathName: '/admin/connexion',
        headers: viaTunnel,
        body: form({ mot_de_passe: PASSWORD }),
      });
      assert.equal(good.status, 303);
      assert.match([].concat(good.headers['set-cookie'])[0], /; Secure/);

      for (let i = 0; i < 4; i += 1) {
        const bad = await request(url, {
          method: 'POST',
          pathName: '/admin/connexion',
          headers: viaTunnel,
          body: form({ mot_de_passe: 'pas le bon mot de passe' }),
        });
        assert.equal(bad.status, 401);
        assert.ok(bad.text.includes('Mot de passe incorrect'));
      }
      const fifth = await request(url, {
        method: 'POST',
        pathName: '/admin/connexion',
        headers: viaTunnel,
        body: form({ mot_de_passe: 'pas le bon mot de passe' }),
      });
      assert.equal(fifth.status, 429);
      assert.ok(fifth.headers['retry-after']);
      const blocked = await request(url, {
        method: 'POST',
        pathName: '/admin/connexion',
        headers: viaTunnel,
        body: form({ mot_de_passe: PASSWORD }),
      });
      assert.equal(blocked.status, 429);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('change le mot de passe et ferme les anciennes sessions', async () => {
    const { server, url } = await startIsolatedServer();
    try {
      const { token } = await server.auth.setInitialPassword(PASSWORD, PASSWORD);
      const headers = { Cookie: `eds_session=${token}`, Origin: url, 'Content-Type': 'application/json' };
      const wrong = await request(url, {
        method: 'PUT',
        pathName: '/api/admin/mot-de-passe',
        headers,
        body: JSON.stringify({ actuel: 'pas le bon', nouveau: 'nouvelle phrase secrète', confirmation: 'nouvelle phrase secrète' }),
      });
      assert.equal(wrong.status, 400);

      const changed = await request(url, {
        method: 'PUT',
        pathName: '/api/admin/mot-de-passe',
        headers,
        body: JSON.stringify({ actuel: PASSWORD, nouveau: 'nouvelle phrase secrète', confirmation: 'nouvelle phrase secrète' }),
      });
      assert.equal(changed.status, 200);
      const fresh = sessionFrom(changed);
      assert.ok(fresh && fresh !== token);
      assert.equal((await request(url, { pathName: '/api/admin/articles', headers: { Cookie: `eds_session=${token}` } })).status, 401);
      assert.equal((await request(url, { pathName: '/api/admin/articles', headers: { Cookie: `eds_session=${fresh}` } })).status, 200);
      assert.equal((await server.auth.login('nouvelle phrase secrète')).ok, true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('protège aussi les pages publiques par les en-têtes de sécurité', async () => {
    const { server, url } = await startIsolatedServer();
    try {
      const home = await request(url, { pathName: '/' });
      assert.equal(home.status, 200);
      assert.match(home.headers['content-security-policy'] || '', /frame-ancestors 'none'/);
      assert.match(home.headers['content-security-policy'] || '', /script-src 'self'/);
      assert.equal(home.headers['x-frame-options'], 'DENY');
      assert.equal(home.headers['x-content-type-options'], 'nosniff');
      assert.ok(home.headers['permissions-policy']);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
