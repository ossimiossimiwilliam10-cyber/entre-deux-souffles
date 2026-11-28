/**
 * Protection de l'Espace d'écriture : mot de passe, sessions et garde-fous.
 *
 * - Le mot de passe n'est jamais conservé : seule son empreinte scrypt, salée au hasard, est
 *   écrite dans le dossier local de l'ordinateur (config.accessFile), jamais envoyé en ligne.
 * - Une session est un jeton tiré au hasard et gardé en mémoire : redémarrer le blog déconnecte.
 * - Cinq essais manqués en quinze minutes verrouillent la connexion pendant quinze minutes.
 *   Le compteur est commun à tous : derrière le lien de partage, toutes les demandes semblent
 *   venir de l'ordinateur lui-même.
 * - Le premier mot de passe ne se choisit que sur l'ordinateur du blog, jamais par le lien de
 *   partage (voir isLoopbackRequest).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 200;
export const SESSION_COOKIE = 'eds_session';

const SCRYPT_PARAMS = Object.freeze({ N: 2 ** 15, r: 8, p: 1, keylen: 64 });
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const SESSION_MAX_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip'];

function scrypt(password, salt, params) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: SCRYPT_MAXMEM },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt, SCRYPT_PARAMS);
  return {
    algo: 'scrypt',
    ...SCRYPT_PARAMS,
    salt: salt.toString('base64'),
    hash: key.toString('base64'),
  };
}

export async function verifyPassword(password, record) {
  if (!record || record.algo !== 'scrypt' || typeof record.salt !== 'string' || typeof record.hash !== 'string') {
    return false;
  }
  const params = {
    N: Number(record.N),
    r: Number(record.r),
    p: Number(record.p),
    keylen: Number(record.keylen),
  };
  if (![params.N, params.r, params.p, params.keylen].every((v) => Number.isInteger(v) && v > 0)) {
    return false;
  }
  const expected = Buffer.from(record.hash, 'base64');
  if (expected.length !== params.keylen) {
    return false;
  }
  let actual;
  try {
    actual = await scrypt(String(password), Buffer.from(record.salt, 'base64'), params);
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** Message d'erreur en français simple, ou chaîne vide si le mot de passe convient. */
export function validateNewPassword(password, confirmation) {
  const value = typeof password === 'string' ? password : '';
  if (value.length < MIN_PASSWORD_LENGTH) {
    return `Choisissez un mot de passe d'au moins ${MIN_PASSWORD_LENGTH} caractères.`;
  }
  if (value.length > MAX_PASSWORD_LENGTH) {
    return 'Ce mot de passe est trop long.';
  }
  if (value.trim() !== value) {
    return 'Évitez les espaces au début ou à la fin du mot de passe.';
  }
  if (confirmation !== undefined && confirmation !== value) {
    return 'Les deux mots de passe saisis ne sont pas identiques.';
  }
  return '';
}

function hostnameOf(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) {
    return '';
  }
  try {
    return new URL(`http://${raw}`).hostname;
  } catch {
    return '';
  }
}

/**
 * Vrai seulement pour une demande faite sur l'ordinateur du blog, sans passer par le lien de
 * partage : adresse d'origine locale, adresse demandée locale, et aucun en-tête de relais.
 */
export function isLoopbackRequest(req) {
  const remote = String(req?.socket?.remoteAddress || '');
  if (!LOOPBACK_ADDRESSES.has(remote)) {
    return false;
  }
  const headers = req?.headers || {};
  if (FORWARDING_HEADERS.some((name) => headers[name])) {
    return false;
  }
  return LOOPBACK_HOSTS.has(hostnameOf(headers.host));
}

/** Vrai quand la page est servie en https (lien de partage) : le témoin reçoit alors « Secure ». */
export function isSecureRequest(req) {
  const headers = req?.headers || {};
  const proto = String(headers['x-forwarded-proto'] || '').toLowerCase();
  if (proto.split(',').map((part) => part.trim()).includes('https')) {
    return true;
  }
  return !LOOPBACK_HOSTS.has(hostnameOf(headers.host));
}

/**
 * Une modification ne peut venir que d'une page du blog lui-même : l'origine annoncée par le
 * navigateur doit être l'adresse demandée (ou celle que le lien de partage déclare relayer).
 */
export function isSameOriginRequest(req) {
  const headers = req?.headers || {};
  const allowedHosts = [headers.host, headers['x-forwarded-host']]
    .flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (allowedHosts.length === 0) {
    return false;
  }
  const origin = headers.origin && headers.origin !== 'null' ? headers.origin : headers.referer;
  if (!origin) {
    return false;
  }
  try {
    return allowedHosts.includes(new URL(origin).host.toLowerCase());
  } catch {
    return false;
  }
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) {
      continue;
    }
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && !(name in out)) {
      out[name] = value;
    }
  }
  return out;
}

export function buildSessionCookie(token, { secure = false } = {}) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_MAX_MS / 1000)}`,
    secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

export function buildClearedCookie({ secure = false } = {}) {
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

async function writeAccessRecord(accessFile, record) {
  await fs.mkdir(path.dirname(accessFile), { recursive: true });
  const tmpPath = `${accessFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmpPath, accessFile);
}

/**
 * Lit l'empreinte. Un fichier absent veut dire « pas encore protégé ». Un fichier illisible
 * ferme la porte (aucun mot de passe n'est accepté) au lieu de la rouvrir.
 */
async function readAccessRecord(accessFile) {
  let raw;
  try {
    raw = await fs.readFile(accessFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : { unreadable: true };
  } catch {
    console.error("Le fichier du mot de passe de l'Espace d'écriture est illisible :", accessFile);
    return { unreadable: true };
  }
}

export function createAuth({ accessFile, now = () => Date.now() } = {}) {
  if (typeof accessFile !== 'string' || !accessFile) {
    throw new Error('Le chemin du fichier du mot de passe est requis.');
  }

  const sessions = new Map();
  const failures = [];
  let lockedUntil = 0;

  function purgeFailures(t) {
    while (failures.length > 0 && failures[0] <= t - FAILURE_WINDOW_MS) {
      failures.shift();
    }
  }

  function openSession() {
    const t = now();
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { createdAt: t, lastSeen: t });
    return token;
  }

  function readSessionToken(req) {
    const token = parseCookies(req?.headers?.cookie)[SESSION_COOKIE];
    return typeof token === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(token) ? token : '';
  }

  return {
    async isConfigured() {
      return Boolean(await readAccessRecord(accessFile));
    },

    async setInitialPassword(password, confirmation) {
      if (await readAccessRecord(accessFile)) {
        return { ok: false, error: "Un mot de passe protège déjà l'Espace d'écriture." };
      }
      const error = validateNewPassword(password, confirmation);
      if (error) {
        return { ok: false, error };
      }
      const stamp = new Date(now()).toISOString();
      await writeAccessRecord(accessFile, {
        version: 1,
        ...(await hashPassword(password)),
        createdAt: stamp,
        updatedAt: stamp,
      });
      return { ok: true, token: openSession() };
    },

    async changePassword(current, next, confirmation) {
      const record = await readAccessRecord(accessFile);
      if (!record || !(await verifyPassword(current, record))) {
        return { ok: false, error: 'Le mot de passe actuel est incorrect.' };
      }
      const error = validateNewPassword(next, confirmation);
      if (error) {
        return { ok: false, error };
      }
      await writeAccessRecord(accessFile, {
        version: 1,
        ...(await hashPassword(next)),
        createdAt: record.createdAt || new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString(),
      });
      // Un nouveau mot de passe ferme toutes les autres sessions ouvertes.
      sessions.clear();
      return { ok: true, token: openSession() };
    },

    async login(password) {
      const t = now();
      if (lockedUntil > t) {
        return { ok: false, locked: true, retryAfterMs: lockedUntil - t };
      }
      const record = await readAccessRecord(accessFile);
      const valid = record ? await verifyPassword(password, record) : false;
      if (!valid) {
        purgeFailures(t);
        failures.push(t);
        if (failures.length >= MAX_FAILURES) {
          lockedUntil = t + LOCK_MS;
          failures.length = 0;
          return { ok: false, locked: true, retryAfterMs: LOCK_MS };
        }
        return { ok: false, locked: false, remaining: MAX_FAILURES - failures.length };
      }
      failures.length = 0;
      return { ok: true, token: openSession() };
    },

    hasValidSession(req) {
      const token = readSessionToken(req);
      if (!token) {
        return false;
      }
      const session = sessions.get(token);
      if (!session) {
        return false;
      }
      const t = now();
      if (t - session.lastSeen > SESSION_IDLE_MS || t - session.createdAt > SESSION_MAX_MS) {
        sessions.delete(token);
        return false;
      }
      session.lastSeen = t;
      return true;
    },

    logout(req) {
      const token = readSessionToken(req);
      if (token) {
        sessions.delete(token);
      }
    },
  };
}
