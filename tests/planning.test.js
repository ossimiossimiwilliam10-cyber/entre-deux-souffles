import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { listedAccounts, normalizeAccountUrl } from '../src/comptes.js';
import { formatSlot, nextFreeSlot, normalizeRhythm, zonedTimeToUtc } from '../src/planning.js';
import * as store from '../src/store.js';
import { renderAdminPage, renderPage } from '../src/templates.js';

const tempDirs = [];

async function makeTempDir(prefix = 'eds-planning-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

function articlePayload(overrides = {}) {
  return {
    title: 'Un carnet programmé',
    category: 'vivre-avec',
    mood: 'temoignage',
    blocks: [{ type: 'paragraph', text: 'Un texte.' }],
    ...overrides,
  };
}

describe('planning.js : heure de Paris et créneaux', () => {
  it('nettoie le rythme et garde des valeurs par défaut sûres', () => {
    assert.deepEqual(normalizeRhythm(undefined), { jours: [2, 5], heure: '18:00' });
    assert.deepEqual(normalizeRhythm({ jours: [5, 2, 2, 9, 'x'], heure: '07:30' }), { jours: [2, 5], heure: '07:30' });
    assert.deepEqual(normalizeRhythm({ jours: [], heure: '25:00' }), { jours: [], heure: '18:00' });
  });

  it('convertit l’heure de Paris en hiver, en été et le jour du changement d’heure', () => {
    assert.equal(zonedTimeToUtc({ year: 2026, month: 12, day: 8, hour: 18, minute: 0 }).toISOString(), '2026-12-08T17:00:00.000Z');
    assert.equal(zonedTimeToUtc({ year: 2026, month: 7, day: 7, hour: 18, minute: 0 }).toISOString(), '2026-07-07T16:00:00.000Z');
    assert.equal(zonedTimeToUtc({ year: 2026, month: 3, day: 29, hour: 18, minute: 0 }).toISOString(), '2026-03-29T16:00:00.000Z');
    assert.equal(zonedTimeToUtc({ year: 2026, month: 10, day: 25, hour: 18, minute: 0 }).toISOString(), '2026-10-25T17:00:00.000Z');
  });

  it('propose le prochain mardi ou vendredi libre, jamais deux articles le même jour', () => {
    const rhythm = { jours: [2, 5], heure: '18:00' };
    const monday = new Date('2026-11-30T09:00:00Z');
    assert.equal(nextFreeSlot({ rhythm, now: monday }).toISOString(), '2026-12-01T17:00:00.000Z');

    const taken = [{ id: 'a', status: 'scheduled', publishAt: '2026-12-01T17:00:00.000Z' }];
    assert.equal(nextFreeSlot({ rhythm, now: monday, articles: taken }).toISOString(), '2026-12-04T17:00:00.000Z');
    assert.equal(
      nextFreeSlot({ rhythm, now: monday, articles: taken, excludeId: 'a' }).toISOString(),
      '2026-12-01T17:00:00.000Z',
      'reprogrammer un article ne bloque pas son propre créneau'
    );
    const published = [{ id: 'b', status: 'published', publishedAt: '2026-12-01T08:00:00.000Z' }];
    assert.equal(nextFreeSlot({ rhythm, now: monday, articles: published }).toISOString(), '2026-12-04T17:00:00.000Z');

    const tuesdayEvening = new Date('2026-12-01T17:30:00Z');
    assert.equal(nextFreeSlot({ rhythm, now: tuesdayEvening }).toISOString(), '2026-12-04T17:00:00.000Z');
    assert.equal(nextFreeSlot({ rhythm: { jours: [], heure: '18:00' }, now: monday }), null);
  });

  it('écrit le créneau en français', () => {
    assert.equal(formatSlot(new Date('2026-12-01T17:00:00Z')), 'mardi 1 décembre à 18 h 00');
  });
});

describe('comptes.js : adresses des réseaux', () => {
  it('accepte une adresse complète ou un pseudo, et refuse le reste', () => {
    assert.equal(normalizeAccountUrl('instagram', '@mon.carnet'), 'https://www.instagram.com/mon.carnet/');
    assert.equal(normalizeAccountUrl('instagram', 'https://www.instagram.com/mon.carnet/?hl=fr'), 'https://www.instagram.com/mon.carnet/');
    assert.equal(normalizeAccountUrl('tiktok', 'https://www.tiktok.com/@mon.carnet'), 'https://www.tiktok.com/@mon.carnet');
    assert.equal(normalizeAccountUrl('tiktok', '@mon.carnet'), 'https://www.tiktok.com/@mon.carnet');
    assert.equal(normalizeAccountUrl('facebook', 'https://www.facebook.com/EntreDeuxSouffles'), 'https://www.facebook.com/EntreDeuxSouffles');
    assert.equal(normalizeAccountUrl('facebook', 'https://www.facebook.com/profile.php?id=1000123456789'), 'https://www.facebook.com/profile.php?id=1000123456789');
    assert.equal(normalizeAccountUrl('instagram', ''), '');
    assert.equal(normalizeAccountUrl('instagram', 'https://exemple.invalid/mon.carnet'), null);
    assert.equal(normalizeAccountUrl('instagram', '@mon carnet'), null);
    assert.equal(normalizeAccountUrl('instagram', 'javascript:alert(1)'), null);
    assert.equal(normalizeAccountUrl('inconnu', '@x'), null);
  });
});

describe('store.js : articles programmés et réglages', () => {
  it('publie tout seul un article programmé à son heure, à la date prévue', async () => {
    const dataDir = await makeTempDir();
    await store.initStore({ dataDir, emptySeed: true });
    await assert.rejects(store.createArticle(articlePayload({ status: 'scheduled' })), /date et l’heure/);

    const article = await store.createArticle(articlePayload({ status: 'scheduled', publishAt: '2030-01-08T17:00:00.000Z' }));
    assert.equal(article.status, 'scheduled');
    assert.equal(article.publishAt, '2030-01-08T17:00:00.000Z');

    const before = Date.parse('2030-01-08T16:59:00Z');
    const after = Date.parse('2030-01-08T17:01:00Z');
    assert.equal((await store.listArticles({ status: 'published', now: before })).length, 0);
    const due = await store.listArticles({ status: 'published', now: after });
    assert.equal(due.length, 1);
    assert.equal(due[0].publishedAt, '2030-01-08T17:00:00.000Z');
    assert.equal((await store.listArticles({ status: 'scheduled', now: before })).length, 1);

    const unscheduled = await store.setArticleStatus(article.id, 'draft');
    assert.equal(unscheduled.publishAt, null);
    const rescheduled = await store.setArticleStatus(article.id, 'scheduled', '2030-02-01T17:00:00Z');
    assert.equal(rescheduled.publishAt, '2030-02-01T17:00:00.000Z');
    assert.equal((await store.getArticleBySlug(article.slug)).status, 'scheduled');
  });

  it('garde le rythme et les comptes, et refuse une adresse de compte inconnue', async () => {
    const dataDir = await makeTempDir();
    await store.initStore({ dataDir, emptySeed: true });
    const fresh = await store.getSite();
    assert.deepEqual(fresh.publication, { jours: [2, 5], heure: '18:00' });
    assert.equal(fresh.reseaux.relecture, true);

    await assert.rejects(
      store.updateSite({ reseaux: { instagram: { adresse: 'https://exemple.invalid/x' } } }),
      /Instagram/
    );
    const saved = await store.updateSite({
      publication: { jours: [3], heure: '09:15' },
      reseaux: { instagram: { adresse: '@mon.carnet' }, tiktok: { adresse: '' }, relecture: false },
    });
    assert.deepEqual(saved.publication, { jours: [3], heure: '09:15' });
    assert.equal(saved.reseaux.instagram.adresse, 'https://www.instagram.com/mon.carnet/');
    assert.equal(saved.reseaux.facebook.adresse, '');
    assert.equal(saved.reseaux.relecture, false);
    assert.deepEqual(listedAccounts(saved.reseaux).map((a) => a.key), ['instagram']);

    const home = renderPage({ route: '/', kind: 'home', site: saved, articles: [] });
    assert.ok(home.includes('Suivre le carnet'));
    assert.ok(home.includes('href="https://www.instagram.com/mon.carnet/" rel="noopener noreferrer me"'));

    const admin = renderAdminPage({ site: saved, articles: [] });
    assert.ok(admin.includes('data-rhythm-day="3" checked'));
    assert.ok(admin.includes('value="09:15"'));
    assert.ok(admin.includes('id="settings-review" type="checkbox">'));
  });

  it('montre un article programmé et sa date dans l’Espace d’écriture', async () => {
    const admin = renderAdminPage({
      site: {},
      articles: [{
        id: 'p1',
        slug: 'p1',
        title: 'Programmé',
        status: 'scheduled',
        publishAt: '2026-12-01T17:00:00.000Z',
        category: 'vivre-avec',
      }],
    });
    assert.ok(admin.includes('Programmé · mardi 1 décembre à 18 h 00'));
    assert.ok(admin.includes('data-article-state="programme"'));
    assert.ok(admin.includes('Annuler la programmation'));
    assert.ok(admin.includes('id="stat-scheduled-count" data-stat-scheduled>1<'));
  });
});
