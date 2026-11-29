/**
 * Rédaction automatique des annonces, par Claude (API d'Anthropic), et transcription des
 * enregistrements « À voix haute », par Whisper chez Cloudflare (Workers AI).
 *
 * C'est le seul fichier du projet qui nomme ces services : exception à la règle de discrétion R4
 * accordée par William le 28/11/2026 (voir tests/r4-compliance.test.js) ; le 29/11, il a accepté
 * que la transcription y soit ajoutée plutôt que d'ouvrir une deuxième exception. L'Espace d'écriture
 * parle seulement de « texte proposé automatiquement » et de « service qui écrit vos paroles ».
 *
 * À partir de l'article, Claude choisit les idées clés pour le carrousel et rédige les légendes
 * et le texte pour les groupes, sans rien ajouter qui ne soit dans l'article. À partir de ce que
 * l'autrice a raconté, il range et nettoie le texte en brouillon d'article, avec ses mots.
 *
 * Coût suivi dans .local/redaction-usage.json, avec un plafond mensuel. Prix relevés le
 * 28/11/2026 dans la documentation de l'API : Claude Opus 5.5, 4 $ par million de jetons en
 * entrée, 20 $ en sortie (la réflexion du modèle compte en sortie). Transcription : 0,0005 $ par
 * minute de son, gratuite jusqu'à 10 000 « neurones » par jour (environ 3 h 30 de parole),
 * sans conservation du son chez Cloudflare (relevé le 29/11/2026).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { MAX_SLIDES } from './annonces.js';

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';
export const MODEL = 'claude-opus-5-5';
const PRICE_INPUT_PER_MTOK = 4;
const PRICE_OUTPUT_PER_MTOK = 20;
const TIMEOUT_MS = 120 * 1000;
export const DEFAULT_MONTHLY_CAP_DOLLARS = 2;

export class RedactionError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'RedactionError';
    this.statusCode = statusCode;
  }
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['diapositives', 'instagram', 'tiktok', 'groupe'],
  properties: {
    diapositives: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['titre', 'texte'],
        properties: {
          titre: { type: 'string' },
          texte: { type: 'string' },
        },
      },
    },
    instagram: { type: 'string' },
    tiktok: { type: 'string' },
    groupe: { type: 'string' },
  },
};

function blockToText(block) {
  if (!block || typeof block !== 'object') {
    return '';
  }
  switch (block.type) {
    case 'heading':
      return `## ${block.text || ''}`;
    case 'paragraph':
      return block.text || '';
    case 'quote':
      return `« ${block.text || ''} »${block.attribution ? ` — ${block.attribution}` : ''}`;
    case 'callout':
      return `[Encadré] ${block.title ? `${block.title} : ` : ''}${block.text || ''}`;
    case 'list':
      return (Array.isArray(block.items) ? block.items : []).map((item) => `- ${item}`).join('\n');
    default:
      return '';
  }
}

/** « de » élidé devant une voyelle ou un h : « le carnet personnel d’Anne Princesse ». */
function deNom(name) {
  return /^[aeiouyhàâäéèêëîïôöùûüÿæœ]/i.test(name) ? `d’${name}` : `de ${name}`;
}

export function buildPrompt(article, site = {}) {
  const author = site.authorName || 'Anne Princesse';
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const category = categories.find((cat) => cat && cat.slug === article.category);
  const system = [
    `Tu prépares l'annonce d'un article sur les réseaux sociaux. Le blog « ${site.blogTitle || 'Entre deux souffles'} » est le carnet personnel ${deNom(author)}, une femme atteinte d'endométriose : il explique la maladie sans jargon et raconte son vécu.`,
    '',
    'Règles :',
    '1. Fidélité. N’utilise que ce qui est dans l’article : aucun fait, chiffre, conseil médical ou promesse en plus. Reprends au plus près ses propres phrases ; tu peux les raccourcir, jamais en changer le sens.',
    '2. Ton. Le sien : doux, sincère, sans dramatiser, sans injonction ni culpabilisation. Aucun vocabulaire publicitaire (« découvrez », « incroyable », « ne manquez pas »). Au plus un émoji dans tout le texte, ou aucun.',
    `3. Diapositives du carrousel (Instagram, TikTok) : de 4 à ${Math.min(6, MAX_SLIDES)}, une idée clé de l’article par diapositive, dans l’ordre de l’article. Pour chacune, un titre court (6 mots au plus) et un texte de 1 à 3 phrases (220 caractères au plus). Ne fais ni diapositive de titre ni diapositive de fin : elles sont ajoutées à part.`,
    '4. Légende Instagram : 3 à 6 phrases courtes qui donnent envie de lire, puis la phrase « Le carnet complet est à lire via le lien dans la bio. », puis 3 à 5 mots-clés en français précédés de #, dont #endométriose.',
    '5. Légende TikTok : 1 à 3 phrases, puis 3 à 5 mots-clés en français précédés de #, dont #endométriose.',
    '6. Texte pour des groupes Facebook de patientes : à la première personne, comme le message d’une membre du groupe qui partage ce qu’elle a écrit. Quelques phrases sur l’essentiel, puis une question sincère qui ouvre l’échange avec les autres membres. Aucun lien : il est ajouté selon les règles de chaque groupe.',
    '7. Français correct, typographie française (espace avant ; : ! ?, guillemets « »).',
  ].join('\n');

  const body = (Array.isArray(article.blocks) ? article.blocks : []).map(blockToText).filter(Boolean).join('\n\n');
  const user = [
    `Titre : ${article.title || ''}`,
    article.subtitle ? `Sous-titre : ${article.subtitle}` : '',
    article.excerpt ? `Résumé : ${article.excerpt}` : '',
    category ? `Thème : ${category.label}` : '',
    Array.isArray(article.tags) && article.tags.length > 0 ? `Mots-clés de l'article : ${article.tags.join(', ')}` : '',
    '',
    'Article :',
    body,
  ].filter((line) => line !== '').join('\n');

  return { system, user };
}

function monthKey(date = new Date()) {
  return date.toISOString().slice(0, 7);
}

async function readUsage(usageFile) {
  try {
    const data = JSON.parse(await fs.readFile(usageFile, 'utf8'));
    return data && data.mois === monthKey() ? data : { mois: monthKey(), dollars: 0, appels: 0 };
  } catch {
    return { mois: monthKey(), dollars: 0, appels: 0 };
  }
}

async function addUsage(usageFile, dollars) {
  const usage = await readUsage(usageFile);
  usage.dollars = Math.round((usage.dollars + dollars) * 1e6) / 1e6;
  usage.appels += 1;
  await fs.mkdir(path.dirname(usageFile), { recursive: true });
  await fs.writeFile(usageFile, `${JSON.stringify(usage, null, 2)}\n`, 'utf8');
  return usage;
}

export async function monthlyUsage(usageFile) {
  return readUsage(usageFile);
}

function explainHttpError(status, payload, otherwise = 'La proposition automatique a échoué. Vous pouvez écrire l’annonce à la main.') {
  const detail = String((payload && payload.error && payload.error.message) || '').toLowerCase();
  if (status === 401 || status === 403) {
    return 'La clé de rédaction est refusée : vérifiez-la dans « Mon blog & Paramètres ».';
  }
  if (detail.includes('credit') || detail.includes('billing')) {
    return 'Le crédit du compte de rédaction est épuisé : il faut le recharger.';
  }
  if (status === 429) {
    return 'Le service de rédaction est très demandé : réessayez dans une minute.';
  }
  if (status >= 500) {
    return 'Le service de rédaction ne répond pas pour l’instant : réessayez un peu plus tard.';
  }
  return otherwise;
}

/**
 * Demande la proposition d'annonce. Renvoie { diapositives, instagram, tiktok, groupe, coutDollars }
 * ou lève une RedactionError au message lisible.
 */
export async function proposeAnnouncement({
  article,
  site,
  apiKey,
  usageFile,
  capDollars = DEFAULT_MONTHLY_CAP_DOLLARS,
  fetchImpl = fetch,
}) {
  if (!apiKey) {
    throw new RedactionError(409, 'Aucune clé de rédaction n’est enregistrée sur cet ordinateur : ajoutez-la dans « Mon blog & Paramètres ».');
  }
  const usage = await readUsage(usageFile);
  if (usage.dollars >= capDollars) {
    throw new RedactionError(429, 'Le plafond mensuel de la rédaction automatique est atteint : écrivez l’annonce à la main, ou attendez le mois prochain.');
  }

  const { system, user } = buildPrompt(article, site);
  let response;
  try {
    response = await fetchImpl(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 8000,
        system,
        messages: [{ role: 'user', content: user }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: OUTPUT_SCHEMA },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new RedactionError(502, 'Le service de rédaction est injoignable : la connexion à internet est-elle active ?');
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new RedactionError(502, explainHttpError(response.status, payload));
  }

  const inputTokens = Number(payload && payload.usage && payload.usage.input_tokens) || 0;
  const outputTokens = Number(payload && payload.usage && payload.usage.output_tokens) || 0;
  const coutDollars = (inputTokens * PRICE_INPUT_PER_MTOK + outputTokens * PRICE_OUTPUT_PER_MTOK) / 1e6;
  await addUsage(usageFile, coutDollars);

  if (payload.stop_reason === 'refusal') {
    throw new RedactionError(422, 'Le service de rédaction n’a pas voulu traiter ce texte : écrivez l’annonce à la main.');
  }
  if (payload.stop_reason === 'max_tokens') {
    throw new RedactionError(502, 'La proposition a été coupée en route : réessayez.');
  }
  const text = (Array.isArray(payload.content) ? payload.content : [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text)
    .join('');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RedactionError(502, 'La proposition reçue est illisible : réessayez.');
  }
  if (!parsed || !Array.isArray(parsed.diapositives) || typeof parsed.instagram !== 'string') {
    throw new RedactionError(502, 'La proposition reçue est incomplète : réessayez.');
  }
  return {
    diapositives: parsed.diapositives.slice(0, MAX_SLIDES),
    instagram: parsed.instagram,
    tiktok: typeof parsed.tiktok === 'string' ? parsed.tiktok : '',
    groupe: typeof parsed.groupe === 'string' ? parsed.groupe : '',
    coutDollars,
  };
}

// ===== « À voix haute » : transcription des enregistrements (Whisper chez Cloudflare) =====

export const TRANSCRIPTION_MODEL = '@cf/openai/whisper-large-v3-turbo';
const TRANSCRIPTION_TIMEOUT_MS = 90 * 1000;

/** Adresse du service de transcription d'un compte Cloudflare. */
export function transcriptionUrl(compte) {
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(compte)}/ai/run/${TRANSCRIPTION_MODEL}`;
}

/**
 * Erreur lisible de la transcription. « genre » dit quoi faire ensuite : « cle » (refusée :
 * attendre une nouvelle clé), « quota » (limite du jour ou service saturé : réessayer plus tard),
 * « reseau » (injoignable ou panne passagère : réessayer bientôt), « son » (passage refusé).
 */
export class TranscriptionError extends Error {
  constructor(genre, message) {
    super(message);
    this.name = 'TranscriptionError';
    this.genre = genre;
  }
}

function describeTranscriptionFailure(status, payload) {
  const errors = payload && Array.isArray(payload.errors) ? payload.errors : [];
  const detail = errors.map((e) => `${e && e.code} ${e && e.message}`).join(' ').toLowerCase();
  if (status === 401 || status === 403 || /authenticat|unauthori|forbidden|invalid api token|\b10000\b/.test(detail)) {
    return new TranscriptionError('cle', 'La clé du service qui écrit vos paroles est refusée : il faut la vérifier dans « Mon blog & Paramètres ».');
  }
  if (status === 429 || /neuron|allocation|rate limit|capacity|too many/.test(detail)) {
    return new TranscriptionError('quota', 'Le service qui écrit vos paroles a atteint sa limite pour l’instant : l’écriture reprendra toute seule un peu plus tard.');
  }
  if (status >= 500 || status === 408) {
    return new TranscriptionError('reseau', 'Le service qui écrit vos paroles ne répond pas pour l’instant : il sera relancé tout seul.');
  }
  return new TranscriptionError('son', 'Ce passage de l’enregistrement n’a pas pu être écrit.');
}

/**
 * Écrit en texte un passage de l'enregistrement (un son WAV de quelques dizaines de secondes).
 * « invite » : les derniers mots du passage précédent, pour la continuité et le vocabulaire.
 * « essai » : simple vérification de la clé (un instant de silence, sans filtre).
 */
export async function transcribeSpeechPiece({ wav, invite = '', compte, jeton, fetchImpl = fetch, essai = false }) {
  if (!compte || !jeton) {
    throw new TranscriptionError('cle', 'Le service qui écrit vos paroles n’est pas encore réglé dans « Mon blog & Paramètres ».');
  }
  const body = { audio: Buffer.from(wav).toString('base64'), task: 'transcribe', language: 'fr' };
  if (!essai) {
    body.vad_filter = true;
    if (invite) {
      body.initial_prompt = invite;
    }
  }
  let response;
  try {
    response = await fetchImpl(transcriptionUrl(compte), {
      method: 'POST',
      headers: { authorization: `Bearer ${jeton}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS),
    });
  } catch {
    throw new TranscriptionError('reseau', 'Le service qui écrit vos paroles est injoignable : la connexion à internet est-elle active ?');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.success === false) {
    throw describeTranscriptionFailure(response.status, payload);
  }
  const text = payload.result && typeof payload.result.text === 'string' ? payload.result.text : '';
  return text.trim();
}

// ===== « À voix haute » : mise en forme de ce qu'elle a raconté, en brouillon d'article =====

const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const SPEECH_TIMEOUT_MS = 10 * 60 * 1000;
export const SPEECH_MOODS = Object.freeze(['temoignage', 'vulgarisation', 'journal', 'espoir']);

function speechSchema(themeSlugs) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['titre', 'sous_titre', 'resume', 'theme', 'ton', 'mots_cles', 'blocs', 'a_verifier'],
    properties: {
      titre: { type: 'string' },
      sous_titre: { type: 'string' },
      resume: { type: 'string' },
      theme: themeSlugs.length > 0 ? { type: 'string', enum: themeSlugs } : { type: 'string' },
      ton: { type: 'string', enum: [...SPEECH_MOODS] },
      mots_cles: { type: 'array', items: { type: 'string' } },
      blocs: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'texte', 'elements'],
          properties: {
            type: { type: 'string', enum: ['intertitre', 'paragraphe', 'citation', 'liste'] },
            texte: { type: 'string' },
            elements: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      a_verifier: { type: 'array', items: { type: 'string' } },
    },
  };
}

export function buildSpeechPrompt(transcript, site = {}, minutes = 0) {
  const author = site.authorName || 'Anne Princesse';
  const categories = Array.isArray(site.categories) ? site.categories.filter((c) => c && c.slug) : [];
  const themes = categories.map((c) => `« ${c.slug} » (${c.label || c.slug})`).join(', ');
  const system = [
    `Tu aides ${author} à faire un article de ce qu’elle a raconté à voix haute. Son blog « ${site.blogTitle || 'Entre deux souffles'} » est le carnet personnel d’une femme atteinte d’endométriose : il explique la maladie sans jargon et raconte son vécu. Tu reçois la transcription automatique de sa parole, avec ses hésitations, ses redites, des phrases inachevées et parfois des mots mal entendus. Elle relira et corrigera tout avant de publier.`,
    '',
    'Ton rôle : mettre en ordre et au propre, pas réécrire.',
    '',
    'Règles :',
    '1. Fidélité. N’utilise que ce qu’elle a dit : aucun fait, chiffre, conseil médical, souvenir ou émotion en plus. Ne change jamais le sens. Ne rends pas son propos plus positif, plus dramatique ou plus général qu’il ne l’est.',
    '2. Sa voix. Écris à la première personne, avec ses mots, ses images et ses tournures, même familières. Retire seulement les hésitations, les tics de langage, les redites, les faux départs et ce qu’elle a corrigé elle-même en parlant. Garde ses phrases fortes telles qu’elle les a dites.',
    '3. Ordre. Regroupe ce qui va ensemble et garde son fil quand il est clair. Des paragraphes courts. Des intertitres seulement s’ils aident à suivre (de 3 à 6 pour un long récit, aucun pour un court), avec ses mots.',
    '4. Longueur. Un article, pas un résumé : garde l’essentiel de ce qu’elle a dit. N’enlève que ce qui se répète ou s’éloigne vraiment du sujet.',
    '5. Citations. Au plus deux de ses phrases les plus fortes, recopiées mot pour mot, en bloc « citation ».',
    '6. Listes. Seulement si elle énumère elle-même : bloc « liste » avec ses éléments, « texte » vide.',
    '7. Mots douteux. Si un mot semble mal entendu (surtout un nom de médicament, d’examen, de médecin ou de lieu), garde la forme la plus probable et signale-le dans « a_verifier » en citant le passage. N’invente aucun nom propre. Ignore les mentions parasites de la transcription (« sous-titres réalisés par… », « merci d’avoir regardé »).',
    '8. Titre, sous-titre, résumé. Un titre court tiré de ses mots ; un sous-titre seulement s’il apporte quelque chose, sinon vide ; un résumé de 1 à 2 phrases pour la liste des articles, dans son ton.',
    `9. Thème : ${themes ? `le plus proche parmi ${themes}` : 'laisse vide'}. Ton : « temoignage », « vulgarisation », « journal » ou « espoir ». Mots-clés : de 3 à 6, en français, en minuscules.`,
    '10. Français correct, typographie française (espace avant ; : ! ?, guillemets « »). Aucun vocabulaire publicitaire, aucun émoji. Dans les blocs qui ne sont pas des listes, « elements » reste vide.',
  ].join('\n');
  const user = [
    `Transcription de ce qu’elle a raconté${minutes > 0 ? ` (environ ${minutes} minute${minutes > 1 ? 's' : ''})` : ''} :`,
    '',
    transcript,
  ].join('\n');
  return { system, user, schema: speechSchema(categories.map((c) => c.slug)) };
}

/**
 * Lit une réponse envoyée en flux : texte, raison de l'arrêt, jetons. Si le service passe la main
 * à un autre modèle en cours de route (bloc « fallback »), le début reste et la suite continue :
 * le texte complet est la suite des blocs de texte, et on garde à part ce qui suit le dernier relais.
 */
export async function readMessageStream(body) {
  const decoder = new TextDecoder();
  const blocks = new Map();
  const state = { stopReason: null, inputTokens: 0, outputTokens: 0, iterations: null, error: null };
  let buffer = '';
  const handle = (raw) => {
    const data = raw
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) {
      return;
    }
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event.type === 'message_start') {
      const usage = (event.message && event.message.usage) || {};
      state.inputTokens = Number(usage.input_tokens) || 0;
    } else if (event.type === 'content_block_start') {
      const block = event.content_block || {};
      blocks.set(event.index, { type: block.type, text: typeof block.text === 'string' ? block.text : '' });
    } else if (event.type === 'content_block_delta') {
      const block = blocks.get(event.index);
      if (block && event.delta && event.delta.type === 'text_delta') {
        block.text += event.delta.text || '';
      }
    } else if (event.type === 'message_delta') {
      if (event.delta && event.delta.stop_reason) {
        state.stopReason = event.delta.stop_reason;
      }
      const usage = event.usage || {};
      if (Number(usage.output_tokens) > 0) {
        state.outputTokens = Number(usage.output_tokens);
      }
      if (Number(usage.input_tokens) > 0) {
        state.inputTokens = Number(usage.input_tokens);
      }
      if (Array.isArray(usage.iterations)) {
        state.iterations = usage.iterations;
      }
    } else if (event.type === 'error') {
      state.error = event.error || { message: 'erreur' };
    }
  };
  for await (const chunk of body) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let cut = buffer.indexOf('\n\n');
    while (cut !== -1) {
      handle(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
      cut = buffer.indexOf('\n\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    handle(buffer);
  }
  const ordered = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block);
  const lastFallback = ordered.map((block) => block.type).lastIndexOf('fallback');
  const textOf = (list) => list.filter((block) => block.type === 'text').map((block) => block.text).join('');
  return {
    ...state,
    text: textOf(ordered),
    textAfterFallback: lastFallback >= 0 ? textOf(ordered.slice(lastFallback + 1)) : null,
  };
}

function streamCost(stream) {
  const priced = (input, output) => ((Number(input) || 0) * PRICE_INPUT_PER_MTOK + (Number(output) || 0) * PRICE_OUTPUT_PER_MTOK) / 1e6;
  if (Array.isArray(stream.iterations) && stream.iterations.length > 0) {
    return stream.iterations.reduce((sum, it) => sum + priced(it && it.input_tokens, it && it.output_tokens), 0);
  }
  return priced(stream.inputTokens, stream.outputTokens);
}

/**
 * Fait un brouillon d'article de ce que l'autrice a raconté. Renvoie { titre, sousTitre, resume,
 * theme, ton, motsCles, blocs, aVerifier, coutDollars } ou lève une RedactionError lisible.
 * La réponse arrive en flux : une longue mise en forme ne bute sur aucun délai d'attente.
 */
export async function proposeArticleFromSpeech({
  transcript,
  minutes = 0,
  site = {},
  apiKey,
  usageFile,
  capDollars = DEFAULT_MONTHLY_CAP_DOLLARS,
  fetchImpl = fetch,
}) {
  if (!apiKey) {
    throw new RedactionError(409, 'Aucune clé de rédaction n’est enregistrée sur cet ordinateur : la mise en forme automatique attend (« Mon blog & Paramètres »).');
  }
  const usage = await readUsage(usageFile);
  if (usage.dollars >= capDollars) {
    throw new RedactionError(429, 'Le plafond mensuel de la rédaction automatique est atteint : la mise en forme attendra le mois prochain, ou faites-en un brouillon tel quel.');
  }

  const { system, user, schema } = buildSpeechPrompt(transcript, site, minutes);
  const send = (withFallback) => {
    const headers = {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': API_VERSION,
    };
    const request = {
      model: MODEL,
      max_tokens: 32000,
      stream: true,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
    };
    if (withFallback) {
      // Si le modèle refuse le texte (très rare), le service passe la main à un autre modèle.
      headers['anthropic-beta'] = SERVER_FALLBACK_BETA;
      request.fallbacks = 'default';
    }
    return fetchImpl(API_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
    });
  };

  let response;
  try {
    response = await send(true);
    if (response.status === 400) {
      const payload = await response.clone().json().catch(() => null);
      const detail = String((payload && payload.error && payload.error.message) || '');
      if (/fallback/i.test(detail)) {
        response = await send(false);
      }
    }
  } catch {
    throw new RedactionError(502, 'Le service de rédaction est injoignable : la connexion à internet est-elle active ?');
  }
  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => null);
    throw new RedactionError(502, explainHttpError(response.status, payload, 'La mise en forme automatique a échoué : réessayez, ou faites-en un brouillon tel quel.'));
  }

  let stream;
  try {
    stream = await readMessageStream(response.body);
  } catch {
    throw new RedactionError(502, 'La mise en forme a été coupée en route : réessayez.');
  }
  const coutDollars = streamCost(stream);
  await addUsage(usageFile, coutDollars);

  if (stream.error) {
    throw new RedactionError(502, 'Le service de rédaction a rencontré un problème : réessayez un peu plus tard.');
  }
  if (stream.stopReason === 'refusal') {
    throw new RedactionError(422, 'Le service de rédaction n’a pas voulu traiter ce texte : faites-en un brouillon tel quel.');
  }
  if (stream.stopReason === 'max_tokens') {
    throw new RedactionError(502, 'La mise en forme a été coupée en route : réessayez.');
  }
  let parsed = null;
  for (const candidate of [stream.text, stream.textAfterFallback]) {
    if (!candidate) {
      continue;
    }
    try {
      parsed = JSON.parse(candidate);
      break;
    } catch {
      // essai suivant
    }
  }
  if (!parsed || typeof parsed.titre !== 'string' || !Array.isArray(parsed.blocs)) {
    throw new RedactionError(502, 'La mise en forme reçue est illisible : réessayez.');
  }
  const strings = (list) => (Array.isArray(list) ? list : [])
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim());
  return {
    titre: parsed.titre.trim(),
    sousTitre: typeof parsed.sous_titre === 'string' ? parsed.sous_titre.trim() : '',
    resume: typeof parsed.resume === 'string' ? parsed.resume.trim() : '',
    theme: typeof parsed.theme === 'string' ? parsed.theme : '',
    ton: SPEECH_MOODS.includes(parsed.ton) ? parsed.ton : 'temoignage',
    motsCles: strings(parsed.mots_cles).slice(0, 6),
    blocs: parsed.blocs
      .filter((block) => block && typeof block === 'object')
      .map((block) => ({
        type: String(block.type || 'paragraphe'),
        texte: typeof block.texte === 'string' ? block.texte.trim() : '',
        elements: strings(block.elements),
      })),
    aVerifier: strings(parsed.a_verifier).slice(0, 20),
    coutDollars,
  };
}
