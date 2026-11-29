/**
 * Les clés de cet ordinateur : la clé du service de rédaction automatique et les jetons des
 * réseaux. Elles vivent dans .local/ (ignoré par git), fichier par fichier, lisibles par la seule
 * session Windows de l'ordinateur. L'Espace d'écriture peut en déposer une ou l'effacer, jamais la
 * relire : il ne voit que « présente » ou « absente ».
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const FILES = {
  redaction: 'redaction.json',
  instagram: 'instagram.json',
  // Service qui écrit les enregistrements « À voix haute » : numéro de compte et clé.
  transcription: 'transcription.json',
};

function fileOf(localDir, name) {
  const file = FILES[name];
  if (!file) {
    throw new Error(`Clé inconnue : ${name}`);
  }
  return path.join(localDir, file);
}

export async function readSecret(localDir, name) {
  try {
    const data = JSON.parse(await fs.readFile(fileOf(localDir, name), 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export async function writeSecret(localDir, name, data) {
  const file = fileOf(localDir, name);
  await fs.mkdir(localDir, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ ...data, ajouteLe: new Date().toISOString() }, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fs.rename(tmp, file);
}

export async function deleteSecret(localDir, name) {
  await fs.rm(fileOf(localDir, name), { force: true });
}

/** Ce que l'Espace d'écriture a le droit de savoir : présence, date, compte relié. */
export async function secretsStatus(localDir) {
  const redaction = await readSecret(localDir, 'redaction');
  const instagram = await readSecret(localDir, 'instagram');
  const transcription = await readSecret(localDir, 'transcription');
  return {
    redaction: { presente: Boolean(redaction && redaction.cle), ajouteLe: redaction ? redaction.ajouteLe || null : null },
    transcription: {
      presente: Boolean(transcription && transcription.compte && transcription.jeton),
      ajouteLe: transcription ? transcription.ajouteLe || null : null,
    },
    instagram: {
      presente: Boolean(instagram && instagram.jeton && instagram.compteId),
      ajouteLe: instagram ? instagram.ajouteLe || null : null,
      compte: instagram ? instagram.pseudo || '' : '',
    },
  };
}

/** Une clé ou un jeton plausible : sans espace, d'une longueur raisonnable. */
export function looksLikeToken(value, { min = 20, max = 600 } = {}) {
  return typeof value === 'string' && value.length >= min && value.length <= max && /^[\x21-\x7e]+$/.test(value);
}
