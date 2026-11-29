/**
 * « À voix haute » : les enregistrements de l'autrice, de sa voix jusqu'au brouillon d'article.
 *
 * 1. Pendant qu'elle parle, sa voix arrive par morceaux de quelques secondes (16 000 points par
 *    seconde, une seule voie), rangés dans l'ordre dans voix.wav : ce qui est reçu est gardé,
 *    même si la connexion coupe.
 * 2. Dès qu'il y a assez de son, il est découpé en passages d'environ 40 secondes, coupés dans un
 *    silence. Chaque passage est écrit en texte par le service en ligne, l'un après l'autre,
 *    pendant qu'elle parle encore : le texte est presque prêt quand elle a fini.
 * 3. Quand elle a fini et que tout est écrit, le service de rédaction le met en forme d'article et
 *    le blog en fait un brouillon. Sans lui, son texte reste prêt : elle peut en faire un
 *    brouillon tel quel.
 *
 * Tout vit dans .donnees/voix/<numéro>/ : etat.json et voix.wav. Rien n'en part en ligne ni dans
 * les sauvegardes d'articles, et le texte mot pour mot n'entre jamais dans l'article : un article
 * publié part en ligne avec tous ses champs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { proposeArticleFromSpeech, RedactionError, transcribeSpeechPiece, TranscriptionError } from './redaction.js';
import { readSecret } from './secrets-locaux.js';

export const RATE = 16000;
const HEADER_BYTES = 44;
export const MAX_CHUNK_BYTES = 1024 * 1024;
export const MAX_SECONDS = 90 * 60;
const MIN_PASSAGE_S = 20;
const TARGET_PASSAGE_S = 40;
const MAX_PASSAGE_S = 60;
const FRAME = 320; // 20 millisecondes
const QUIET_FRAMES = 20; // 400 millisecondes
const VOICED_LEVEL = 500;
const MIN_VOICED_FRAMES = 25; // une demi-seconde de voix au moins
const RETRY_DELAYS_MS = [5000, 15000, 60000, 180000, 600000];
const QUOTA_DELAY_MS = 30 * 60 * 1000;
const ID_RE = /^v-[a-z0-9]{6,16}-[a-f0-9]{8}$/;

export const MESSAGES = Object.freeze({
  introuvable: 'Cet enregistrement est introuvable : il a peut-être été effacé.',
  sansCle: 'Le service qui écrit vos paroles n’est pas encore réglé (« Mon blog & Paramètres ») : votre enregistrement est bien gardé et s’écrira dès que ce sera fait.',
  rien: 'Aucune parole n’a été entendue dans cet enregistrement.',
  echec: 'Un passage n’a pas pu être écrit, même après plusieurs essais : vous pouvez réessayer.',
  miseEnFormeRatee: 'La mise en forme automatique a échoué : réessayez, ou faites-en un brouillon tel quel.',
});

export class VoiceError extends Error {
  constructor(statusCode, message, extra = {}) {
    super(message);
    this.name = 'VoiceError';
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

// ===== Le son =====

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

/** En-tête d'un fichier WAV : son brut sur 16 bits, une voie, 16 000 points par seconde. */
export function wavHeader(dataBytes, rate = RATE) {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/** Niveau sonore de chaque tranche de 20 millisecondes. */
export function frameLevels(pcm) {
  const frames = Math.floor(pcm.length / 2 / FRAME);
  const levels = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let sum = 0;
    const base = f * FRAME * 2;
    for (let i = 0; i < FRAME; i += 1) {
      const value = pcm.readInt16LE(base + i * 2);
      sum += value * value;
    }
    levels[f] = Math.sqrt(sum / FRAME);
  }
  return levels;
}

/** Le milieu du moment le plus calme (400 millisecondes) : là où couper sans trancher un mot. */
export function quietestFrame(levels) {
  if (levels.length < QUIET_FRAMES) {
    return -1;
  }
  let sum = 0;
  for (let i = 0; i < QUIET_FRAMES; i += 1) {
    sum += levels[i];
  }
  let best = sum;
  let bestStart = 0;
  for (let i = QUIET_FRAMES; i < levels.length; i += 1) {
    sum += levels[i] - levels[i - QUIET_FRAMES];
    if (sum < best) {
      best = sum;
      bestStart = i - QUIET_FRAMES + 1;
    }
  }
  return bestStart + Math.floor(QUIET_FRAMES / 2);
}

function voicedFrames(levels) {
  let count = 0;
  for (const level of levels) {
    if (level >= VOICED_LEVEL) {
      count += 1;
    }
  }
  return count;
}

// Phrases que la transcription ajoute parfois d'elle-même sur un silence.
const PARASITES = [
  /\bsous-titr\w*\s+(?:réalisés?|faits?)\s+(?:par|pour)\b.*?(?:amara\.org|[.!?](?=\s|$)|$)/gi,
  /\S*amara\.org\S*/gi,
  /\bmerci d['’]avoir regardé(?: cette vidéo)?\s*[.!]?/gi,
  /\babonnez-vous\b[^.!?]*[.!?]?/gi,
];

export function cleanTranscript(text) {
  let clean = String(text || '');
  for (const pattern of PARASITES) {
    clean = clean.replace(pattern, ' ');
  }
  return clean.replace(/\s+/g, ' ').trim();
}

function tailOf(text, max = 200) {
  if (text.length <= max) {
    return text;
  }
  const cut = text.slice(-max);
  const space = cut.indexOf(' ');
  return space > 0 ? cut.slice(space + 1) : cut;
}

function deNom(name) {
  return /^[aeiouyhàâäéèêëîïôöùûüÿæœ]/i.test(name) ? `d’${name}` : `de ${name}`;
}

function frenchDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });
}

function joinTexts(state, separator = '\n\n') {
  return (state.segments || [])
    .filter((segment) => segment.etat === 'fait' && segment.texte)
    .map((segment) => segment.texte)
    .join(separator);
}

/** Le brouillon que donne la mise en forme : seuls les champs de l'article, jamais le mot pour mot. */
function articleFromProposal(proposal, site, state) {
  const author = site.authorName || 'Anne Princesse';
  const slugs = Array.isArray(site.categories) ? site.categories.map((c) => c && c.slug).filter(Boolean) : [];
  const blocks = [];
  for (const bloc of proposal.blocs) {
    if (bloc.type === 'intertitre' && bloc.texte) {
      blocks.push({ type: 'heading', text: bloc.texte });
    } else if (bloc.type === 'citation' && bloc.texte) {
      blocks.push({ type: 'quote', text: bloc.texte, attribution: author });
    } else if (bloc.type === 'liste' && bloc.elements.length > 0) {
      blocks.push({ type: 'list', items: bloc.elements });
    } else if (bloc.texte) {
      blocks.push({ type: 'paragraph', text: bloc.texte });
    }
  }
  if (blocks.length === 0) {
    blocks.push(...plainParagraphs(state));
  }
  const article = {
    title: proposal.titre || `Mon récit du ${frenchDate(state.creeLe)}`,
    subtitle: proposal.sousTitre,
    excerpt: proposal.resume,
    mood: proposal.ton,
    tags: proposal.motsCles,
    blocks,
    status: 'draft',
  };
  if (slugs.length > 0) {
    article.category = slugs.includes(proposal.theme) ? proposal.theme : slugs[0];
  }
  return article;
}

function plainParagraphs(state) {
  return (state.segments || [])
    .filter((segment) => segment.etat === 'fait' && segment.texte)
    .map((segment) => ({ type: 'paragraph', text: segment.texte }));
}

// ===== Le service =====

/**
 * Crée le service des enregistrements d'un blog. Un seul passage est écrit à la fois, pour tous
 * les enregistrements, dans l'ordre où ils sont arrivés.
 */
export function createVoiceService({ dataDir, localDir, store, fetchImpl = fetch, now = () => Date.now(), logger = console }) {
  const root = path.join(dataDir, 'voix');
  const locks = new Map();
  let running = false;
  let again = false;
  let stopped = false;
  let pendingKicks = 0;
  let timer = null;
  let timerAt = 0;

  const dirOf = (id) => path.join(root, id);
  const stateFile = (id) => path.join(dirOf(id), 'etat.json');
  const audioFile = (id) => path.join(dirOf(id), 'voix.wav');
  const isoNow = () => new Date(now()).toISOString();

  function checkId(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      throw new VoiceError(404, MESSAGES.introuvable);
    }
  }

  // Une seule opération à la fois sur un même enregistrement.
  function withLock(id, fn) {
    const previous = locks.get(id) || Promise.resolve();
    const run = previous.then(() => fn());
    const settled = run.then(() => {}, () => {});
    locks.set(id, settled);
    settled.then(() => {
      if (locks.get(id) === settled) {
        locks.delete(id);
      }
    });
    return run;
  }

  async function readState(id) {
    try {
      return JSON.parse(await fs.readFile(stateFile(id), 'utf8'));
    } catch {
      return null;
    }
  }

  async function writeState(state) {
    state.misAJourLe = isoNow();
    const file = stateFile(state.id);
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await fs.rename(tmp, file);
        return;
      } catch (err) {
        if ((err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
          continue;
        }
        await fs.unlink(tmp).catch(() => {});
        throw err;
      }
    }
  }

  async function mustRead(id) {
    checkId(id);
    const state = await readState(id);
    if (!state) {
      throw new VoiceError(404, MESSAGES.introuvable);
    }
    return state;
  }

  async function readPcm(id, start, end) {
    const length = Math.max(0, (end - start) * 2);
    const buffer = Buffer.alloc(length);
    if (length === 0) {
      return buffer;
    }
    const handle = await fs.open(audioFile(id), 'r');
    try {
      const { bytesRead } = await handle.read(buffer, 0, length, HEADER_BYTES + start * 2);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  // Le morceau s'écrit à sa place exacte : renvoyé après une coupure, il ne se double jamais.
  async function writeAudio(id, offsetSamples, buffer, totalSamples) {
    const handle = await fs.open(audioFile(id), 'r+');
    try {
      await handle.write(buffer, 0, buffer.length, HEADER_BYTES + offsetSamples * 2);
      await handle.write(u32(36 + totalSamples * 2), 0, 4, 4);
      await handle.write(u32(totalSamples * 2), 0, 4, 40);
    } finally {
      await handle.close();
    }
  }

  async function cutPassages(state, final) {
    for (;;) {
      const remaining = state.echantillons - state.decoupe;
      if (remaining <= 0 || (!final && remaining < TARGET_PASSAGE_S * RATE)) {
        return;
      }
      let cut;
      if (final && remaining <= MAX_PASSAGE_S * RATE) {
        cut = state.echantillons;
      } else {
        const from = state.decoupe + MIN_PASSAGE_S * RATE;
        const to = Math.min(state.echantillons - Math.floor(0.3 * RATE), state.decoupe + MAX_PASSAGE_S * RATE);
        const center = quietestFrame(frameLevels(await readPcm(state.id, from, to)));
        cut = center >= 0 ? from + center * FRAME : to;
      }
      state.segments.push({ n: state.segments.length + 1, debut: state.decoupe, fin: cut, etat: 'attente', texte: '', essais: 0 });
      state.decoupe = cut;
    }
  }

  function view(state, { texte = false } = {}) {
    const segments = state.segments || [];
    const count = (etat) => segments.filter((segment) => segment.etat === etat).length;
    const result = {
      id: state.id,
      creeLe: state.creeLe,
      misAJourLe: state.misAJourLe,
      dureeSecondes: Math.round((state.echantillons || 0) / RATE),
      etape: state.etape,
      termine: Boolean(state.termine),
      morceauxRecus: state.morceauxRecus || 0,
      passages: { total: segments.length, ecrits: count('fait') + count('vide'), echecs: count('echec') },
      articleId: state.articleId || '',
      aVerifier: Array.isArray(state.aVerifier) ? state.aVerifier : [],
      message: state.message || '',
    };
    if (texte) {
      result.texte = joinTexts(state);
    }
    return result;
  }

  // ===== Ce que demande l'Espace d'écriture =====

  async function create() {
    await fs.mkdir(root, { recursive: true });
    const id = `v-${now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    await fs.mkdir(dirOf(id));
    await fs.writeFile(audioFile(id), wavHeader(0));
    const state = {
      id,
      version: 1,
      creeLe: isoNow(),
      misAJourLe: isoNow(),
      etape: 'enregistrement',
      termine: false,
      morceauxRecus: 0,
      echantillons: 0,
      decoupe: 0,
      segments: [],
      articleId: '',
      aVerifier: [],
      message: '',
      coutDollars: 0,
    };
    await writeState(state);
    return view(state);
  }

  async function addChunk(id, n, buffer) {
    checkId(id);
    if (!Number.isInteger(n) || n < 0) {
      throw new VoiceError(400, 'Ce morceau d’enregistrement n’est pas reconnu.');
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length % 2 !== 0) {
      throw new VoiceError(400, 'Ce morceau d’enregistrement est vide ou abîmé.');
    }
    const outcome = await withLock(id, async () => {
      const state = await mustRead(id);
      if (state.termine) {
        // Sans « attendu » : la page comprend qu'il ne sert à rien de renvoyer.
        throw new VoiceError(409, 'Cet enregistrement est déjà terminé : ce qui est arrivé avant est gardé.');
      }
      if (n < state.morceauxRecus) {
        return { recus: state.morceauxRecus, nouveaux: false };
      }
      if (n > state.morceauxRecus) {
        throw new VoiceError(409, 'Un morceau précédent manque : il va être renvoyé.', { attendu: state.morceauxRecus });
      }
      const samples = buffer.length / 2;
      if (state.echantillons + samples > MAX_SECONDS * RATE) {
        throw new VoiceError(413, 'Cet enregistrement atteint 1 h 30, la durée la plus longue : terminez-le, puis commencez-en un autre.');
      }
      await writeAudio(id, state.echantillons, buffer, state.echantillons + samples);
      state.echantillons += samples;
      state.morceauxRecus += 1;
      const before = state.segments.length;
      await cutPassages(state, false);
      await writeState(state);
      return { recus: state.morceauxRecus, nouveaux: state.segments.length > before };
    });
    if (outcome.nouveaux) {
      kick();
    }
    return { recus: outcome.recus };
  }

  async function finish(id) {
    const state = await withLock(id, async () => {
      const current = await mustRead(id);
      if (!current.termine) {
        current.termine = true;
        await fs.truncate(audioFile(id), HEADER_BYTES + current.echantillons * 2);
        await cutPassages(current, true);
        if (current.echantillons > 0) {
          current.etape = 'ecriture';
        } else {
          current.etape = 'vide';
          current.message = MESSAGES.rien;
        }
        await writeState(current);
      }
      return current;
    });
    kick();
    return view(state);
  }

  async function list() {
    let names = [];
    try {
      names = await fs.readdir(root);
    } catch {
      return [];
    }
    const states = (await Promise.all(names.filter((name) => ID_RE.test(name)).map(readState))).filter(Boolean);
    return states
      .sort((a, b) => String(b.creeLe).localeCompare(String(a.creeLe)))
      .map((state) => view(state));
  }

  async function get(id) {
    return view(await mustRead(id), { texte: true });
  }

  async function findByArticle(articleId) {
    if (typeof articleId !== 'string' || !articleId) {
      return null;
    }
    for (const item of await list()) {
      if (item.articleId === articleId) {
        return get(item.id);
      }
    }
    return null;
  }

  async function remove(id) {
    await withLock(id, async () => {
      await mustRead(id);
      await fs.rm(dirOf(id), { recursive: true, force: true });
    });
  }

  /** Relance ce qui a échoué : les passages non écrits, puis la mise en forme. */
  async function retry(id) {
    const state = await withLock(id, async () => {
      const current = await mustRead(id);
      for (const segment of current.segments) {
        if (segment.etat === 'echec') {
          segment.etat = 'attente';
          segment.essais = 0;
          segment.reessayerApres = 0;
        }
      }
      if (current.termine && !current.articleId && (current.etape === 'texte-seul' || current.etape === 'ecriture')) {
        current.etape = 'ecriture';
      }
      current.message = '';
      await writeState(current);
      return current;
    });
    kick();
    return view(state);
  }

  /** Fait un brouillon de son texte tel qu'elle l'a dit, sans mise en forme. */
  async function draftAsIs(id) {
    return withLock(id, async () => {
      const state = await mustRead(id);
      if (state.articleId) {
        return view(state);
      }
      const blocks = plainParagraphs(state);
      if (blocks.length === 0) {
        throw new VoiceError(409, 'Il n’y a pas encore de texte écrit dans cet enregistrement.');
      }
      const site = await store.getSite();
      const slugs = Array.isArray(site.categories) ? site.categories.map((c) => c && c.slug).filter(Boolean) : [];
      const payload = { title: `Mon récit du ${frenchDate(state.creeLe)}`, mood: 'temoignage', blocks, status: 'draft' };
      if (slugs.length > 0) {
        payload.category = slugs[0];
      }
      const article = await store.createArticle(payload);
      state.articleId = article.id;
      state.etape = 'pret';
      state.message = '';
      await writeState(state);
      return view(state);
    });
  }

  /** Le fichier du son, pour le réécouter. */
  async function audio(id) {
    await mustRead(id);
    const file = audioFile(id);
    const stat = await fs.stat(file);
    return { file, size: stat.size };
  }

  // ===== Le travail en arrière-plan =====

  function kick() {
    if (stopped) {
      return;
    }
    pendingKicks += 1;
    setImmediate(() => {
      pendingKicks -= 1;
      work().catch((err) => {
        if (!stopped) {
          logger.error('À voix haute :', err && err.message);
        }
      });
    });
  }

  function kickLater(ms) {
    if (stopped) {
      return;
    }
    const at = now() + ms;
    if (timer && timerAt <= at) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    timerAt = at;
    timer = setTimeout(() => {
      timer = null;
      kick();
    }, ms);
    timer.unref?.();
  }

  async function work() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        let names = [];
        try {
          names = await fs.readdir(root);
        } catch {
          return;
        }
        const states = (await Promise.all(names.filter((name) => ID_RE.test(name)).map(readState)))
          .filter(Boolean)
          .sort((a, b) => String(a.creeLe).localeCompare(String(b.creeLe)));
        for (const state of states) {
          if (stopped) {
            return;
          }
          const keepGoing = await transcribePending(state.id);
          await formatIfReady(state.id);
          if (!keepGoing) {
            break;
          }
        }
      } while (again && !stopped);
    } finally {
      running = false;
    }
  }

  // Écrit les passages en attente d'un enregistrement. Renvoie false si le service est hors
  // d'usage pour l'instant (clé absente ou refusée, limite atteinte, coupure) : inutile d'insister.
  async function transcribePending(id) {
    for (;;) {
      if (stopped) {
        return false;
      }
      const job = await withLock(id, async () => {
        const state = await readState(id);
        if (!state) {
          return null;
        }
        const segment = state.segments.find((s) => s.etat === 'attente' && !(s.reessayerApres > now()));
        if (!segment) {
          return null;
        }
        const pcm = await readPcm(id, segment.debut, segment.fin);
        if (voicedFrames(frameLevels(pcm)) < MIN_VOICED_FRAMES) {
          segment.etat = 'vide';
          await writeState(state);
          return { skip: true };
        }
        const credentials = await readSecret(localDir, 'transcription');
        if (!credentials || !credentials.compte || !credentials.jeton) {
          if (state.message !== MESSAGES.sansCle) {
            state.message = MESSAGES.sansCle;
            await writeState(state);
          }
          return { stop: true };
        }
        segment.etat = 'en-cours';
        await writeState(state);
        const site = await store.getSite().catch(() => ({}));
        const previous = [...state.segments].reverse().find((s) => s.n < segment.n && s.etat === 'fait' && s.texte);
        const context = `Récit ${deNom(site.authorName || 'Anne Princesse')}, qui vit avec l’endométriose.`;
        const invite = `${context} ${previous ? tailOf(previous.texte) : ''}`.trim();
        return { n: segment.n, wav: Buffer.concat([wavHeader(pcm.length), pcm]), invite, context, credentials };
      });
      if (!job) {
        return true;
      }
      if (job.stop) {
        return false;
      }
      if (job.skip) {
        continue;
      }

      let texte = null;
      let failure = null;
      try {
        const raw = await transcribeSpeechPiece({
          wav: job.wav,
          invite: job.invite,
          compte: job.credentials.compte,
          jeton: job.credentials.jeton,
          fetchImpl,
        });
        // Sur un passage peu clair, la transcription recopie parfois la phrase de contexte.
        texte = cleanTranscript(raw.split(job.context).join(' '));
      } catch (err) {
        failure = err instanceof TranscriptionError ? err : new TranscriptionError('reseau', 'Le service qui écrit vos paroles ne répond pas pour l’instant : il sera relancé tout seul.');
      }

      const goOn = await withLock(id, async () => {
        const state = await readState(id);
        if (!state) {
          return false;
        }
        const segment = state.segments.find((s) => s.n === job.n);
        if (!segment) {
          return false;
        }
        if (!failure) {
          segment.etat = texte ? 'fait' : 'vide';
          segment.texte = texte;
          segment.essais = 0;
          delete segment.reessayerApres;
          if (state.message && state.message !== MESSAGES.echec) {
            state.message = '';
          }
          await writeState(state);
          return true;
        }
        segment.essais = (segment.essais || 0) + 1;
        if (failure.genre === 'cle') {
          segment.etat = 'attente';
          state.message = failure.message;
        } else if (failure.genre === 'quota') {
          segment.etat = 'attente';
          segment.reessayerApres = now() + QUOTA_DELAY_MS;
          state.message = failure.message;
          kickLater(QUOTA_DELAY_MS);
        } else if (segment.essais > (failure.genre === 'son' ? 2 : RETRY_DELAYS_MS.length)) {
          segment.etat = 'echec';
          state.message = MESSAGES.echec;
        } else {
          const delay = RETRY_DELAYS_MS[Math.min(segment.essais - 1, RETRY_DELAYS_MS.length - 1)];
          segment.etat = 'attente';
          segment.reessayerApres = now() + delay;
          kickLater(delay);
        }
        await writeState(state);
        return failure.genre === 'son';
      });
      if (!goOn) {
        return false;
      }
    }
  }

  // Quand elle a fini et que chaque passage est écrit : la mise en forme, puis le brouillon.
  async function formatIfReady(id) {
    const job = await withLock(id, async () => {
      const state = await readState(id);
      if (!state || !state.termine || state.etape !== 'ecriture' || state.articleId) {
        return null;
      }
      if (state.segments.some((s) => s.etat !== 'fait' && s.etat !== 'vide')) {
        return null;
      }
      const texte = joinTexts(state);
      if (!texte) {
        state.etape = 'vide';
        state.message = MESSAGES.rien;
        await writeState(state);
        return null;
      }
      state.etape = 'mise-en-forme';
      state.message = '';
      await writeState(state);
      return { texte, minutes: Math.round(state.echantillons / RATE / 60) };
    });
    if (!job) {
      return;
    }

    let created = null;
    let proposal = null;
    let message = '';
    try {
      const [site, secret] = await Promise.all([store.getSite(), readSecret(localDir, 'redaction')]);
      proposal = await proposeArticleFromSpeech({
        transcript: job.texte,
        minutes: job.minutes,
        site,
        apiKey: secret && secret.cle,
        usageFile: path.join(localDir, 'redaction-usage.json'),
        fetchImpl,
      });
      const state = await readState(id);
      if (state) {
        created = await store.createArticle(articleFromProposal(proposal, site, state));
      }
    } catch (err) {
      message = err instanceof RedactionError || err instanceof store.StoreError ? err.message : MESSAGES.miseEnFormeRatee;
    }

    await withLock(id, async () => {
      const state = await readState(id);
      if (!state) {
        return;
      }
      if (created) {
        state.etape = 'pret';
        state.articleId = created.id;
        state.aVerifier = proposal.aVerifier;
        state.coutDollars = Math.round(((state.coutDollars || 0) + proposal.coutDollars) * 1e6) / 1e6;
        state.message = '';
      } else {
        state.etape = 'texte-seul';
        state.message = message || MESSAGES.miseEnFormeRatee;
      }
      await writeState(state);
    });
  }

  /** Au lancement du blog : ce qui était en cours reprend où il en était. */
  async function start() {
    let names = [];
    try {
      names = await fs.readdir(root);
    } catch {
      return;
    }
    for (const name of names.filter((n) => ID_RE.test(n))) {
      await withLock(name, async () => {
        const state = await readState(name);
        if (!state) {
          return;
        }
        let changed = false;
        for (const segment of state.segments || []) {
          if (segment.etat === 'en-cours') {
            segment.etat = 'attente';
            changed = true;
          }
        }
        if (state.etape === 'mise-en-forme') {
          state.etape = 'ecriture';
          changed = true;
        }
        if (changed) {
          await writeState(state);
        }
      });
    }
    kick();
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  /** Pour les essais : attend que plus rien ne soit en cours. */
  async function whenIdle() {
    for (let i = 0; i < 2000 && (running || pendingKicks > 0 || locks.size > 0); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  return { create, addChunk, finish, list, get, findByArticle, remove, retry, draftAsIs, audio, start, stop, kick, whenIdle };
}
