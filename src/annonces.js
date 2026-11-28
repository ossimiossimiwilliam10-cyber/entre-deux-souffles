/**
 * Les annonces des articles sur les réseaux.
 *
 * Pour chaque article, l'annonce rassemble ce que l'autrice a relu et validé : les diapositives
 * du carrousel (Instagram, TikTok), les légendes, le texte pour les groupes Facebook, et les
 * images tirées des diapositives. Instagram reçoit l'annonce tout seul ; TikTok et les groupes
 * Facebook se partagent à la main, l'Espace d'écriture préparant tout (les groupes n'acceptent plus
 * aucune publication automatique depuis avril 2024).
 *
 * Contre le spam : jamais deux fois le même article sur un réseau, au plus un partage par groupe
 * sur la période choisie pour ce groupe, et jamais un texte d'exemple.
 */
import { isSeededSampleArticle } from './samples.js';

export const MAX_SLIDES = 8;
const LIMITS = { titre: 90, texte: 420, instagram: 2200, tiktok: 2200, groupe: 3000, nom: 120, notes: 600 };
const GROUP_HOSTS = ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.com', 'www.fb.com'];
const LINK_RULES = new Set(['oui', 'non', 'commentaire']);
const MAX_GROUPS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function clean(value, max) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : '';
}

/** Adresse d'un groupe Facebook, ou null si ce n'en est pas une. */
export function normalizeGroupUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!/^https?:\/\//i.test(value)) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (!GROUP_HOSTS.includes(parsed.hostname.toLowerCase())) {
    return null;
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'groups' || !parts[1] || !/^[A-Za-z0-9._-]{2,100}$/.test(parts[1])) {
    return null;
  }
  return `https://www.facebook.com/groups/${parts[1]}/`;
}

/** Les groupes choisis, propres ; makeError fabrique l'erreur lisible à renvoyer. */
export function normalizeGroups(raw, makeError = (message) => new Error(message)) {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw makeError('La liste des groupes n’a pas le bon format.');
  }
  if (raw.length > MAX_GROUPS) {
    throw makeError(`Au plus ${MAX_GROUPS} groupes.`);
  }
  const seen = new Set();
  return raw.map((group, index) => {
    const source = group && typeof group === 'object' ? group : {};
    const nom = clean(source.nom, LIMITS.nom);
    const adresse = normalizeGroupUrl(source.adresse);
    if (!nom) {
      throw makeError(`Donnez un nom au groupe n° ${index + 1}.`);
    }
    if (!adresse) {
      throw makeError(`L'adresse du groupe « ${nom} » n'est pas celle d'un groupe Facebook (elle commence par https://www.facebook.com/groups/).`);
    }
    if (seen.has(adresse)) {
      throw makeError(`Le groupe « ${nom} » figure deux fois.`);
    }
    seen.add(adresse);
    const intervalle = Number(source.intervalleJours);
    return {
      id: clean(source.id, 60) || `groupe-${adresse.split('/').filter(Boolean).pop()}`.toLowerCase(),
      nom,
      adresse,
      liens: LINK_RULES.has(source.liens) ? source.liens : 'oui',
      notes: clean(source.notes, LIMITS.notes),
      intervalleJours: Number.isInteger(intervalle) && intervalle >= 1 && intervalle <= 365 ? intervalle : 30,
    };
  });
}

function normalizeSlides(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((slide) => ({
      titre: clean(slide && slide.titre, LIMITS.titre),
      texte: clean(slide && slide.texte, LIMITS.texte),
    }))
    .filter((slide) => slide.titre || slide.texte)
    .slice(0, MAX_SLIDES);
}

function normalizeVisuals(raw, articleId) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const prefix = `/uploads/annonces/${articleId}/`;
  return raw
    .filter((visual) => visual && typeof visual.url === 'string' && visual.url.startsWith(prefix)
      && /^[a-z0-9-]+\.jpg$/.test(visual.url.slice(prefix.length)))
    .map((visual) => ({
      role: visual.role === 'apercu' ? 'apercu' : 'diapositive',
      url: visual.url,
      largeur: Number(visual.largeur) || 0,
      hauteur: Number(visual.hauteur) || 0,
    }))
    .slice(0, MAX_SLIDES + 1);
}

/**
 * L'annonce après une modification. Changer un texte ou une diapositive retire la validation :
 * l'autrice revalide ce qu'elle a changé. « valider: true » valide l'état obtenu.
 */
export function applyAnnouncementPatch(article, patch = {}, now = new Date()) {
  const current = article && article.annonce && typeof article.annonce === 'object' ? article.annonce : {};
  const next = {
    active: current.active !== undefined ? Boolean(current.active) : !isSeededSampleArticle(article),
    diapositives: normalizeSlides(current.diapositives),
    textes: {
      instagram: clean(current.textes && current.textes.instagram, LIMITS.instagram),
      tiktok: clean(current.textes && current.textes.tiktok, LIMITS.tiktok),
      groupe: clean(current.textes && current.textes.groupe, LIMITS.groupe),
    },
    visuels: normalizeVisuals(current.visuels, article.id),
    valideeLe: current.valideeLe || null,
    proposeeLe: current.proposeeLe || null,
    envois: current.envois && typeof current.envois === 'object' ? { ...current.envois } : {},
    partages: Array.isArray(current.partages) ? current.partages.slice(-200) : [],
  };

  let contentChanged = false;
  if (patch.active !== undefined) {
    next.active = Boolean(patch.active) && !isSeededSampleArticle(article);
  }
  if (patch.diapositives !== undefined) {
    next.diapositives = normalizeSlides(patch.diapositives);
    contentChanged = true;
  }
  if (patch.textes && typeof patch.textes === 'object') {
    for (const key of ['instagram', 'tiktok', 'groupe']) {
      if (patch.textes[key] !== undefined) {
        next.textes[key] = clean(patch.textes[key], LIMITS[key]);
        contentChanged = true;
      }
    }
  }
  if (patch.visuels !== undefined) {
    next.visuels = normalizeVisuals(patch.visuels, article.id);
  }
  if (patch.proposeeLe) {
    next.proposeeLe = now.toISOString();
  }
  if (contentChanged) {
    next.valideeLe = null;
  }
  if (patch.valider === true) {
    next.valideeLe = now.toISOString();
  }
  return next;
}

/** Une annonce prête : validée (si la relecture est demandée), avec ses images. */
export function isAnnouncementReady(article, { review = true } = {}) {
  const annonce = article && article.annonce;
  if (!annonce || !annonce.active || isSeededSampleArticle(article)) {
    return false;
  }
  if (review && !annonce.valideeLe) {
    return false;
  }
  const slides = (annonce.visuels || []).filter((visual) => visual.role === 'diapositive');
  return slides.length > 0 && Boolean(annonce.textes && annonce.textes.instagram);
}

/** Dernier partage dans un groupe, tous articles confondus. */
export function lastShareInGroup(articles, groupId) {
  let last = 0;
  for (const article of Array.isArray(articles) ? articles : []) {
    for (const share of (article.annonce && article.annonce.partages) || []) {
      if (share && share.cible === groupId) {
        last = Math.max(last, Date.parse(share.date) || 0);
      }
    }
  }
  return last;
}

/** Où partager cet article dans les groupes, et à partir de quand pour les autres. */
export function groupShareStatus(article, groups, articles, now = Date.now()) {
  return (Array.isArray(groups) ? groups : []).map((group) => {
    const alreadyHere = ((article.annonce && article.annonce.partages) || []).some((share) => share.cible === group.id);
    const last = lastShareInGroup(articles, group.id);
    const nextAllowed = last ? last + group.intervalleJours * DAY_MS : 0;
    return {
      groupe: group,
      dejaPartage: alreadyHere,
      possible: !alreadyHere && nextAllowed <= now,
      prochainPartage: nextAllowed > now ? new Date(nextAllowed).toISOString() : null,
    };
  });
}
