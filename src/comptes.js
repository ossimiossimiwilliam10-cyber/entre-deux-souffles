/**
 * Les comptes du carnet sur les réseaux : l'autrice saisit une adresse ou un pseudo, le blog
 * garde l'adresse complète de la page publique. Elles s'affichent dans le pied de page
 * (« Suivre le carnet ») et désignent où partent les annonces.
 *
 * Aucun secret ici : les jetons de connexion aux réseaux vivent hors du dépôt (dossier .local/ de
 * l'ordinateur, ou secrets du dépôt pour la publication en ligne).
 */
import { normalizeGroups } from './annonces.js';
export const NETWORKS = Object.freeze([
  { key: 'facebook', label: 'Facebook' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'tiktok', label: 'TikTok' },
]);

const RULES = {
  facebook: {
    hosts: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com', 'www.fb.com'],
    handle: /^[A-Za-z0-9.]{5,80}$/,
    build: (handle) => `https://www.facebook.com/${handle}`,
  },
  instagram: {
    hosts: ['instagram.com', 'www.instagram.com'],
    handle: /^[A-Za-z0-9._]{1,30}$/,
    build: (handle) => `https://www.instagram.com/${handle}/`,
  },
  tiktok: {
    hosts: ['tiktok.com', 'www.tiktok.com'],
    handle: /^[A-Za-z0-9._]{2,24}$/,
    build: (handle) => `https://www.tiktok.com/@${handle}`,
  },
};

/**
 * Adresse publique d'un compte, à partir d'une adresse complète ou d'un pseudo (« @carnet »).
 * Renvoie '' pour une saisie vide, null pour une saisie qui ne correspond pas au réseau.
 */
export function normalizeAccountUrl(network, raw) {
  const rule = RULES[network];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!rule) {
    return null;
  }
  if (!value) {
    return '';
  }
  let handle = '';
  if (/^https?:\/\//i.test(value)) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    if (!rule.hosts.includes(parsed.hostname.toLowerCase())) {
      return null;
    }
    if (network === 'facebook' && parsed.pathname === '/profile.php') {
      const id = parsed.searchParams.get('id') || '';
      return /^\d{5,25}$/.test(id) ? `https://www.facebook.com/profile.php?id=${id}` : null;
    }
    handle = parsed.pathname.split('/').filter(Boolean)[0] || '';
  } else {
    handle = value;
  }
  handle = handle.replace(/^@/, '');
  return rule.handle.test(handle) ? rule.build(handle) : null;
}

/** Réglages des réseaux, propres et complets ; lève une erreur lisible sur une mauvaise adresse. */
export function normalizeSocialSettings(raw, current = {}, makeError = (message) => new Error(message)) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const base = current && typeof current === 'object' ? current : {};
  const out = {};
  for (const { key, label } of NETWORKS) {
    const incoming = source[key] && typeof source[key] === 'object' ? source[key] : {};
    const previous = base[key] && typeof base[key] === 'object' ? base[key] : {};
    let adresse = previous.adresse || '';
    if (incoming.adresse !== undefined) {
      const normalized = normalizeAccountUrl(key, String(incoming.adresse));
      if (normalized === null) {
        throw makeError(`L'adresse du compte ${label} n'est pas reconnue. Collez l'adresse de la page ou le pseudo (par exemple @mon.carnet).`);
      }
      adresse = normalized;
    }
    const actif = incoming.actif !== undefined ? Boolean(incoming.actif) : Boolean(previous.actif);
    out[key] = { adresse, actif: Boolean(adresse) && actif };
  }
  out.relecture = source.relecture !== undefined ? Boolean(source.relecture) : base.relecture !== false;
  // Groupes Facebook choisis par l'autrice : partage assisté (voir annonces.js).
  out.groupes = source.groupes !== undefined
    ? normalizeGroups(source.groupes, makeError)
    : (Array.isArray(base.groupes) ? base.groupes : []);
  return out;
}

/** Les comptes renseignés, dans l'ordre d'affichage. */
export function listedAccounts(social) {
  return NETWORKS
    .map(({ key, label }) => ({ key, label, url: social && social[key] ? social[key].adresse : '' }))
    .filter((account) => account.url);
}
