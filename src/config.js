/**
 * Gestion centralisée de la configuration d'exécution et des limites de sécurité.
 *
 * Ce module normalise les variables d'environnement (PORT, HOST, BLOG_DATA_DIR, EXPORT_DIR)
 * et garantit des valeurs de repli sûres ainsi qu'un objet de configuration immuable.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_BACKUPS = 20;
export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = '127.0.0.1';

function parsePort(rawPort) {
  if (rawPort === undefined || rawPort === null || rawPort === '') {
    return DEFAULT_PORT;
  }
  const normalized = typeof rawPort === 'number'
    ? (Number.isInteger(rawPort) ? String(rawPort) : '')
    : String(rawPort).trim();

  if (!/^\d+$/.test(normalized)) {
    return DEFAULT_PORT;
  }

  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return DEFAULT_PORT;
  }

  return parsed;
}

function parsePositiveInt(rawValue, fallback) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function resolveOptionalPath(rawValue, fallbackPath) {
  if (typeof rawValue === 'string' && rawValue.trim().length > 0) {
    return path.resolve(rawValue.trim());
  }
  return path.resolve(fallbackPath);
}

export function loadConfig(overrides = {}, env = process.env) {
  const sourceOverrides = overrides && typeof overrides === 'object' ? overrides : {};
  const sourceEnv = env && typeof env === 'object' ? env : {};

  const projectRoot = resolveOptionalPath(sourceOverrides.projectRoot, PROJECT_ROOT);

  const rawHost = sourceOverrides.host ?? sourceOverrides.HOST ?? sourceEnv.HOST;
  const host = typeof rawHost === 'string' && rawHost.trim().length > 0
    ? rawHost.trim()
    : DEFAULT_HOST;

  const rawPort = sourceOverrides.port !== undefined
    ? sourceOverrides.port
    : (sourceOverrides.PORT !== undefined ? sourceOverrides.PORT : sourceEnv.PORT);
  const port = parsePort(rawPort);

  // Les vraies données de l'autrice vivent dans .donnees/, ignoré par git : le dépôt est public
  // et ses brouillons ne doivent jamais s'y retrouver. Au premier démarrage, .donnees/ part des
  // textes d'exemple de data/ (voir initStore).
  const dataDir = resolveOptionalPath(
    sourceOverrides.dataDir ?? sourceOverrides.BLOG_DATA_DIR ?? sourceEnv.BLOG_DATA_DIR,
    path.join(projectRoot, '.donnees')
  );

  const publicDir = resolveOptionalPath(
    sourceOverrides.publicDir ?? sourceOverrides.PUBLIC_DIR ?? sourceEnv.PUBLIC_DIR,
    path.join(projectRoot, 'public')
  );

  const exportDir = resolveOptionalPath(
    sourceOverrides.exportDir ?? sourceOverrides.EXPORT_DIR ?? sourceEnv.EXPORT_DIR,
    path.join(projectRoot, 'export')
  );

  // Dossier propre à cet ordinateur, jamais envoyé en ligne : il garde l'empreinte du mot de
  // passe de l'Espace d'écriture et la clé d'hôte du lien de partage.
  const localDir = resolveOptionalPath(
    sourceOverrides.localDir ?? sourceOverrides.BLOG_LOCAL_DIR ?? sourceEnv.BLOG_LOCAL_DIR,
    path.join(projectRoot, '.local')
  );
  const accessFile = path.join(localDir, 'acces.json');

  const uploadsDir = path.join(dataDir, 'uploads');
  const backupsDir = path.join(dataDir, 'backups');
  const articlesFile = path.join(dataDir, 'articles.json');
  const siteFile = path.join(dataDir, 'site.json');

  const maxUploadBytes = parsePositiveInt(sourceOverrides.maxUploadBytes, MAX_UPLOAD_BYTES);
  const maxJsonBodyBytes = parsePositiveInt(sourceOverrides.maxJsonBodyBytes, MAX_JSON_BODY_BYTES);
  const maxBackups = parsePositiveInt(sourceOverrides.maxBackups, MAX_BACKUPS);

  return Object.freeze({
    projectRoot,
    host,
    port,
    publicDir,
    dataDir,
    uploadsDir,
    backupsDir,
    articlesFile,
    siteFile,
    localDir,
    accessFile,
    exportDir,
    maxUploadBytes,
    maxJsonBodyBytes,
    maxBackups,
  });
}

export function getConfig(env = process.env) {
  return loadConfig({}, env);
}
