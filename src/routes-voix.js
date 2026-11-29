/**
 * Adresses de l'Espace d'écriture pour « À voix haute » : les enregistrements, et la clé du service
 * qui écrit les paroles. Tout passe par les garde-fous de routes.js (session ouverte, demande venue
 * d'une page du blog). La clé se dépose ou s'efface ; elle n'est jamais renvoyée.
 */
import { createReadStream } from 'node:fs';
import { transcribeSpeechPiece, TranscriptionError } from './redaction.js';
import { deleteSecret, looksLikeToken, secretsStatus, writeSecret } from './secrets-locaux.js';
import * as store from './store.js';
import { MAX_CHUNK_BYTES, RATE, VoiceError, wavHeader } from './voix.js';

const ID = 'v-[a-z0-9]{6,16}-[a-f0-9]{8}';
const ONE_RE = new RegExp(`^/api/admin/voix/(${ID})$`);
const CHUNK_RE = new RegExp(`^/api/admin/voix/(${ID})/morceaux/(\\d{1,6})$`);
const ACTION_RE = new RegExp(`^/api/admin/voix/(${ID})/(fin|reprendre|brouillon)$`);
const LISTEN_RE = new RegExp(`^/api/admin/voix/(${ID})/ecoute$`);
const ACCOUNT_RE = /^[0-9a-f]{32}$/i;

function sendAudio(req, res, file, size) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    status = 206;
  }
  const headers = {
    'Content-Type': 'audio/wav',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (status === 206) {
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(status, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

/**
 * Traite les adresses d'« À voix haute ». Renvoie true si la demande a été traitée.
 * helpers : { sendJson, readJsonBody, readRawBuffer } de routes.js.
 */
export async function handleVoiceApi({ req, res, pathname, method, url, config, helpers, voice, fetchImpl }) {
  const { sendJson, readJsonBody, readRawBuffer } = helpers;
  const isRead = method === 'GET' || method === 'HEAD';

  if (pathname === '/api/admin/cles/transcription') {
    if (method === 'DELETE') {
      await deleteSecret(config.localDir, 'transcription');
      sendJson(req, res, 200, { cles: await secretsStatus(config.localDir) });
      return true;
    }
    if (method === 'PUT') {
      const body = await readJsonBody(req, 16 * 1024);
      const compte = typeof body.compte === 'string' ? body.compte.trim().toLowerCase() : '';
      const jeton = typeof body.jeton === 'string' ? body.jeton.trim() : '';
      if (!ACCOUNT_RE.test(compte)) {
        throw new store.StoreError(400, 'Le numéro de compte Cloudflare compte 32 caractères (des chiffres et des lettres de a à f) : copiez-le entier.');
      }
      if (!looksLikeToken(jeton, { min: 30, max: 300 })) {
        throw new store.StoreError(400, 'Cette clé ne ressemble pas à une clé Cloudflare : copiez-la entière, sans espace.');
      }
      // Un instant de silence suffit à savoir si Cloudflare accepte le compte et la clé.
      let avertissement = '';
      try {
        await transcribeSpeechPiece({
          wav: Buffer.concat([wavHeader(RATE * 2), Buffer.alloc(RATE * 2)]),
          compte,
          jeton,
          fetchImpl: fetchImpl || fetch,
          essai: true,
        });
      } catch (err) {
        if (err instanceof TranscriptionError && err.genre === 'cle') {
          throw new store.StoreError(400, 'Cloudflare refuse ce numéro de compte ou cette clé : vérifiez-les, puis réessayez.');
        }
        avertissement = 'La clé est enregistrée, mais le service n’a pas pu être essayé tout de suite : il le sera au premier enregistrement.';
      }
      await writeSecret(config.localDir, 'transcription', { compte, jeton });
      voice?.kick();
      sendJson(req, res, 200, { cles: await secretsStatus(config.localDir), avertissement });
      return true;
    }
    return false;
  }

  if (pathname !== '/api/admin/voix' && !pathname.startsWith('/api/admin/voix/')) {
    return false;
  }
  if (!voice) {
    sendJson(req, res, 503, { error: 'Les enregistrements ne sont pas disponibles pour l’instant.' });
    return true;
  }

  try {
    if (pathname === '/api/admin/voix') {
      if (isRead) {
        const article = url.searchParams.get('article');
        if (article) {
          sendJson(req, res, 200, { enregistrement: await voice.findByArticle(article) });
          return true;
        }
        const [enregistrements, cles] = await Promise.all([voice.list(), secretsStatus(config.localDir)]);
        sendJson(req, res, 200, {
          enregistrements,
          service: { transcription: cles.transcription.presente, redaction: cles.redaction.presente },
        });
        return true;
      }
      if (method === 'POST') {
        sendJson(req, res, 201, { enregistrement: await voice.create() });
        return true;
      }
      return false;
    }

    let match = CHUNK_RE.exec(pathname);
    if (match && method === 'PUT') {
      const buffer = await readRawBuffer(req, MAX_CHUNK_BYTES, 'Ce morceau d’enregistrement est trop gros.');
      sendJson(req, res, 200, await voice.addChunk(match[1], Number(match[2]), buffer));
      return true;
    }

    match = ACTION_RE.exec(pathname);
    if (match && method === 'POST') {
      const [, id, action] = match;
      let enregistrement;
      if (action === 'fin') {
        enregistrement = await voice.finish(id);
      } else if (action === 'reprendre') {
        enregistrement = await voice.retry(id);
      } else {
        enregistrement = await voice.draftAsIs(id);
      }
      sendJson(req, res, 200, { enregistrement });
      return true;
    }

    match = LISTEN_RE.exec(pathname);
    if (match && isRead) {
      const { file, size } = await voice.audio(match[1]);
      sendAudio(req, res, file, size);
      return true;
    }

    match = ONE_RE.exec(pathname);
    if (match) {
      if (isRead) {
        sendJson(req, res, 200, { enregistrement: await voice.get(match[1]) });
        return true;
      }
      if (method === 'DELETE') {
        await voice.remove(match[1]);
        sendJson(req, res, 200, { ok: true });
        return true;
      }
    }
  } catch (err) {
    if (err instanceof VoiceError) {
      sendJson(req, res, err.statusCode, {
        error: err.message,
        ...(typeof err.attendu === 'number' ? { attendu: err.attendu } : {}),
      });
      return true;
    }
    throw err;
  }

  sendJson(req, res, 404, { error: 'Cette adresse n’existe pas.' });
  return true;
}
