/**
 * Rédaction automatique des annonces, par Claude (API d'Anthropic).
 *
 * C'est le seul fichier du projet qui nomme le service : exception à la règle de discrétion R4
 * accordée par William le 28/11/2026 (voir tests/r4-compliance.test.js). L'Espace d'écriture parle
 * seulement de « texte proposé automatiquement », que l'autrice relit avant tout envoi.
 *
 * À partir de l'article, Claude choisit les idées clés pour le carrousel et rédige les légendes
 * et le texte pour les groupes, sans rien ajouter qui ne soit dans l'article.
 *
 * Coût suivi dans .local/redaction-usage.json, avec un plafond mensuel. Prix relevés le
 * 28/11/2026 dans la documentation de l'API : Claude Opus 5.5, 4 $ par million de jetons en
 * entrée, 20 $ en sortie (la réflexion du modèle compte en sortie).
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

function explainHttpError(status, payload) {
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
  return 'La proposition automatique a échoué. Vous pouvez écrire l’annonce à la main.';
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
