import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exportStaticSite } from '../src/exporter.js';
import { defaultAssociations, defaultComprendre, describePagesForEditing, isPagePersonalized } from '../src/pages.js';
import * as store from '../src/store.js';
import { renderPage } from '../src/templates.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs = [];

async function makeTempDir(prefix = 'eds-pages-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

describe('Mes pages : contenu de départ et version de l’autrice', () => {
  it('affiche tel quel le contenu de la maquette, avec sa mention, tant que rien n’est enregistré', () => {
    const comprendre = renderPage({ route: '/comprendre', kind: 'comprendre', site: {}, articles: [] });
    assert.ok(comprendre.includes('1 femme sur 10'));
    assert.ok(comprendre.includes('Que se passe-t-il dans le corps ?'));
    assert.ok(comprendre.includes('class="lead-dropcap"'));
    assert.equal((comprendre.match(/class="gesture-item"/g) || []).length, defaultComprendre().gestes.length);
    assert.ok(comprendre.includes('sample-notice'));
    const ressources = renderPage({ route: '/ressources', kind: 'resources', site: {}, articles: [] });
    assert.equal((ressources.match(/class="resource-card"/g) || []).length, defaultAssociations().associations.length);
    assert.ok(ressources.includes('href="https://www.endofrance.org" rel="noopener noreferrer">Consulter endofrance.org</a>'));
    assert.ok(ressources.includes('sample-notice'));
    assert.ok(renderPage({ route: '/a-propos', kind: 'about', site: {}, articles: [] }).includes('sample-notice'));
  });

  it('enregistre chaque page, retire la mention et garde les pages quand les paramètres changent', async () => {
    const dataDir = await makeTempDir();
    await store.initStore({ dataDir, emptySeed: true });

    await assert.rejects(store.updatePage('inconnue', {}), /n’existe pas/);
    await assert.rejects(
      store.updatePage('associations', { associations: [{ nom: 'Asso', adresse: 'javascript:alert(1)' }] }),
      /https:\/\//
    );

    const afterComprendre = await store.updatePage('comprendre', {
      titre: 'Comprendre, avec mes mots',
      chapo: 'Ce que j’ai appris.',
      chiffres: [{ valeur: '1 sur 10', texte: 'Des femmes concernées.' }, { valeur: '', texte: '' }],
      blocs: [{ type: 'paragraph', text: 'Mon explication.' }],
      gestesTitre: 'Ce qui aide',
      gestes: [{ titre: 'Écouter', texte: 'Sans juger.' }],
    });
    assert.equal(isPagePersonalized(afterComprendre, 'comprendre'), true);
    assert.equal(afterComprendre.pages.comprendre.chiffres.length, 1, 'les lignes vides sont retirées');

    await store.updatePage('parcours', { blocs: [{ type: 'paragraph', text: 'Mon parcours à moi.' }] });
    await store.updatePage('associations', {
      titre: 'Mes associations',
      associations: [{ nom: 'EndoFrance', description: 'Association.', adresse: 'https://www.endofrance.org/' }],
      reperes: [],
    });

    const afterSettings = await store.updateSite({ blogTitle: 'Nouveau titre' });
    assert.equal(afterSettings.pages.comprendre.titre, 'Comprendre, avec mes mots', 'les paramètres n’effacent pas les pages');
    assert.equal(afterSettings.aboutBlocks[0].text, 'Mon parcours à moi.');

    const site = await store.getSite();
    const comprendre = renderPage({ route: '/comprendre', kind: 'comprendre', site, articles: [] });
    assert.ok(comprendre.includes('Comprendre, avec mes mots'));
    assert.equal(comprendre.includes('sample-notice'), false);
    assert.equal(renderPage({ route: '/a-propos', kind: 'about', site, articles: [] }).includes('sample-notice'), false);
    assert.equal(renderPage({ route: '/ressources', kind: 'resources', site, articles: [] }).includes('sample-notice'), false);

    const editing = describePagesForEditing(site);
    assert.equal(editing.parcours.personnalise, true);
    assert.equal(editing.associations.associations[0].adresse, 'https://www.endofrance.org/');
  });

  it('ouvre aux moteurs une page écrite par l’autrice dès qu’un vrai article existe, et l’ajoute au plan du site', async () => {
    const root = await makeTempDir();
    const dataDir = path.join(root, 'data');
    await store.initStore({ dataDir, emptySeed: true });
    await store.updateSite({ publicUrl: 'https://www.entredeuxsouffles.fr' });
    await store.createArticle({ title: 'Un vrai carnet', category: 'vivre-avec', status: 'published', blocks: [{ type: 'paragraph', text: 'Texte.' }] });
    await store.updatePage('comprendre', { titre: 'Comprendre', blocs: [{ type: 'paragraph', text: 'Texte.' }] });
    const site = await store.getSite();
    const articles = await store.listArticles({ status: 'published' });

    assert.equal(renderPage({ route: '/comprendre', kind: 'comprendre', site, articles }).includes('noindex'), false);
    assert.ok(renderPage({ route: '/ressources', kind: 'resources', site, articles }).includes('noindex'), 'page encore en exemple');

    await exportStaticSite({
      store,
      renderPage,
      publicDir: path.join(PROJECT_ROOT, 'public'),
      exportDir: path.join(root, 'export'),
      dataDir,
      publicUrl: site.publicUrl,
    });
    const sitemap = await fs.readFile(path.join(root, 'export', 'sitemap.xml'), 'utf8');
    assert.ok(sitemap.includes('https://www.entredeuxsouffles.fr/comprendre/'));
    assert.equal(sitemap.includes('/ressources/'), false);
    assert.equal(
      await fs.readFile(path.join(root, 'export', 'CNAME'), 'utf8'),
      'www.entredeuxsouffles.fr\n',
      'une adresse à soi est écrite pour l’hébergeur'
    );
  });
});

describe('Mes pages : accès de l’Espace d’écriture', () => {
  it('lit et enregistre une page avec une session ouverte, depuis une page du blog', async () => {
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
      const read = await (await fetch(`${url}/api/admin/pages`, { headers })).json();
      assert.equal(read.pages.comprendre.personnalise, false);
      assert.equal(read.pages.comprendre.gestes.length, 5);

      const saved = await fetch(`${url}/api/admin/pages/associations`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ titre: 'Mes repères', associations: [], reperes: [{ titre: 'Un repère', texte: 'Texte.' }] }),
      });
      assert.equal(saved.status, 200);
      assert.equal((await saved.json()).pages.associations.personnalise, true);
      const page = await (await fetch(`${url}/ressources`)).text();
      assert.ok(page.includes('Mes repères'));
      assert.equal(page.includes('sample-notice'), false);

      assert.equal((await fetch(`${url}/api/admin/pages/associations`, { method: 'PUT', body: '{}' })).status, 401);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
