import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSite, hashSite } from '../outils/publication/construire.mjs';
import { updateState } from '../outils/publication/noter.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs = [];

async function makeTempDir(prefix = 'eds-publication-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

async function writeContent(contentDir, extraArticles = []) {
  const site = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'site.json'), 'utf8'));
  const { articles } = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'articles.json'), 'utf8'));
  await fs.mkdir(contentDir, { recursive: true });
  await fs.writeFile(path.join(contentDir, 'site.json'), JSON.stringify(site));
  await fs.writeFile(path.join(contentDir, 'articles.json'), JSON.stringify({ version: 1, articles: [...extraArticles, ...articles] }));
  return site;
}

describe('construire.mjs : le site construit en ligne', () => {
  it('construit le site sous son sous-dossier, de façon identique d’une fois sur l’autre', async () => {
    const root = await makeTempDir();
    const contentDir = path.join(root, 'contenu');
    const site = await writeContent(contentDir);

    const first = await buildSite({ contentDir, outputDir: path.join(root, 'site-1') });
    const second = await buildSite({ contentDir, outputDir: path.join(root, 'site-2') });
    assert.equal(first.changed, true, 'aucune mise en ligne notée : le site est neuf');
    assert.equal(first.empreinte, second.empreinte, 'même contenu, même site');
    assert.equal(first.adresse, site.publicUrl);

    const home = await fs.readFile(path.join(root, 'site-1', 'index.html'), 'utf8');
    assert.ok(home.includes('href="/entre-deux-souffles/articles/"'));
    await fs.access(path.join(root, 'site-1', 'flux.xml'));

    await fs.mkdir(path.join(contentDir, 'etat'), { recursive: true });
    await fs.writeFile(
      path.join(contentDir, 'etat', 'publication.json'),
      JSON.stringify({ dernierDeploiement: { empreinte: first.empreinte } })
    );
    const unchanged = await buildSite({ contentDir, outputDir: path.join(root, 'site-3') });
    assert.equal(unchanged.changed, false, 'rien n’a changé : pas de nouvelle mise en ligne');
  });

  it('fait paraître un article programmé à son heure, et pas avant', async () => {
    const root = await makeTempDir();
    const contentDir = path.join(root, 'contenu');
    await writeContent(contentDir, [{
      id: 'programme-1',
      slug: 'un-carnet-programme',
      title: 'Un carnet programmé',
      status: 'scheduled',
      publishAt: '2026-12-01T17:00:00.000Z',
      publishedAt: '2026-12-01T17:00:00.000Z',
      category: 'vivre-avec',
      mood: 'temoignage',
      cover: { type: 'preset', presetId: 'sauge-espoir', imageUrl: '/assets/covers/sauge-espoir.svg', alt: '' },
      blocks: [{ id: 'p', type: 'paragraph', text: 'Paraît mardi.' }],
      createdAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-28T10:00:00.000Z',
    }]);

    const before = await buildSite({ contentDir, outputDir: path.join(root, 'avant'), now: Date.parse('2026-12-01T16:59:00Z') });
    const after = await buildSite({ contentDir, outputDir: path.join(root, 'apres'), now: Date.parse('2026-12-01T17:07:00Z') });
    assert.equal(after.articlesEnLigne, before.articlesEnLigne + 1);
    assert.notEqual(before.empreinte, after.empreinte);
  });

  it('calcule une empreinte qui change avec un seul octet', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, 'a', 'sous'), { recursive: true });
    await fs.writeFile(path.join(root, 'a', 'sous', 'x.txt'), 'un');
    const h1 = await hashSite(path.join(root, 'a'));
    await fs.writeFile(path.join(root, 'a', 'sous', 'x.txt'), 'uN');
    assert.notEqual(await hashSite(path.join(root, 'a')), h1);
  });
});

describe('noter.mjs : ce que la publication garde en mémoire', () => {
  it('note une mise en ligne, et un passage au moins une fois par semaine', () => {
    const now = new Date('2026-12-01T17:07:00Z');
    const deployed = updateState(null, { empreinte: 'abc', deploye: true, now });
    assert.equal(deployed.changed, true);
    assert.deepEqual(deployed.etat.dernierDeploiement, { date: '2026-12-01T17:07:00.000Z', empreinte: 'abc' });

    const quiet = updateState(deployed.etat, { empreinte: 'abc', deploye: false, now: new Date('2026-12-03T17:07:00Z') });
    assert.equal(quiet.changed, false, 'deux jours plus tard, rien à noter');

    const weekLater = updateState(deployed.etat, { empreinte: 'abc', deploye: false, now: new Date('2026-12-08T17:07:00Z') });
    assert.equal(weekLater.changed, true, 'une semaine sans rien : un passage est noté');
    assert.equal(weekLater.etat.dernierDeploiement.empreinte, 'abc');
  });
});
