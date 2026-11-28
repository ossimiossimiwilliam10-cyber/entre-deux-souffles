/**
 * Publication de secours, depuis l'ordinateur du blog.
 *
 * D'ordinaire, le site se construit et se met en ligne tout seul sur GitHub Actions
 * (.github/workflows/publication.yml). Quand GitHub Actions ne peut pas tourner (compte bloqué,
 * panne), l'ordinateur prend le relais : il construit le site depuis la branche « contenu » et le
 * pousse sur la branche gh-pages, que GitHub Pages publie. Les articles programmés paraissent
 * alors dès que l'ordinateur est allumé à leur heure, ou à son prochain démarrage.
 *
 * Le mode se choisit dans .local/publication.json : { "mode": "ordinateur" } active ce secours ;
 * sans ce fichier, la publication reste à GitHub Actions.
 *
 * La construction tourne dans un processus à part : le magasin de données est unique par
 * processus, et celui du blog ne doit jamais basculer sur la branche « contenu ».
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const GIT_TIMEOUT_MS = 120 * 1000;
const PAGES_BRANCH = 'gh-pages';

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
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

async function succeeds(command, args, cwd) {
  try {
    await run(command, args, cwd);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Le mode de publication choisi pour cet ordinateur : « ordinateur » ou « en-ligne ». */
export async function readPublishingMode(localDir) {
  const config = await readJson(path.join(localDir, 'publication.json'));
  return config && config.mode === 'ordinateur' ? 'ordinateur' : 'en-ligne';
}

async function replaceTreeContents(targetDir, sourceDir) {
  for (const entry of await fs.readdir(targetDir)) {
    if (entry === '.git') {
      continue;
    }
    await fs.rm(path.join(targetDir, entry), { recursive: true, force: true });
  }
  await fs.cp(sourceDir, targetDir, { recursive: true });
}

export function createLocalPublisher({
  projectRoot,
  contentDir,
  localDir,
  worktreeDir = path.join(projectRoot, '.site-en-ligne'),
  remote = 'origin',
  branch = PAGES_BRANCH,
  now = () => new Date(),
} = {}) {
  const stateFile = path.join(localDir, 'publication-locale.json');
  let running = null;
  const state = { etat: 'en-attente', message: '' };

  async function ensureWorktree() {
    await succeeds('git', ['fetch', '--quiet', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], projectRoot);
    if (await succeeds('git', ['rev-parse', '--is-inside-work-tree'], worktreeDir)) {
      await run('git', ['reset', '--quiet', '--hard', `${remote}/${branch}`], worktreeDir);
      return;
    }
    await succeeds('git', ['worktree', 'prune'], projectRoot);
    if (await succeeds('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], projectRoot)) {
      await run('git', ['worktree', 'add', worktreeDir, branch], projectRoot);
      await run('git', ['reset', '--quiet', '--hard', `${remote}/${branch}`], worktreeDir);
    } else {
      await run('git', ['worktree', 'add', '-b', branch, worktreeDir, `${remote}/${branch}`], projectRoot);
    }
  }

  async function publishOnce() {
    state.etat = 'en-cours';
    const buildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'eds-publication-'));
    try {
      const { stdout } = await run(
        process.execPath,
        [path.join(projectRoot, 'outils', 'publication', 'construire.mjs'), '--contenu', contentDir, '--sortie', buildDir],
        projectRoot
      );
      const built = JSON.parse(stdout.trim().split('\n').pop());
      const previous = await readJson(stateFile);
      if (previous && previous.empreinte === built.empreinte) {
        state.etat = 'a-jour';
        state.message = 'Le blog en ligne est déjà à jour.';
        return { changed: false, empreinte: built.empreinte };
      }

      await ensureWorktree();
      await replaceTreeContents(worktreeDir, buildDir);
      await run('git', ['add', '-A'], worktreeDir);
      const changed = !(await succeeds('git', ['diff', '--cached', '--quiet'], worktreeDir));
      if (changed) {
        await run('git', ['commit', '--quiet', '-m', `publication depuis l'ordinateur du blog (${now().toISOString().slice(0, 16)}Z)`], worktreeDir);
        await run('git', ['push', '--quiet', remote, `HEAD:${branch}`], worktreeDir);
      }
      const record = { empreinte: built.empreinte, date: now().toISOString(), articlesEnLigne: built.articlesEnLigne };
      await fs.mkdir(localDir, { recursive: true });
      await fs.writeFile(stateFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      state.etat = 'a-jour';
      state.message = changed ? 'Le blog en ligne vient d’être mis à jour.' : 'Le blog en ligne est déjà à jour.';
      return { changed, ...record };
    } finally {
      await fs.rm(buildDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function publishIfChanged() {
    if (running) {
      return running;
    }
    running = publishOnce()
      .catch((err) => {
        state.etat = 'erreur';
        state.message = String((err && (err.stderr || err.message)) || err).trim().split('\n').slice(-1)[0] || 'Publication impossible.';
        throw err;
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    publishIfChanged,
    status: () => ({ ...state }),
    readRecord: () => readJson(stateFile),
  };
}
