/**
 * Accès de l'Espace d'écriture aux annonces et aux clés de cet ordinateur.
 *
 * Toutes ces adresses passent par les garde-fous de routes.js (session ouverte, demande venue
 * d'une page du blog). Les clés se déposent ou s'effacent ; elles ne sont jamais renvoyées.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { groupShareStatus } from './annonces.js';
import { fetchInstagramIdentity } from './diffusion.js';
import { isSeededSampleArticle } from './samples.js';
import { absoluteUrl } from './seo.js';
import { DEFAULT_MONTHLY_CAP_DOLLARS, monthlyUsage, proposeAnnouncement, RedactionError } from './redaction.js';
import { deleteSecret, looksLikeToken, readSecret, secretsStatus, writeSecret } from './secrets-locaux.js';
import * as store from './store.js';

const MAX_VISUAL_BYTES = 3 * 1024 * 1024;
const ARTICLE_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const VISUAL_NAME_RE = /^[a-z0-9-]{1,40}$/;

function isJpeg(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

async function loadArticle(id) {
  if (!ARTICLE_ID_RE.test(id)) {
    throw new store.StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
  }
  const article = await store.getArticleById(id);
  if (!article) {
    throw new store.StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
  }
  return article;
}

async function describeAnnouncement(article, config) {
  const [site, articles] = await Promise.all([store.getSite(), store.listArticles()]);
  const groups = site.reseaux && Array.isArray(site.reseaux.groupes) ? site.reseaux.groupes : [];
  const effective = articles.find((a) => a.id === article.id) || article;
  return {
    annonce: article.annonce || null,
    groupes: groupShareStatus(article, groups, articles),
    exemple: isSeededSampleArticle(article),
    publie: effective.status === 'published',
    adresseArticle: absoluteUrl(site.publicUrl, `/articles/${article.slug}`),
    instagramRelie: Boolean((await secretsStatus(config.localDir)).instagram.presente),
  };
}

/**
 * Traite les adresses des annonces et des clés. Renvoie true si la demande a été traitée.
 * helpers : { sendJson, readJsonBody, readRawBuffer } de routes.js.
 */
export async function handleAnnouncementApi({ req, res, pathname, method, url, config, helpers, contentSync, fetchImpl }) {
  const fetchFn = fetchImpl || fetch;
  const { sendJson, readJsonBody, readRawBuffer } = helpers;

  if (pathname === '/api/admin/cles' && (method === 'GET' || method === 'HEAD')) {
    const usage = await monthlyUsage(path.join(config.localDir, 'redaction-usage.json'));
    sendJson(req, res, 200, {
      cles: await secretsStatus(config.localDir),
      redaction: { mois: usage.mois, dollars: usage.dollars, appels: usage.appels, plafondDollars: DEFAULT_MONTHLY_CAP_DOLLARS },
    });
    return true;
  }

  const keyMatch = /^\/api\/admin\/cles\/(redaction|instagram)$/.exec(pathname);
  if (keyMatch) {
    const name = keyMatch[1];
    if (method === 'DELETE') {
      await deleteSecret(config.localDir, name);
      sendJson(req, res, 200, { cles: await secretsStatus(config.localDir) });
      return true;
    }
    if (method === 'PUT') {
      const body = await readJsonBody(req, 16 * 1024);
      if (name === 'redaction') {
        const cle = typeof body.cle === 'string' ? body.cle.trim() : '';
        if (!looksLikeToken(cle)) {
          throw new store.StoreError(400, 'Cette clé ne ressemble pas à une clé de rédaction : collez-la entière, sans espace.');
        }
        await writeSecret(config.localDir, 'redaction', { cle });
      } else {
        const jeton = typeof body.jeton === 'string' ? body.jeton.trim() : '';
        let compteId = typeof body.compteId === 'string' ? body.compteId.trim() : '';
        let pseudo = typeof body.pseudo === 'string' ? body.pseudo.trim().replace(/^@/, '').slice(0, 30) : '';
        if (!looksLikeToken(jeton, { min: 40, max: 1000 })) {
          throw new store.StoreError(400, 'Ce jeton ne ressemble pas à un jeton Instagram : copiez-le entier, sans espace.');
        }
        if (!compteId) {
          // Le plus simple pour l'autrice : seul le jeton est collé, Instagram dit de quel compte il s'agit.
          try {
            const identity = await fetchInstagramIdentity(jeton, fetchFn);
            compteId = identity.compteId;
            pseudo = pseudo || identity.pseudo;
          } catch {
            throw new store.StoreError(400, 'Instagram ne reconnaît pas ce jeton : générez-en un nouveau (étape 9 du tutoriel) et recollez-le.');
          }
        }
        if (!/^\d{5,30}$/.test(compteId)) {
          throw new store.StoreError(400, 'Le numéro du compte Instagram n’est pas reconnu.');
        }
        await writeSecret(config.localDir, 'instagram', { jeton, compteId, pseudo });
      }
      sendJson(req, res, 200, { cles: await secretsStatus(config.localDir) });
      return true;
    }
  }

  const match = /^\/api\/admin\/articles\/([^/]+)\/annonce(?:\/(proposer|visuel|partage))?$/.exec(pathname);
  if (!match) {
    return false;
  }
  const id = decodeURIComponent(match[1]);
  const action = match[2] || '';
  const article = await loadArticle(id);

  if (!action && (method === 'GET' || method === 'HEAD')) {
    sendJson(req, res, 200, await describeAnnouncement(article, config));
    return true;
  }

  if (!action && method === 'PUT') {
    const body = await readJsonBody(req, config.maxJsonBodyBytes);
    const updated = await store.updateAnnouncement(id, {
      active: body.active,
      diapositives: body.diapositives,
      textes: body.textes,
      visuels: body.visuels,
      valider: body.valider === true,
    });
    contentSync?.schedule();
    sendJson(req, res, 200, await describeAnnouncement(updated, config));
    return true;
  }

  if (action === 'proposer' && method === 'POST') {
    const [site, secret] = await Promise.all([store.getSite(), readSecret(config.localDir, 'redaction')]);
    try {
      const proposal = await proposeAnnouncement({
        article,
        site,
        apiKey: secret && secret.cle,
        usageFile: path.join(config.localDir, 'redaction-usage.json'),
      });
      const updated = await store.updateAnnouncement(id, {
        diapositives: proposal.diapositives,
        textes: { instagram: proposal.instagram, tiktok: proposal.tiktok, groupe: proposal.groupe },
        proposeeLe: true,
      });
      sendJson(req, res, 200, { ...(await describeAnnouncement(updated, config)), coutDollars: proposal.coutDollars });
    } catch (err) {
      if (err instanceof RedactionError) {
        sendJson(req, res, err.statusCode, { error: err.message });
        return true;
      }
      throw err;
    }
    return true;
  }

  if (action === 'visuel' && method === 'POST') {
    const name = url.searchParams.get('nom') || '';
    if (!VISUAL_NAME_RE.test(name)) {
      throw new store.StoreError(400, "Le nom de l'image n'est pas valide.");
    }
    const buffer = await readRawBuffer(req, MAX_VISUAL_BYTES, "L'image de l'annonce dépasse 3 Mo.");
    if (!isJpeg(buffer)) {
      throw new store.StoreError(400, "Les images d'annonce doivent être au format JPEG.");
    }
    const dir = path.join(config.uploadsDir, 'annonces', id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${name}.jpg`), buffer);
    sendJson(req, res, 201, { url: `/uploads/annonces/${id}/${name}.jpg` });
    return true;
  }

  if (action === 'partage' && method === 'POST') {
    const body = await readJsonBody(req, 4 * 1024);
    const cible = typeof body.cible === 'string' ? body.cible.trim() : '';
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(cible)) {
      throw new store.StoreError(400, 'Ce partage ne correspond à aucun groupe ni réseau.');
    }
    const updated = await store.updateAnnouncement(id, { partage: { cible } });
    contentSync?.schedule();
    sendJson(req, res, 200, await describeAnnouncement(updated, config));
    return true;
  }

  return false;
}
