import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  applyAnnouncementPatch,
  groupShareStatus,
  isAnnouncementReady,
  normalizeGroups,
  normalizeGroupUrl,
} from '../src/annonces.js';
import { publishInstagramCarousel, pickNextInstagramAnnouncement, runInstagramDiffusion } from '../src/diffusion.js';
import { API_URL, API_VERSION, MODEL, buildPrompt, proposeAnnouncement } from '../src/redaction.js';
import { writeSecret } from '../src/secrets-locaux.js';
import * as store from '../src/store.js';

const tempDirs = [];
const DAY = 24 * 60 * 60 * 1000;

async function makeTempDir(prefix = 'eds-annonces-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

function readyArticle(id, publishedAt, envois = {}) {
  return {
    id,
    slug: id,
    title: `Carnet ${id}`,
    status: 'published',
    publishedAt,
    annonce: {
      active: true,
      valideeLe: publishedAt,
      textes: { instagram: 'Légende', tiktok: '', groupe: 'Message' },
      diapositives: [{ titre: 'Idée', texte: 'Texte' }],
      visuels: [
        { role: 'diapositive', url: `/uploads/annonces/${id}/diapo-1.jpg` },
        { role: 'diapositive', url: `/uploads/annonces/${id}/diapo-2.jpg` },
        { role: 'apercu', url: `/uploads/annonces/${id}/apercu.jpg` },
      ],
      envois,
      partages: [],
    },
  };
}

describe('annonces.js : groupes et annonces', () => {
  it('reconnaît les adresses de groupes Facebook et refuse le reste', () => {
    assert.equal(normalizeGroupUrl('https://www.facebook.com/groups/endo.entraide/?ref=share'), 'https://www.facebook.com/groups/endo.entraide/');
    assert.equal(normalizeGroupUrl('https://m.facebook.com/groups/123456789/'), 'https://www.facebook.com/groups/123456789/');
    assert.equal(normalizeGroupUrl('https://www.facebook.com/endo.entraide'), null);
    assert.equal(normalizeGroupUrl('https://exemple.invalid/groups/x'), null);
    assert.equal(normalizeGroupUrl('javascript:alert(1)'), null);

    const groups = normalizeGroups([
      { nom: ' Endo entraide ', adresse: 'https://www.facebook.com/groups/endo.entraide', liens: 'commentaire', intervalleJours: 14, notes: 'Partages le dimanche' },
      { nom: 'Endo Alsace', adresse: 'https://www.facebook.com/groups/987654321/', liens: 'bizarre', intervalleJours: 0 },
    ]);
    assert.equal(groups[0].nom, 'Endo entraide');
    assert.equal(groups[0].liens, 'commentaire');
    assert.equal(groups[0].intervalleJours, 14);
    assert.equal(groups[1].liens, 'oui');
    assert.equal(groups[1].intervalleJours, 30);
    assert.ok(groups[0].id && groups[0].id !== groups[1].id);
    assert.throws(() => normalizeGroups([{ nom: 'Sans adresse', adresse: '' }]), /groups/);
    assert.throws(() => normalizeGroups([
      { nom: 'A', adresse: 'https://www.facebook.com/groups/x1' },
      { nom: 'B', adresse: 'https://www.facebook.com/groups/x1/' },
    ]), /deux fois/);
  });

  it('retire la validation quand un texte change, et ne garde que les images de l’article', () => {
    const article = { id: 'a1', annonce: { active: true, valideeLe: '2026-12-01T10:00:00.000Z', textes: { instagram: 'A' } } };
    const kept = applyAnnouncementPatch(article, { active: true });
    assert.equal(kept.valideeLe, '2026-12-01T10:00:00.000Z');
    const changed = applyAnnouncementPatch(article, { textes: { instagram: 'B' } });
    assert.equal(changed.valideeLe, null);
    const validated = applyAnnouncementPatch(article, {
      textes: { instagram: 'B' },
      valider: true,
      visuels: [
        { role: 'diapositive', url: '/uploads/annonces/a1/diapo-1.jpg' },
        { role: 'diapositive', url: '/uploads/annonces/autre/diapo-1.jpg' },
        { role: 'diapositive', url: '/uploads/annonces/a1/../x.jpg' },
        { role: 'apercu', url: '/uploads/annonces/a1/apercu.jpg' },
      ],
    }, new Date('2026-12-02T10:00:00Z'));
    assert.equal(validated.valideeLe, '2026-12-02T10:00:00.000Z');
    assert.deepEqual(validated.visuels.map((v) => v.url), ['/uploads/annonces/a1/diapo-1.jpg', '/uploads/annonces/a1/apercu.jpg']);
    const sample = applyAnnouncementPatch({ id: 'art-manque-de-repit' }, { active: true });
    assert.equal(sample.active, false, 'un texte d’exemple ne s’annonce jamais');
  });

  it('respecte l’écart choisi entre deux partages dans un même groupe, tous articles confondus', () => {
    const group = { id: 'g1', nom: 'Endo', adresse: 'https://www.facebook.com/groups/endo/', intervalleJours: 14 };
    const now = Date.parse('2026-12-10T10:00:00Z');
    const other = { id: 'b', annonce: { partages: [{ cible: 'g1', date: '2026-12-01T10:00:00.000Z' }] } };
    const current = { id: 'a', annonce: { partages: [] } };
    const [status] = groupShareStatus(current, [group], [other, current], now);
    assert.equal(status.possible, false);
    assert.equal(status.prochainPartage, '2026-12-15T10:00:00.000Z');
    const [later] = groupShareStatus(current, [group], [other, current], Date.parse('2026-12-16T10:00:00Z'));
    assert.equal(later.possible, true);
  });

  it('ne prépare une annonce prête que validée, avec images et légende', () => {
    const article = readyArticle('a1', '2026-12-01T17:00:00.000Z');
    assert.equal(isAnnouncementReady(article), true);
    assert.equal(isAnnouncementReady({ ...article, annonce: { ...article.annonce, valideeLe: null } }), false);
    assert.equal(isAnnouncementReady({ ...article, annonce: { ...article.annonce, valideeLe: null } }, { review: false }), true);
    assert.equal(isAnnouncementReady({ ...article, id: 'art-manque-de-repit' }), false);
  });
});

describe('store.js : annonce d’un article', () => {
  it('garde l’annonce quand l’atelier enregistre l’article, et note envois et partages', async () => {
    const dataDir = await makeTempDir();
    await store.initStore({ dataDir, emptySeed: true });
    const article = await store.createArticle({ title: 'Mon carnet', category: 'vivre-avec', blocks: [{ type: 'paragraph', text: 'Texte.' }] });
    await store.updateAnnouncement(article.id, { active: true, textes: { instagram: 'Légende' }, valider: true });
    const edited = await store.updateArticle(article.id, { title: 'Mon carnet corrigé' });
    assert.equal(edited.annonce.textes.instagram, 'Légende');

    const sent = await store.updateAnnouncement(article.id, { envoi: { reseau: 'instagram', resultat: { etat: 'publie', id: '42' } } });
    assert.equal(sent.annonce.envois.instagram.etat, 'publie');
    assert.ok(sent.annonce.valideeLe, 'noter un envoi ne retire pas la validation');
    const shared = await store.updateAnnouncement(article.id, { partage: { cible: 'g1' } });
    assert.equal(shared.annonce.partages.length, 1);
    assert.equal(shared.updatedAt, edited.updatedAt, 'la date de l’article ne bouge pas');
  });
});

describe('redaction.js : proposition automatique (service simulé)', () => {
  const article = {
    id: 'a1',
    title: 'Quand la fatigue déborde',
    subtitle: 'Un carnet sur le manque de répit',
    excerpt: 'Ce que la fatigue change.',
    category: 'manque-de-repit',
    tags: ['fatigue'],
    blocks: [
      { type: 'heading', text: 'La fatigue' },
      { type: 'paragraph', text: 'Elle ne prévient pas.' },
      { type: 'list', items: ['un', 'deux'] },
    ],
  };
  const site = { blogTitle: 'Entre deux souffles', authorName: 'Anne Princesse', categories: [{ slug: 'manque-de-repit', label: 'Le manque de répit' }] };

  it('donne au service tout l’article et les règles de fidélité', () => {
    const { system, user } = buildPrompt(article, site);
    assert.match(system, /N’utilise que ce qui est dans l’article/);
    assert.match(system, /#endométriose/);
    assert.ok(user.includes('Elle ne prévient pas.'));
    assert.ok(user.includes('- deux'));
    assert.ok(user.includes('Thème : Le manque de répit'));
  });

  it('envoie une demande conforme, lit la réponse et compte le coût', async () => {
    const dir = await makeTempDir();
    const usageFile = path.join(dir, 'usage.json');
    let request = null;
    const fakeFetch = async (url, init) => {
      request = { url, init, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({
        stop_reason: 'end_turn',
        usage: { input_tokens: 2000, output_tokens: 1500 },
        content: [{ type: 'text', text: JSON.stringify({ diapositives: [{ titre: 'La fatigue', texte: 'Elle ne prévient pas.' }], instagram: 'Légende #endométriose', tiktok: 'Court', groupe: 'Bonjour à toutes' }) }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const result = await proposeAnnouncement({ article, site, apiKey: 'cle-de-test-assez-longue-123', usageFile, fetchImpl: fakeFetch });
    // Adresse, version et modèle viennent du seul fichier qui nomme le service (règle R4).
    assert.equal(request.url, API_URL);
    assert.equal(request.init.headers['x-api-key'], 'cle-de-test-assez-longue-123');
    assert.ok(Object.values(request.init.headers).includes(API_VERSION));
    assert.equal(request.body.model, MODEL);
    assert.equal(request.body.output_config.format.type, 'json_schema');
    assert.equal(request.body.output_config.format.schema.additionalProperties, false);
    assert.equal(request.body.thinking, undefined, 'la réflexion ne se coupe pas sur ce modèle');
    assert.equal(result.diapositives[0].titre, 'La fatigue');
    assert.equal(result.coutDollars, (2000 * 4 + 1500 * 20) / 1e6);
    const usage = JSON.parse(await fs.readFile(usageFile, 'utf8'));
    assert.equal(usage.appels, 1);
  });

  it('explique simplement les refus, les clés refusées, l’absence de clé et le plafond', async () => {
    const dir = await makeTempDir();
    const usageFile = path.join(dir, 'usage.json');
    const reply = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    await assert.rejects(
      proposeAnnouncement({ article, site, apiKey: '', usageFile }),
      (err) => err.statusCode === 409 && /Aucune clé/.test(err.message)
    );
    await assert.rejects(
      proposeAnnouncement({ article, site, apiKey: 'x'.repeat(30), usageFile, fetchImpl: reply(401, { error: { message: 'invalid x-api-key' } }) }),
      /clé de rédaction est refusée/
    );
    await assert.rejects(
      proposeAnnouncement({ article, site, apiKey: 'x'.repeat(30), usageFile, fetchImpl: reply(200, { stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 0 }, content: [] }) }),
      /n’a pas voulu traiter ce texte/
    );
    await fs.writeFile(usageFile, JSON.stringify({ mois: new Date().toISOString().slice(0, 7), dollars: 5, appels: 9 }));
    await assert.rejects(
      proposeAnnouncement({ article, site, apiKey: 'x'.repeat(30), usageFile, fetchImpl: reply(200, {}) }),
      /plafond mensuel/
    );
  });
});

describe('diffusion.js : Instagram (API simulée)', () => {
  it('choisit au plus une annonce, la plus ancienne, avec 20 heures d’écart', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const a = readyArticle('a', '2026-12-05T17:00:00.000Z');
    const b = readyArticle('b', '2026-12-08T17:00:00.000Z');
    assert.equal(pickNextInstagramAnnouncement([b, a], { now }).id, 'a');
    const recent = readyArticle('c', '2026-12-01T17:00:00.000Z', { instagram: { etat: 'publie', date: '2026-12-10T02:00:00.000Z' } });
    assert.equal(pickNextInstagramAnnouncement([a, b, recent], { now }), null, 'une publication il y a 10 heures : on attend');
    const old = readyArticle('d', '2026-10-01T17:00:00.000Z');
    assert.equal(pickNextInstagramAnnouncement([old], { now }), null, 'trop ancien pour être annoncé');
  });

  it('publie un carrousel en suivant les étapes de l’API', async () => {
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers && init.headers.authorization });
      if (url.endsWith('/media') && calls.filter((c) => c.url.endsWith('/media')).length <= 2) {
        return Response.json({ id: `item-${calls.length}` });
      }
      if (url.endsWith('/media')) return Response.json({ id: 'carrousel-1' });
      if (url.includes('carrousel-1?fields=status_code')) return Response.json({ status_code: 'FINISHED' });
      if (url.endsWith('/media_publish')) return Response.json({ id: 'publication-9' });
      if (url.includes('publication-9?fields=permalink')) return Response.json({ permalink: 'https://www.instagram.com/p/abc/' });
      return Response.json({ error: { message: 'inattendu' } }, { status: 400 });
    };
    const result = await publishInstagramCarousel({
      token: 'jeton',
      igUserId: '1784',
      imageUrls: ['https://ex.invalid/1.jpg', 'https://ex.invalid/2.jpg'],
      caption: 'Légende',
      fetchImpl: fakeFetch,
      wait: async () => {},
    });
    assert.deepEqual(result, { id: 'publication-9', url: 'https://www.instagram.com/p/abc/' });
    assert.ok(calls[0].url.startsWith('https://graph.instagram.com/v27.0/1784/media'));
    assert.deepEqual(calls[0].body, { image_url: 'https://ex.invalid/1.jpg', is_carousel_item: true });
    assert.equal(calls[2].body.media_type, 'CAROUSEL');
    assert.equal(calls[2].body.children, 'item-1,item-2');
    assert.equal(calls[0].auth, 'Bearer jeton', 'le jeton passe dans l’en-tête, jamais dans l’adresse');
    assert.equal(calls.some((c) => c.url.includes('access_token')), false);
  });

  it('joue l’annonce en essai sans compte relié, puis la publie une fois le compte relié', async () => {
    const dataDir = await makeTempDir();
    const localDir = await makeTempDir();
    await store.initStore({ dataDir, emptySeed: true });
    await store.updateSite({ publicUrl: 'https://exemple.github.io/blog' });
    const created = await store.createArticle({ title: 'Mon carnet', category: 'vivre-avec', status: 'published', blocks: [{ type: 'paragraph', text: 'Texte.' }] });
    await store.updateAnnouncement(created.id, {
      active: true,
      textes: { instagram: 'Légende' },
      diapositives: [{ titre: 'Idée', texte: 'Texte' }],
      visuels: [
        { role: 'diapositive', url: `/uploads/annonces/${created.id}/diapo-1.jpg` },
        { role: 'diapositive', url: `/uploads/annonces/${created.id}/diapo-2.jpg` },
      ],
      valider: true,
    });

    const essai = await runInstagramDiffusion({ store, localDir, fetchImpl: async () => Response.json({}) });
    assert.equal(essai.fait, 'essai');
    const afterEssai = await store.getArticleById(created.id);
    assert.equal(afterEssai.annonce.envois.instagram.etat, 'essai');
    assert.equal((await runInstagramDiffusion({ store, localDir })).fait, 'rien', 'l’essai ne se rejoue pas');

    await writeSecret(localDir, 'instagram', { jeton: 'j'.repeat(60), compteId: '178400000', pseudo: 'mon.carnet' });
    const offline = await runInstagramDiffusion({ store, localDir, fetchImpl: async () => new Response('', { status: 404 }) });
    assert.equal(offline.raison, 'images pas encore en ligne');

    let mediaCalls = 0;
    const live = async (url, init = {}) => {
      if (init.method === 'HEAD') return new Response('', { status: 200 });
      if (url.endsWith('/media')) {
        mediaCalls += 1;
        return Response.json({ id: mediaCalls <= 2 ? `item-${mediaCalls}` : 'carrousel' });
      }
      if (url.includes('?fields=status_code')) return Response.json({ status_code: 'FINISHED' });
      if (url.endsWith('/media_publish')) return Response.json({ id: 'pub' });
      return Response.json({ permalink: 'https://www.instagram.com/p/xyz/' });
    };
    const published = await runInstagramDiffusion({ store, localDir, fetchImpl: live });
    assert.equal(published.fait, 'publie');
    const final = await store.getArticleById(created.id);
    assert.equal(final.annonce.envois.instagram.etat, 'publie');
    assert.equal(final.annonce.envois.instagram.url, 'https://www.instagram.com/p/xyz/');
    assert.equal((await runInstagramDiffusion({ store, localDir, fetchImpl: live })).fait, 'rien', 'jamais deux fois');
  });
});

describe('Espace d’écriture : accès aux annonces et aux clés', () => {
  it('relie Instagram avec le seul jeton : le blog retrouve le compte, et refuse un jeton inconnu', async () => {
    const { startServer } = await import('../server.js');
    const root = await makeTempDir();
    const goodToken = 'IGAA' + 'x'.repeat(60);
    const asked = [];
    const fakeInstagram = async (address, init = {}) => {
      asked.push({ address: String(address), auth: init.headers && init.headers.authorization });
      if (String(address).startsWith('https://graph.instagram.com/v27.0/me?fields=user_id,username')) {
        return init.headers.authorization === `Bearer ${goodToken}`
          ? Response.json({ user_id: '17841400000000001', username: 'entre.deux.souffles' })
          : Response.json({ error: { message: 'Invalid OAuth access token' } }, { status: 400 });
      }
      return Response.json({ error: { message: 'inattendu' } }, { status: 400 });
    };
    const { server, url } = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: path.join(root, 'data'),
      exportDir: path.join(root, 'export'),
      localDir: path.join(root, 'local'),
      fetchImpl: fakeInstagram,
    });
    try {
      const { token } = await server.auth.setInitialPassword('phrase de passe d essai', 'phrase de passe d essai');
      const headers = { Cookie: `eds_session=${token}`, Origin: url, 'Content-Type': 'application/json' };
      const put = (body) => fetch(`${url}/api/admin/cles/instagram`, { method: 'PUT', headers, body: JSON.stringify(body) });

      const refused = await put({ jeton: 'IGAA' + 'y'.repeat(60) });
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).error, /ne reconnaît pas ce jeton/);

      const linked = await put({ jeton: goodToken, compteId: '', pseudo: '' });
      assert.equal(linked.status, 200);
      const text = await linked.text();
      assert.equal(text.includes(goodToken), false, 'le jeton ne revient jamais');
      assert.equal(JSON.parse(text).cles.instagram.presente, true);
      assert.equal(JSON.parse(text).cles.instagram.compte, 'entre.deux.souffles');
      assert.equal(asked.every((a) => !a.address.includes(goodToken)), true, 'le jeton passe dans l’en-tête, jamais dans l’adresse');

      const saved = JSON.parse(await fs.readFile(path.join(root, 'local', 'instagram.json'), 'utf8'));
      assert.equal(saved.compteId, '17841400000000001');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('enregistre une clé sans jamais la renvoyer, accepte les seules images JPEG et note les partages', async () => {
    const { startServer } = await import('../server.js');
    const root = await makeTempDir();
    const { server, url } = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: path.join(root, 'data'),
      exportDir: path.join(root, 'export'),
      localDir: path.join(root, 'local'),
    });
    try {
      const { token } = await server.auth.setInitialPassword('phrase de passe d essai', 'phrase de passe d essai');
      const headers = { Cookie: `eds_session=${token}`, Origin: url, 'Content-Type': 'application/json' };
      const call = (method, route, body, extra = {}) => fetch(`${url}${route}`, {
        method,
        headers: { ...headers, ...extra },
        body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
      });

      const secretKey = 'cle-secrete-de-test-0123456789';
      assert.equal((await call('PUT', '/api/admin/cles/redaction', { cle: 'trop courte' })).status, 400);
      const saved = await call('PUT', '/api/admin/cles/redaction', { cle: secretKey });
      assert.equal(saved.status, 200);
      const statusText = await (await call('GET', '/api/admin/cles')).text();
      assert.equal(statusText.includes(secretKey), false, 'la clé ne revient jamais');
      assert.equal(JSON.parse(statusText).cles.redaction.presente, true);
      assert.equal((await call('DELETE', '/api/admin/cles/redaction')).status, 200);

      const created = await (await call('POST', '/api/admin/articles', {
        title: 'Mon carnet', category: 'vivre-avec', status: 'published', blocks: [{ type: 'paragraph', text: 'Texte.' }],
      })).json();
      const id = created.article.id;

      const noKey = await call('POST', `/api/admin/articles/${id}/annonce/proposer`, {});
      assert.equal(noKey.status, 409);
      assert.match((await noKey.json()).error, /Aucune clé/);

      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
      assert.equal((await call('POST', `/api/admin/articles/${id}/annonce/visuel?nom=diapo-1`, png, { 'Content-Type': 'image/png' })).status, 400);
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
      assert.equal((await call('POST', `/api/admin/articles/${id}/annonce/visuel?nom=../x`, jpeg, { 'Content-Type': 'image/jpeg' })).status, 400);
      const visual = await call('POST', `/api/admin/articles/${id}/annonce/visuel?nom=diapo-1`, jpeg, { 'Content-Type': 'image/jpeg' });
      assert.equal(visual.status, 201);
      assert.equal((await visual.json()).url, `/uploads/annonces/${id}/diapo-1.jpg`);

      const validated = await (await call('PUT', `/api/admin/articles/${id}/annonce`, {
        active: true,
        diapositives: [{ titre: 'Idée', texte: 'Texte' }],
        textes: { instagram: 'Légende', groupe: 'Bonjour à toutes' },
        visuels: [{ role: 'diapositive', url: `/uploads/annonces/${id}/diapo-1.jpg` }],
        valider: true,
      })).json();
      assert.ok(validated.annonce.valideeLe);
      assert.equal(validated.publie, true);
      assert.equal(validated.exemple, false);

      const shared = await (await call('POST', `/api/admin/articles/${id}/annonce/partage`, { cible: 'tiktok' })).json();
      assert.equal(shared.annonce.partages[0].cible, 'tiktok');
      assert.equal((await call('POST', `/api/admin/articles/${id}/annonce/partage`, { cible: '<script>' })).status, 400);

      const noSession = await fetch(`${url}/api/admin/articles/${id}/annonce`);
      assert.equal(noSession.status, 401);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
