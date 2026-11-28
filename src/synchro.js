/**
 * Envoi du contenu en ligne, depuis l'ordinateur du blog.
 *
 * Le site public se construit tout seul en ligne (GitHub Actions) à partir de la branche
 * « contenu » du dépôt. Cette branche reçoit seulement ce dont le site et les annonces ont
 * besoin : les réglages, les articles programmés ou publiés, et les images qu'ils utilisent.
 * Les brouillons ne quittent jamais l'ordinateur : le dépôt est public.
 *
 * La branche vit dans un « worktree » à part (.contenu/, ignoré par git sur main) : les envois
 * ne touchent jamais au code en cours de travail. Le dossier etat/ de la branche appartient à
 * la publication en ligne (ce qui est paru, où et quand) : l'ordinateur le lit sans l'écrire.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export const CONTENT_BRANCH = 'contenu';
const GIT_TIMEOUT_MS = 90 * 1000;
const MANAGED_PATHS = ['site.json', 'articles.json', 'uploads'];

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

async function gitSucceeds(args, cwd) {
  try {
    await runGit(args, cwd);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function uploadNameOf(url) {
  if (typeof url !== 'string' || !url.startsWith('/uploads/')) {
    return '';
  }
  const rel = url.slice('/uploads/'.length).split(/[?#]/)[0];
  if (!rel || rel.includes('..') || rel.includes('\\')) {
    return '';
  }
  return rel;
}

/**
 * Ce qui part en ligne : jamais un brouillon, seulement les images utilisées, et rien des
 * réseaux de l'autrice. Ses groupes Facebook (appartenir à des groupes de patientes est une
 * donnée de santé), ses messages et ses partages restent sur l'ordinateur : le site public n'a
 * besoin que des images de l'annonce (aperçu des partages de liens).
 */
export function selectPublicContent({ site, articles }) {
  const kept = (Array.isArray(articles) ? articles : [])
    .filter((article) => article && (article.status === 'published' || article.status === 'scheduled'))
    .map((article) => {
      if (!article.annonce) {
        return article;
      }
      const visuels = Array.isArray(article.annonce.visuels) ? article.annonce.visuels : [];
      return { ...article, annonce: { visuels } };
    });
  if (site && site.reseaux && typeof site.reseaux === 'object') {
    const { groupes, ...publicNetworks } = site.reseaux;
    site = { ...site, reseaux: publicNetworks };
  }
  const uploads = new Set();
  for (const article of kept) {
    const coverName = uploadNameOf(article.cover && article.cover.imageUrl);
    if (coverName) {
      uploads.add(coverName);
    }
    for (const block of Array.isArray(article.blocks) ? article.blocks : []) {
      const name = block && block.type === 'image' ? uploadNameOf(block.url) : '';
      if (name) {
        uploads.add(name);
      }
    }
    const visuals = article.annonce && Array.isArray(article.annonce.visuels) ? article.annonce.visuels : [];
    for (const visual of visuals) {
      const name = uploadNameOf(visual && visual.url);
      if (name) {
        uploads.add(name);
      }
    }
  }
  return { site, articles: kept, uploads };
}

async function listFilesRecursive(dir, base = dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(full, base)));
    } else if (entry.isFile()) {
      out.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return out;
}

/** Écrit dans targetDir le contenu public tiré de dataDir. Ne touche jamais à etat/. */
export async function writeContentBundle({ dataDir, targetDir }) {
  const site = await readJson(path.join(dataDir, 'site.json'), null);
  const doc = await readJson(path.join(dataDir, 'articles.json'), { articles: [] });
  if (!site) {
    throw new Error('Les réglages du blog sont illisibles : rien n’est envoyé.');
  }
  const selected = selectPublicContent({ site, articles: doc.articles });

  await fs.mkdir(targetDir, { recursive: true });
  await fs.writeFile(path.join(targetDir, 'site.json'), `${JSON.stringify(selected.site, null, 2)}\n`, 'utf8');
  await fs.writeFile(
    path.join(targetDir, 'articles.json'),
    `${JSON.stringify({ version: 1, articles: selected.articles }, null, 2)}\n`,
    'utf8'
  );

  const targetUploads = path.join(targetDir, 'uploads');
  for (const rel of await listFilesRecursive(targetUploads)) {
    if (!selected.uploads.has(rel)) {
      await fs.rm(path.join(targetUploads, rel), { force: true });
    }
  }
  let copied = 0;
  for (const rel of selected.uploads) {
    const source = path.join(dataDir, 'uploads', rel);
    const dest = path.join(targetUploads, rel);
    try {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(source, dest);
      copied += 1;
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    }
  }
  return { articles: selected.articles.length, uploads: copied };
}

/**
 * L'envoi du contenu vers la branche « contenu ». Un seul envoi à la fois ; les demandes
 * rapprochées sont regroupées (delayMs). L'état se lit par status().
 */
export function createContentSync({
  projectRoot,
  dataDir,
  worktreeDir = path.join(projectRoot, '.contenu'),
  remote = 'origin',
  branch = CONTENT_BRANCH,
  delayMs = 15000,
  now = () => new Date(),
  onSynced = null,
} = {}) {
  let timer = null;
  let running = null;
  let rerun = false;
  const state = { etat: 'en-attente', derniereReussite: null, dernierEssai: null, message: '' };

  async function remoteBranchExists() {
    await gitSucceeds(['fetch', '--quiet', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], projectRoot);
    return gitSucceeds(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`], projectRoot);
  }

  async function ensureWorktree() {
    if (await gitSucceeds(['rev-parse', '--is-inside-work-tree'], worktreeDir)) {
      const top = (await runGit(['rev-parse', '--show-toplevel'], worktreeDir)).stdout.trim();
      if (path.resolve(top).toLowerCase() === path.resolve(worktreeDir).toLowerCase()) {
        return;
      }
    }
    await gitSucceeds(['worktree', 'prune'], projectRoot);
    const localBranch = await gitSucceeds(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], projectRoot);
    if (localBranch) {
      await runGit(['worktree', 'add', worktreeDir, branch], projectRoot);
    } else if (await remoteBranchExists()) {
      await runGit(['worktree', 'add', '-b', branch, worktreeDir, `${remote}/${branch}`], projectRoot);
    } else {
      await runGit(['worktree', 'add', '--orphan', '-b', branch, worktreeDir], projectRoot);
    }
  }

  async function pullIfPossible() {
    if (await remoteBranchExists()) {
      await runGit(['pull', '--quiet', '--rebase', '--autostash', remote, branch], worktreeDir);
    }
  }

  async function pushWithRetry() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await runGit(['push', '--quiet', '-u', remote, branch], worktreeDir);
        return;
      } catch (err) {
        // La publication en ligne a pu écrire son état entre-temps : on reprend sa version.
        if (attempt === 2) {
          throw err;
        }
        await pullIfPossible();
      }
    }
  }

  async function syncOnce() {
    state.dernierEssai = now().toISOString();
    state.etat = 'en-cours';
    await ensureWorktree();
    await pullIfPossible();
    const counts = await writeContentBundle({ dataDir, targetDir: worktreeDir });
    // Chemin par chemin : « uploads » peut ne pas exister encore, et etat/ n'est jamais ajouté.
    for (const managed of MANAGED_PATHS) {
      await gitSucceeds(['add', '-A', '--', managed], worktreeDir);
    }
    const changed = !(await gitSucceeds(['diff', '--cached', '--quiet'], worktreeDir));
    if (changed) {
      await runGit(['commit', '--quiet', '-m', 'contenu : mise à jour depuis l’Espace d’écriture'], worktreeDir);
    }
    const ahead = await gitSucceeds(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`], projectRoot)
      ? (await runGit(['rev-list', '--count', `${remote}/${branch}..HEAD`], worktreeDir)).stdout.trim() !== '0'
      : true;
    if (ahead) {
      await pushWithRetry();
    }
    state.etat = 'a-jour';
    state.derniereReussite = now().toISOString();
    state.message = `${counts.articles} article${counts.articles > 1 ? 's' : ''} en ligne ou programmé${counts.articles > 1 ? 's' : ''}.`;
    if (typeof onSynced === 'function') {
      // Suite éventuelle (publication de secours depuis l'ordinateur) : jamais bloquante.
      Promise.resolve().then(() => onSynced({ changed, pushed: ahead })).catch(() => {});
    }
    return { changed, pushed: ahead, ...counts };
  }

  async function syncNow() {
    if (running) {
      rerun = true;
      return running;
    }
    running = (async () => {
      try {
        return await syncOnce();
      } catch (err) {
        state.etat = 'erreur';
        state.message = String((err && (err.stderr || err.message)) || err).trim().split('\n').slice(-1)[0] || 'Envoi impossible.';
        throw err;
      } finally {
        running = null;
        if (rerun) {
          rerun = false;
          schedule();
        }
      }
    })();
    return running;
  }

  function schedule() {
    if (timer) {
      clearTimeout(timer);
    }
    state.etat = state.etat === 'en-cours' ? 'en-cours' : 'en-attente';
    timer = setTimeout(() => {
      timer = null;
      syncNow().catch(() => {});
    }, delayMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  /** L'état écrit par la publication en ligne (etat/publication.json), tel que reçu. */
  async function readOnlineState() {
    return readJson(path.join(worktreeDir, 'etat', 'publication.json'), null);
  }

  return {
    schedule,
    syncNow,
    readOnlineState,
    status: () => ({ ...state }),
    worktreeDir,
  };
}
