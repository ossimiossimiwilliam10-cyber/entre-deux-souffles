import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createContentSync, selectPublicContent, writeContentBundle } from '../src/synchro.js';

const tempDirs = [];

async function makeTempDir(prefix = 'eds-synchro-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
});

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}

function article(id, status, extra = {}) {
  return {
    id,
    slug: id,
    title: `Article ${id}`,
    status,
    category: 'vivre-avec',
    cover: { type: 'preset', imageUrl: '/assets/covers/aube-terracotta.svg' },
    blocks: [{ id: `${id}-p`, type: 'paragraph', text: 'Texte.' }],
    publishAt: status === 'scheduled' ? '2030-01-01T17:00:00.000Z' : null,
    publishedAt: status === 'published' ? '2026-11-01T17:00:00.000Z' : null,
    ...extra,
  };
}

async function writeData(dataDir, articles) {
  await fs.mkdir(path.join(dataDir, 'uploads'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'site.json'), JSON.stringify({ version: 1, blogTitle: 'Essai' }));
  await fs.writeFile(path.join(dataDir, 'articles.json'), JSON.stringify({ version: 1, articles }));
  for (const name of ['brouillon.png', 'programme.png', 'orphelin.png']) {
    await fs.writeFile(path.join(dataDir, 'uploads', name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }
}

const ARTICLES = [
  article('brouillon', 'draft', { cover: { type: 'upload', imageUrl: '/uploads/brouillon.png' } }),
  article('programme', 'scheduled', {
    blocks: [{ id: 'img', type: 'image', url: '/uploads/programme.png', alt: '' }],
  }),
  article('publie', 'published'),
];

describe('synchro.js : ce qui part en ligne', () => {
  it('ne garde ni les brouillons ni les images inutilisées', async () => {
    const selected = selectPublicContent({ site: {}, articles: ARTICLES });
    assert.deepEqual(selected.articles.map((a) => a.id), ['programme', 'publie']);
    assert.deepEqual([...selected.uploads], ['programme.png']);

    const root = await makeTempDir();
    const dataDir = path.join(root, 'data');
    const target = path.join(root, 'contenu');
    await writeData(dataDir, ARTICLES);
    await fs.mkdir(path.join(target, 'uploads'), { recursive: true });
    await fs.mkdir(path.join(target, 'etat'), { recursive: true });
    await fs.writeFile(path.join(target, 'uploads', 'ancien.png'), 'x');
    await fs.writeFile(path.join(target, 'etat', 'publication.json'), '{"garde":true}');

    const counts = await writeContentBundle({ dataDir, targetDir: target });
    assert.deepEqual(counts, { articles: 2, uploads: 1 });
    assert.deepEqual(await fs.readdir(path.join(target, 'uploads')), ['programme.png']);
    assert.equal(await fs.readFile(path.join(target, 'etat', 'publication.json'), 'utf8'), '{"garde":true}');
    const written = JSON.parse(await fs.readFile(path.join(target, 'articles.json'), 'utf8'));
    assert.equal(written.articles.some((a) => a.status === 'draft'), false);
  });
});

describe('synchro.js : envoi vers la branche « contenu »', () => {
  it('crée la branche, reprend l’état écrit en ligne, et n’envoie rien quand rien n’a changé', async () => {
    const root = await makeTempDir();
    const bare = path.join(root, 'origine.git');
    const work = path.join(root, 'blog');
    const dataDir = path.join(root, 'donnees');
    git(['init', '--quiet', '--bare', '-b', 'main', bare], root);
    git(['init', '--quiet', '-b', 'main', work], root);
    git(['config', 'user.name', 'Essai'], work);
    git(['config', 'user.email', 'essai@exemple.invalid'], work);
    await fs.writeFile(path.join(work, 'LISEZ-MOI.txt'), 'code');
    git(['add', '.'], work);
    git(['commit', '--quiet', '-m', 'code'], work);
    git(['remote', 'add', 'origin', bare], work);
    git(['push', '--quiet', '-u', 'origin', 'main'], work);
    await writeData(dataDir, ARTICLES);

    const sync = createContentSync({ projectRoot: work, dataDir, delayMs: 10 });
    const first = await sync.syncNow();
    assert.equal(first.pushed, true);
    assert.equal(sync.status().etat, 'a-jour');

    const files = git(['ls-tree', '-r', '--name-only', 'contenu'], bare).split('\n');
    assert.deepEqual(files.sort(), ['articles.json', 'site.json', 'uploads/programme.png']);
    const online = JSON.parse(git(['show', 'contenu:articles.json'], bare));
    assert.deepEqual(online.articles.map((a) => a.id), ['programme', 'publie']);
    assert.equal(git(['show', 'main:LISEZ-MOI.txt'], bare), 'code', 'main reste intact');

    // La publication en ligne écrit son état sur la branche, de son côté.
    const cloud = path.join(root, 'en-ligne');
    git(['clone', '--quiet', '--branch', 'contenu', bare, cloud], root);
    git(['config', 'user.name', 'Publication'], cloud);
    git(['config', 'user.email', 'publication@exemple.invalid'], cloud);
    await fs.mkdir(path.join(cloud, 'etat'), { recursive: true });
    await fs.writeFile(path.join(cloud, 'etat', 'publication.json'), JSON.stringify({ annonces: { publie: true } }));
    git(['add', 'etat'], cloud);
    git(['commit', '--quiet', '-m', 'etat'], cloud);
    git(['push', '--quiet', 'origin', 'contenu'], cloud);

    const changed = ARTICLES.map((a) => (a.id === 'publie' ? { ...a, title: 'Titre corrigé' } : a));
    await fs.writeFile(path.join(dataDir, 'articles.json'), JSON.stringify({ version: 1, articles: changed }));
    await sync.syncNow();
    const merged = JSON.parse(git(['show', 'contenu:articles.json'], bare));
    assert.equal(merged.articles.find((a) => a.id === 'publie').title, 'Titre corrigé');
    assert.deepEqual(JSON.parse(git(['show', 'contenu:etat/publication.json'], bare)), { annonces: { publie: true } });
    assert.deepEqual(await sync.readOnlineState(), { annonces: { publie: true } });

    const commitsBefore = git(['rev-list', '--count', 'contenu'], bare);
    const idle = await sync.syncNow();
    assert.equal(idle.changed, false);
    assert.equal(git(['rev-list', '--count', 'contenu'], bare), commitsBefore);
  });

  it('signale l’échec sans planter quand le dépôt en ligne est injoignable', async () => {
    const root = await makeTempDir();
    const work = path.join(root, 'blog');
    const dataDir = path.join(root, 'donnees');
    git(['init', '--quiet', '-b', 'main', work], root);
    git(['config', 'user.name', 'Essai'], work);
    git(['config', 'user.email', 'essai@exemple.invalid'], work);
    await fs.writeFile(path.join(work, 'a.txt'), 'a');
    git(['add', '.'], work);
    git(['commit', '--quiet', '-m', 'a'], work);
    git(['remote', 'add', 'origin', path.join(root, 'nulle-part.git')], work);
    await writeData(dataDir, ARTICLES);

    const sync = createContentSync({ projectRoot: work, dataDir, delayMs: 10 });
    await assert.rejects(sync.syncNow());
    assert.equal(sync.status().etat, 'erreur');
    assert.ok(sync.status().message);
  });
});

describe('synchro.js : la vie privée de l’autrice', () => {
  it('n’envoie ni ses groupes, ni ses messages, ni ses partages : seulement les images', () => {
    const site = {
      blogTitle: 'Essai',
      reseaux: {
        instagram: { adresse: 'https://www.instagram.com/mon.carnet/' },
        groupes: [{ id: 'g1', nom: 'Endo entraide', adresse: 'https://www.facebook.com/groups/endo/' }],
      },
    };
    const articles = [article('publie', 'published', {
      annonce: {
        textes: { instagram: 'Légende', groupe: 'Bonjour à toutes' },
        partages: [{ cible: 'g1', date: '2026-12-01T10:00:00.000Z' }],
        envois: { instagram: { etat: 'publie' } },
        visuels: [{ role: 'apercu', url: '/uploads/annonces/publie/apercu.jpg' }],
      },
    })];
    const selected = selectPublicContent({ site, articles });
    const text = JSON.stringify(selected.site) + JSON.stringify(selected.articles);
    assert.equal(text.includes('Endo entraide'), false);
    assert.equal(text.includes('groups/endo'), false);
    assert.equal(text.includes('Bonjour à toutes'), false);
    assert.equal(text.includes('"g1"'), false);
    assert.ok(text.includes('mon.carnet'), 'le compte public reste (pied de page)');
    assert.deepEqual(selected.articles[0].annonce, { visuels: [{ role: 'apercu', url: '/uploads/annonces/publie/apercu.jpg' }] });
    assert.ok(selected.uploads.has('annonces/publie/apercu.jpg'));
    assert.ok(site.reseaux.groupes, 'les réglages de l’ordinateur ne sont pas modifiés');
  });
});
