#!/usr/bin/env node
/**
 * Note dans la branche « contenu » ce que la publication en ligne vient de faire (GitHub Actions).
 *
 *   node outils/publication/noter.mjs --contenu <dossier> --empreinte <empreinte> --deploye <true|false>
 *
 * - dernierDeploiement : date et empreinte de la dernière mise en ligne réussie. L'Espace
 *   d'écriture l'affiche, et la construction suivante la compare pour ne republier qu'en cas de
 *   changement.
 * - dernierPassage : rafraîchi au moins une fois par semaine. Un dépôt public sans activité
 *   pendant 60 jours voit sa publication planifiée suspendue par GitHub : ce petit envoi
 *   hebdomadaire la garde active.
 *
 * Écrit changed=true dans GITHUB_OUTPUT quand le fichier a changé (il faut alors l'envoyer).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HEARTBEAT_MS = 6 * 24 * 60 * 60 * 1000;

function readArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

export function updateState(previous, { empreinte, deploye, now = new Date() }) {
  const etat = previous && typeof previous === 'object' ? { ...previous } : {};
  etat.version = 1;
  let changed = false;
  if (deploye && empreinte) {
    etat.dernierDeploiement = { date: now.toISOString(), empreinte };
    changed = true;
  }
  const last = Date.parse(etat.dernierPassage || '');
  if (changed || Number.isNaN(last) || now.getTime() - last > HEARTBEAT_MS) {
    etat.dernierPassage = now.toISOString();
    changed = true;
  }
  return { etat, changed };
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  if (!args.contenu) {
    console.error('Usage : node outils/publication/noter.mjs --contenu <dossier> --empreinte <empreinte> --deploye <true|false>');
    process.exit(2);
  }
  const file = path.join(path.resolve(args.contenu), 'etat', 'publication.json');
  let previous = null;
  try {
    previous = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    previous = null;
  }
  const { etat, changed } = updateState(previous, {
    empreinte: args.empreinte || '',
    deploye: args.deploye === 'true',
  });
  if (changed) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(etat, null, 2)}\n`, 'utf8');
  }
  if (process.env.GITHUB_OUTPUT) {
    await fs.appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  }
  console.log(JSON.stringify({ changed, etat }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Impossible de noter la publication :', err && (err.stack || err.message || err));
    process.exit(1);
  });
}
