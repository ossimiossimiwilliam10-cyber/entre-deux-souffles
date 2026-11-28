#!/usr/bin/env node
/**
 * Construit le site public à partir de la branche « contenu » (exécuté par GitHub Actions).
 *
 *   node outils/publication/construire.mjs --contenu <dossier> --sortie <dossier>
 *
 * Écrit le site dans --sortie, avec les liens du sous-dossier de l'adresse publique, puis calcule
 * son empreinte. Si elle diffère de celle de la dernière mise en ligne (etat/publication.json),
 * le site a changé : un article programmé est arrivé à son heure, un texte a été corrigé...
 * Le résultat est écrit pour GitHub Actions (GITHUB_OUTPUT) et sur la sortie standard.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportStaticSite } from '../../src/exporter.js';
import * as store from '../../src/store.js';
import { renderPage } from '../../src/templates.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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

async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFiles(full, base)));
    } else if (entry.isFile()) {
      out.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return out;
}

/** Empreinte du site : chemins et contenus de tous ses fichiers, dans un ordre fixe. */
export async function hashSite(dir) {
  const hash = crypto.createHash('sha256');
  for (const rel of (await listFiles(dir)).sort()) {
    hash.update(rel);
    hash.update('\0');
    hash.update(await fs.readFile(path.join(dir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function buildSite({ contentDir, outputDir, now = Date.now() }) {
  await store.initStore({ dataDir: contentDir });
  const site = await store.getSite();
  await exportStaticSite({
    store,
    renderPage,
    publicDir: path.join(PROJECT_ROOT, 'public'),
    exportDir: outputDir,
    dataDir: contentDir,
    publicUrl: site.publicUrl,
    now,
  });
  const published = await store.listArticles({ status: 'published', now });
  const empreinte = await hashSite(outputDir);
  const etat = await readJson(path.join(contentDir, 'etat', 'publication.json'));
  const previous = etat && etat.dernierDeploiement ? etat.dernierDeploiement.empreinte : '';
  return {
    changed: empreinte !== previous,
    empreinte,
    adresse: site.publicUrl || '',
    articlesEnLigne: published.length,
  };
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  if (!args.contenu || !args.sortie) {
    console.error('Usage : node outils/publication/construire.mjs --contenu <dossier> --sortie <dossier>');
    process.exit(2);
  }
  const result = await buildSite({
    contentDir: path.resolve(args.contenu),
    outputDir: path.resolve(args.sortie),
  });
  if (process.env.GITHUB_OUTPUT) {
    await fs.appendFile(
      process.env.GITHUB_OUTPUT,
      `changed=${result.changed}\nempreinte=${result.empreinte}\nadresse=${result.adresse}\n`
    );
  }
  console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Construction du site impossible :', err && (err.stack || err.message || err));
    process.exit(1);
  });
}
