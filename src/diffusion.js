/**
 * Diffusion automatique des annonces sur Instagram (carrousel), depuis cet ordinateur.
 *
 * Instagram API with Instagram Login (documentation « Content Publishing », relue le 28/11/2026) :
 * hôte graph.instagram.com, version v27.0 ; une image = un conteneur (image_url publique,
 * is_carousel_item), puis un conteneur CAROUSEL (children, caption), vérifié (status_code), puis
 * publié (media_publish). Les images doivent être en ligne quand Instagram vient les chercher :
 * on attend donc qu'elles répondent sur le blog publié.
 *
 * Garde-fous : une annonce seulement quand l'article est publié et l'annonce validée (si la
 * relecture est demandée) ; jamais deux fois sur Instagram ; au plus une publication par
 * 20 heures ; jamais un texte d'exemple ; rien de plus vieux que 30 jours. Sans compte relié,
 * mode essai : rien ne part, l'Espace d'écriture montre ce qui serait parti.
 */
import { isAnnouncementReady } from './annonces.js';
import { readSecret, writeSecret } from './secrets-locaux.js';
import { normalizePublicUrl } from './seo.js';

const GRAPH = 'https://graph.instagram.com/v27.0';
const SPACING_MS = 20 * 60 * 60 * 1000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const REFRESH_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const CONTAINER_WAIT_MS = 3000;
const CONTAINER_TRIES = 20;

export class DiffusionError extends Error {}

async function graphRequest(fetchImpl, method, pathAndQuery, token, body) {
  const response = await fetchImpl(`${GRAPH}${pathAndQuery}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60 * 1000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || (payload && payload.error)) {
    const message = payload && payload.error && payload.error.message ? payload.error.message : `réponse ${response.status}`;
    throw new DiffusionError(`Instagram a refusé la demande : ${message}`);
  }
  return payload || {};
}

/**
 * Le compte relié à un jeton : { compteId, pseudo }. Documentation « Get started » : GET /me avec
 * fields=user_id,username. L'autrice n'a ainsi qu'à coller le jeton.
 */
export async function fetchInstagramIdentity(token, fetchImpl = fetch) {
  const payload = await graphRequest(fetchImpl, 'GET', '/me?fields=user_id,username', token);
  const data = Array.isArray(payload.data) ? payload.data[0] || {} : payload;
  const compteId = String(data.user_id || data.id || '');
  if (!/^\d{5,30}$/.test(compteId)) {
    throw new DiffusionError('Instagram ne reconnaît pas ce jeton.');
  }
  return { compteId, pseudo: String(data.username || '') };
}

/** Publie un carrousel ; renvoie { id, url }. */
export async function publishInstagramCarousel({ token, igUserId, imageUrls, caption, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!Array.isArray(imageUrls) || imageUrls.length < 2 || imageUrls.length > 20) {
    throw new DiffusionError('Un carrousel Instagram compte de 2 à 20 images.');
  }
  const children = [];
  for (const imageUrl of imageUrls) {
    const item = await graphRequest(fetchImpl, 'POST', `/${igUserId}/media`, token, {
      image_url: imageUrl,
      is_carousel_item: true,
    });
    children.push(item.id);
  }
  const carousel = await graphRequest(fetchImpl, 'POST', `/${igUserId}/media`, token, {
    media_type: 'CAROUSEL',
    children: children.join(','),
    caption,
  });
  for (let attempt = 0; attempt < CONTAINER_TRIES; attempt += 1) {
    const state = await graphRequest(fetchImpl, 'GET', `/${carousel.id}?fields=status_code`, token);
    if (state.status_code === 'FINISHED') {
      break;
    }
    if (state.status_code === 'ERROR' || state.status_code === 'EXPIRED') {
      throw new DiffusionError('Instagram n’a pas pu préparer le carrousel (images illisibles ?).');
    }
    if (attempt === CONTAINER_TRIES - 1) {
      throw new DiffusionError('Instagram met trop de temps à préparer le carrousel : nouvel essai plus tard.');
    }
    await wait(CONTAINER_WAIT_MS);
  }
  const published = await graphRequest(fetchImpl, 'POST', `/${igUserId}/media_publish`, token, { creation_id: carousel.id });
  let url = '';
  try {
    const details = await graphRequest(fetchImpl, 'GET', `/${published.id}?fields=permalink`, token);
    url = details.permalink || '';
  } catch {
    url = '';
  }
  return { id: published.id, url };
}

/**
 * Prolonge le jeton Instagram (valable 60 jours) une fois qu'il a plus de 30 jours. Documentation
 * « Refresh a long-lived token » : GET /refresh_access_token?grant_type=ig_refresh_token.
 */
export async function refreshInstagramTokenIfOld({ localDir, secret, fetchImpl = fetch, now = Date.now() }) {
  const age = now - (Date.parse(secret.ajouteLe || '') || now);
  if (age < REFRESH_AFTER_MS) {
    return secret;
  }
  const query = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: secret.jeton });
  const response = await fetchImpl(`https://graph.instagram.com/refresh_access_token?${query}`, {
    signal: AbortSignal.timeout(30 * 1000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || !payload.access_token) {
    return secret;
  }
  const renewed = { ...secret, jeton: payload.access_token };
  await writeSecret(localDir, 'instagram', { jeton: renewed.jeton, compteId: renewed.compteId, pseudo: renewed.pseudo || '' });
  return renewed;
}

async function isOnline(fetchImpl, url) {
  try {
    const response = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(15 * 1000) });
    return response.ok;
  } catch {
    return false;
  }
}

/** L'article à annoncer maintenant sur Instagram, ou null. */
export function pickNextInstagramAnnouncement(articles, { review = true, now = Date.now() } = {}) {
  const list = Array.isArray(articles) ? articles : [];
  const lastReal = Math.max(0, ...list.map((a) => {
    const sent = a.annonce && a.annonce.envois && a.annonce.envois.instagram;
    return sent && sent.etat === 'publie' ? Date.parse(sent.date) || 0 : 0;
  }));
  if (now - lastReal < SPACING_MS) {
    return null;
  }
  const candidates = list
    .filter((a) => a.status === 'published' && isAnnouncementReady(a, { review }))
    .filter((a) => {
      const sent = a.annonce.envois && a.annonce.envois.instagram;
      return !sent || sent.etat === 'essai' || sent.etat === 'erreur';
    })
    .filter((a) => now - (Date.parse(a.publishedAt) || 0) <= MAX_AGE_MS)
    .sort((a, b) => (Date.parse(a.publishedAt) || 0) - (Date.parse(b.publishedAt) || 0));
  // Une annonce déjà jouée en essai ne se rejoue pas en essai : elle attend un compte relié.
  return candidates.find((a) => {
    const sent = a.annonce.envois && a.annonce.envois.instagram;
    return !(sent && sent.etat === 'essai');
  }) || candidates[0] || null;
}

/**
 * Un passage de diffusion : choisit au plus une annonce et l'envoie (ou la joue en essai).
 * store : le magasin de données du blog (listArticles, getSite, updateAnnouncement).
 */
export async function runInstagramDiffusion({ store, localDir, fetchImpl = fetch, now = Date.now() }) {
  const site = await store.getSite();
  const reseaux = site.reseaux || {};
  const base = normalizePublicUrl(site.publicUrl);
  if (!base) {
    return { fait: 'rien', raison: 'adresse du blog en ligne inconnue' };
  }
  const articles = await store.listArticles({ status: 'published', now });
  const article = pickNextInstagramAnnouncement(articles, { review: reseaux.relecture !== false, now });
  if (!article) {
    return { fait: 'rien' };
  }
  const visuals = article.annonce.visuels.filter((visual) => visual.role === 'diapositive');
  const imageUrls = visuals.map((visual) => `${base}${visual.url}`);
  let secret = await readSecret(localDir, 'instagram');

  if (!secret || !secret.jeton || !secret.compteId) {
    const sent = article.annonce.envois && article.annonce.envois.instagram;
    if (sent && sent.etat === 'essai') {
      return { fait: 'rien', raison: 'déjà joué en essai' };
    }
    await store.updateAnnouncement(article.id, {
      envoi: {
        reseau: 'instagram',
        resultat: {
          etat: 'essai',
          message: `Mode essai : aucun compte Instagram relié, rien n'est parti. Le carrousel de ${imageUrls.length} images et sa légende auraient été publiés.`,
        },
      },
    });
    return { fait: 'essai', article: article.id };
  }

  for (const imageUrl of imageUrls) {
    if (!(await isOnline(fetchImpl, imageUrl))) {
      return { fait: 'rien', raison: 'images pas encore en ligne' };
    }
  }
  try {
    secret = await refreshInstagramTokenIfOld({ localDir, secret, fetchImpl, now });
    const result = await publishInstagramCarousel({
      token: secret.jeton,
      igUserId: secret.compteId,
      imageUrls,
      caption: article.annonce.textes.instagram,
      fetchImpl,
    });
    await store.updateAnnouncement(article.id, {
      envoi: { reseau: 'instagram', resultat: { etat: 'publie', id: result.id, url: result.url } },
    });
    return { fait: 'publie', article: article.id, url: result.url };
  } catch (err) {
    await store.updateAnnouncement(article.id, {
      envoi: { reseau: 'instagram', resultat: { etat: 'erreur', message: String(err.message || err).slice(0, 300) } },
    });
    return { fait: 'erreur', article: article.id, message: err.message };
  }
}
