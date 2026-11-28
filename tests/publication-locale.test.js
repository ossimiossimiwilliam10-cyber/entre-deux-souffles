import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLocalPublisher, readPublishingMode } from '../src/publication-locale.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs = [];

async function makeTempDir(prefix = 'eds-pub-locale-') {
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

describe('publication-locale.js : le secours depuis l’ordinateur', () => {
  it('ne s’active que si .local/publication.json le demande', async () => {
    const localDir = await makeTempDir();
    assert.equal(await readPublishingMode(localDir), 'en-ligne');
    await fs.writeFile(path.join(localDir, 'publication.json'), '{"mode":"ordinateur"}');
    assert.equal(await readPublishingMode(localDir), 'ordinateur');
    await fs.writeFile(path.join(localDir, 'publication.json'), '{"mode":"autre"}');
    assert.equal(await readPublishingMode(localDir), 'en-ligne');
  });

  it('construit le site, le pousse sur gh-pages, et ne republie pas un site identique', async () => {
    const root = await makeTempDir();
    const bare = path.join(root, 'origine.git');
    const work = path.join(root, 'blog');
    const contentDir = path.join(root, 'contenu');
    const localDir = path.join(root, 'local');
    git(['init', '--quiet', '--bare', '-b', 'main', bare], root);

    // Le projet : le vrai code du blog (le script de construction en fait partie).
    git(['init', '--quiet', '-b', 'main', work], root);
    git(['config', 'user.name', 'Essai'], work);
    git(['config', 'user.email', 'essai@exemple.invalid'], work);
    git(['config', 'core.autocrlf', 'false'], work);
    await fs.cp(path.join(PROJECT_ROOT, 'src'), path.join(work, 'src'), { recursive: true });
    await fs.cp(path.join(PROJECT_ROOT, 'public'), path.join(work, 'public'), { recursive: true });
    await fs.cp(path.join(PROJECT_ROOT, 'outils'), path.join(work, 'outils'), { recursive: true });
    await fs.cp(path.join(PROJECT_ROOT, 'package.json'), path.join(work, 'package.json'));
    git(['add', '.'], work);
    git(['commit', '--quiet', '-m', 'code'], work);
    git(['remote', 'add', 'origin', bare], work);
    git(['push', '--quiet', '-u', 'origin', 'main'], work);
    // Un gh-pages existant, comme sur GitHub.
    git(['checkout', '--quiet', '--orphan', 'gh-pages'], work);
    git(['rm', '-rq', '--cached', '.'], work);
    await fs.writeFile(path.join(work, 'ancien.html'), 'ancien site');
    git(['add', 'ancien.html'], work);
    git(['commit', '--quiet', '-m', 'ancien site'], work);
    git(['push', '--quiet', 'origin', 'gh-pages'], work);
    await fs.rm(path.join(work, 'ancien.html'));
    git(['checkout', '--quiet', '-f', 'main'], work);

    await fs.mkdir(contentDir, { recursive: true });
    await fs.cp(path.join(PROJECT_ROOT, 'data', 'site.json'), path.join(contentDir, 'site.json'));
    await fs.cp(path.join(PROJECT_ROOT, 'data', 'articles.json'), path.join(contentDir, 'articles.json'));

    const publisher = createLocalPublisher({ projectRoot: work, contentDir, localDir });
    const first = await publisher.publishIfChanged();
    assert.equal(first.changed, true);
    const files = git(['ls-tree', '-r', '--name-only', 'gh-pages'], bare).split('\n');
    assert.ok(files.includes('index.html'));
    assert.ok(files.includes('flux.xml'));
    assert.ok(files.includes('.nojekyll'));
    assert.equal(files.includes('ancien.html'), false, "l'ancien site est remplacé");
    assert.equal(git(['show', 'main:package.json'], bare).length > 0, true, 'main reste intact');
    assert.ok((await publisher.readRecord()).empreinte);

    const commits = git(['rev-list', '--count', 'gh-pages'], bare);
    const second = await publisher.publishIfChanged();
    assert.equal(second.changed, false);
    assert.equal(git(['rev-list', '--count', 'gh-pages'], bare), commits);
    assert.equal(publisher.status().etat, 'a-jour');
  });
});
