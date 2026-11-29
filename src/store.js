/**
 * Module de persistance atomique et de gestion transactionnelle des données du blog.
 *
 * Architecture :
 * - File d'exclusion mutuelle (mutex) par répertoire de données garantissant la sérialisation
 *   stricte des écritures concurrentes sans perte de mise à jour.
 * - Écriture atomique par fichier temporaire (.tmp) avec synchronisation disque (fsync)
 *   puis renommage POSIX/Windows avec tolérance aux verrous transitoires (EPERM / EBUSY).
 * - Système de copies de sécurité rotatives horodatées (plafonné aux 20 derniers instantanés).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { computeReadingTime, safeResolvePath, sanitizeUrl, slugify } from './sanitize.js';
import { applyAnnouncementPatch } from './annonces.js';
import { normalizeSocialSettings } from './comptes.js';
import { isSeededSampleArticle } from './samples.js';
import { normalizePage, PAGE_KEYS } from './pages.js';
import { normalizeRhythm } from './planning.js';
import { normalizePublicUrl } from './seo.js';

const CONTACT_EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

export class StoreError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'StoreError';
    this.statusCode = statusCode;
  }
}

const VALID_MOODS = new Set(['temoignage', 'vulgarisation', 'journal', 'espoir']);
// « scheduled » : l'article est programmé (publishAt). Il devient publié tout seul à son heure,
// sur le blog local comme sur le site en ligne (voir effectiveArticle).
const VALID_STATUSES = new Set(['published', 'draft', 'scheduled']);

function parsePublishAt(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  const time = Date.parse(raw.trim());
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/**
 * L'article tel que les lectrices le voient à l'instant « now » : un article programmé dont
 * l'heure est passée est publié, à la date prévue.
 */
export function effectiveArticle(article, now = Date.now()) {
  if (!article || article.status !== 'scheduled') {
    return article;
  }
  const due = Date.parse(article.publishAt || '');
  if (Number.isNaN(due) || due > now) {
    return article;
  }
  return { ...article, status: 'published', publishedAt: article.publishAt, wasScheduled: true };
}
const VALID_BLOCK_TYPES = new Set(['paragraph', 'heading', 'quote', 'callout', 'list', 'image']);
const BACKUP_FILENAME_RE = /^backup-[a-zA-Z0-9._-]+\.json$/;

const DEFAULT_CATEGORIES = [
  {
    slug: 'comprendre-endometriose',
    label: "Comprendre l'endométriose",
    description: 'Des repères clairs et accessibles pour expliquer la maladie sans jargon médical.',
  },
  {
    slug: 'manque-de-repit',
    label: 'Le manque de répit',
    description: 'Quand la douleur ne laisse aucune pause entre les crises et pèse sur chaque journée.',
  },
  {
    slug: 'idees-sombres',
    label: 'Épuisement moral et charge mentale',
    description: "Mettre des mots sur la fatigue émotionnelle, le découragement face à la douleur chronique et l'importance d'être entourée.",
  },
  {
    slug: 'courbatures-fatigue',
    label: 'Courbatures et corps épuisé',
    description: 'Douleurs diffuses, fatigue profonde, tensions musculaires et écoute du corps.',
  },
  {
    slug: 'impact-sur-la-vie',
    label: 'Impact sur la vie',
    description: 'Travail, proches, projets, vie sociale : comment la maladie redessine le quotidien.',
  },
  {
    slug: 'vivre-avec',
    label: 'Vivre avec',
    description: 'Apprivoiser son rythme, trouver des appuis et préserver des espaces de souffle.',
  },
];

const DEFAULT_COVER = {
  type: 'preset',
  presetId: 'aube-terracotta',
  imageUrl: '/assets/covers/aube-terracotta.svg',
  alt: 'Illustration douce aux tons terracotta et papier',
};

function createDefaultSite() {
  return {
    version: 1,
    blogTitle: 'Entre deux souffles',
    tagline: "Récits, repères et éclairages sur l'endométriose, pour comprendre et avancer sans s'effacer.",
    authorName: 'Anne Princesse',
    authorRole: 'Autrice du carnet',
    authorBio: "Ce carnet rassemble des mots simples pour raconter le quotidien avec l'endométriose, expliquer la maladie et rappeler qu'aucune douleur ne mérite le silence.",
    aboutTitle: 'Pourquoi ce carnet existe',
    publicUrl: '',
    contactEmail: '',
    aboutBlocks: [
      {
        id: 'about-1',
        type: 'paragraph',
        text: "Pendant longtemps, il manque des mots simples pour décrire ce que l'endométriose impose au corps et à l'esprit. Ce blog est né pour offrir un espace calme, lisible et sincère.",
      },
      {
        id: 'about-2',
        type: 'callout',
        title: 'Un espace de partage et de repères',
        text: 'Chaque texte mêle vécu quotidien et explications accessibles, afin que les personnes concernées comme leurs proches puissent mieux comprendre cette réalité.',
      },
    ],
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
  };
}

function createFallbackStarterArticle() {
  const now = new Date().toISOString();
  const blocks = [
    {
      id: 'starter-1',
      type: 'paragraph',
      text: "Vivre avec l'endométriose demande souvent de réapprendre à écouter ses limites, même les jours où tout semble plus lourd. Ce premier carnet pose une intention simple : mettre des mots justes sur ce qui se traverse en silence.",
    },
    {
      id: 'starter-2',
      type: 'quote',
      text: "Nommer la douleur, ce n'est pas s'y résigner : c'est commencer à lui retirer sa solitude.",
      attribution: 'Entre deux souffles',
    },
  ];
  return {
    version: 1,
    articles: [
      {
        id: 'starter-entre-deux-souffles',
        slug: 'apprivoiser-le-rythme-entre-deux-souffles',
        title: 'Apprivoiser le rythme, entre deux souffles',
        subtitle: "Un premier carnet pour parler d'endométriose avec douceur et clarté.",
        excerpt: "Mettre des mots simples sur le quotidien avec l'endométriose, sans minimiser la fatigue ni perdre l'élan de vivre avec.",
        category: 'vivre-avec',
        tags: ['quotidien', 'repères', 'vivre avec'],
        mood: 'temoignage',
        cover: { ...DEFAULT_COVER },
        readingTimeMinutes: computeReadingTime(blocks),
        status: 'published',
        featured: true,
        showSupportBanner: false,
        authorNote: 'Bienvenue dans cet espace de lecture et de respiration.',
        blocks,
        createdAt: now,
        updatedAt: now,
        publishedAt: now,
      },
    ],
  };
}

const locksByDir = new Map();
let activePaths = null;
let backupSeq = 0;

function withWriteLock(dataDir, task) {
  const key = path.resolve(dataDir);
  const prev = locksByDir.get(key) || Promise.resolve();
  const current = prev.then(() => task(), () => task());
  const settled = current.catch(() => {});
  locksByDir.set(key, settled);
  return current;
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  const handle = await fs.open(tmpPath, 'w');
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err) {
      if ((err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
        continue;
      }
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }
}

async function readJsonFile(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

function buildPaths(options = {}) {
  const cfg = loadConfig(options);
  return {
    dataDir: cfg.dataDir,
    uploadsDir: cfg.uploadsDir,
    backupsDir: cfg.backupsDir,
    articlesFile: cfg.articlesFile,
    siteFile: cfg.siteFile,
    maxBackups: cfg.maxBackups,
    emptySeed: Boolean(options && options.emptySeed),
  };
}

async function ensureStoreReady() {
  if (!activePaths) {
    return initStore();
  }
  const hasSite = await fileExists(activePaths.siteFile);
  const hasArticles = await fileExists(activePaths.articlesFile);
  if (!hasSite || !hasArticles) {
    return initStore({ dataDir: activePaths.dataDir, maxBackups: activePaths.maxBackups });
  }
  return activePaths;
}

export async function initStore(options = {}) {
  const paths = buildPaths(options);

  await withWriteLock(paths.dataDir, async () => {
    await fs.mkdir(paths.dataDir, { recursive: true });
    await fs.mkdir(paths.uploadsDir, { recursive: true });
    await fs.mkdir(paths.backupsDir, { recursive: true });

    if (!(await fileExists(paths.siteFile))) {
      let seededSite = null;
      if (options && options.projectRoot && !paths.emptySeed) {
        const canonicalSitePath = path.join(options.projectRoot, 'data', 'site.json');
        if (await fileExists(canonicalSitePath)) {
          seededSite = await readJsonFile(canonicalSitePath).catch(() => null);
        }
      }
      await atomicWriteJson(paths.siteFile, seededSite || createDefaultSite());
    }

    if (!(await fileExists(paths.articlesFile))) {
      let initialArticles = null;
      if (paths.emptySeed) {
        initialArticles = { version: 1, articles: [] };
      } else if (options && options.projectRoot) {
        const canonicalArticlesPath = path.join(options.projectRoot, 'data', 'articles.json');
        if (await fileExists(canonicalArticlesPath)) {
          initialArticles = await readJsonFile(canonicalArticlesPath).catch(() => null);
        }
      }
      await atomicWriteJson(paths.articlesFile, initialArticles || createFallbackStarterArticle());
    }

    activePaths = paths;
  });

  return {
    dataDir: paths.dataDir,
    uploadsDir: paths.uploadsDir,
    backupsDir: paths.backupsDir,
    articlesFile: paths.articlesFile,
    siteFile: paths.siteFile,
  };
}

async function readSiteUnlocked(paths) {
  const site = await readJsonFile(paths.siteFile);
  if (!site || typeof site !== 'object') {
    return createDefaultSite();
  }
  if (!Array.isArray(site.categories) || site.categories.length === 0) {
    site.categories = DEFAULT_CATEGORIES.map((c) => ({ ...c }));
  }
  // Réglages ajoutés le 28/11/2026 : toujours complets, même pour un ancien fichier.
  site.publication = normalizeRhythm(site.publication);
  site.reseaux = normalizeSocialSettings({}, site.reseaux);
  return site;
}

async function readArticlesUnlocked(paths) {
  const data = await readJsonFile(paths.articlesFile);
  if (!data || !Array.isArray(data.articles)) {
    return { version: 1, articles: [] };
  }
  return { version: 1, articles: data.articles };
}

async function createRollingBackupUnlocked(paths) {
  const hasSite = await fileExists(paths.siteFile);
  const hasArticles = await fileExists(paths.articlesFile);
  if (!hasSite && !hasArticles) {
    return null;
  }

  const site = hasSite ? await readSiteUnlocked(paths) : createDefaultSite();
  const articlesDoc = hasArticles ? await readArticlesUnlocked(paths) : { version: 1, articles: [] };

  const createdAt = new Date().toISOString();
  const isoSafe = createdAt.replace(/[:.]/g, '-');
  backupSeq = (backupSeq + 1) % 10000;
  const seqStr = String(backupSeq).padStart(4, '0');
  const shortId = crypto.randomUUID().slice(0, 8);
  const filename = `backup-${isoSafe}-${seqStr}-${shortId}.json`;
  const backupPath = path.join(paths.backupsDir, filename);

  await atomicWriteJson(backupPath, {
    version: 1,
    createdAt,
    site,
    articles: articlesDoc.articles,
  });

  const entries = await fs.readdir(paths.backupsDir, { withFileTypes: true }).catch(() => []);
  const backupFiles = entries
    .filter((entry) => entry.isFile() && BACKUP_FILENAME_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));

  const excess = backupFiles.slice(paths.maxBackups);
  for (const oldFile of excess) {
    await fs.unlink(path.join(paths.backupsDir, oldFile)).catch(() => {});
  }

  return filename;
}

function normalizeString(value, maxLen = 5000) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, maxLen);
}

function normalizeBlocks(rawBlocks, { allowEmpty = false } = {}) {
  if (!Array.isArray(rawBlocks)) {
    if (allowEmpty) {
      return [];
    }
    throw new StoreError(400, 'Votre article doit contenir au moins un paragraphe, un titre, une citation ou une image.');
  }

  const normalized = [];
  for (const raw of rawBlocks) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const type = typeof raw.type === 'string' ? raw.type.trim() : '';
    if (!VALID_BLOCK_TYPES.has(type)) {
      throw new StoreError(400, "Un élément de votre texte utilise un format non reconnu.");
    }

    const id = normalizeString(raw.id, 100) || crypto.randomUUID();

    if (type === 'paragraph' || type === 'heading') {
      const text = normalizeString(raw.text, 20000);
      if (!text) {
        continue;
      }
      normalized.push({ id, type, text });
    } else if (type === 'quote') {
      const text = normalizeString(raw.text, 10000);
      if (!text) {
        continue;
      }
      const attribution = normalizeString(raw.attribution, 300);
      normalized.push({ id, type, text, attribution });
    } else if (type === 'callout') {
      const title = normalizeString(raw.title, 300);
      const text = normalizeString(raw.text, 10000);
      if (!title && !text) {
        continue;
      }
      normalized.push({ id, type, title, text });
    } else if (type === 'list') {
      const items = Array.isArray(raw.items)
        ? raw.items.map((item) => normalizeString(item, 2000)).filter(Boolean)
        : [];
      if (items.length === 0) {
        continue;
      }
      normalized.push({ id, type, items });
    } else if (type === 'image') {
      const safeUrl = sanitizeUrl(raw.url, { allowExternal: false }) || '';
      const caption = normalizeString(raw.caption, 500);
      const alt = normalizeString(raw.alt, 500);
      normalized.push({ id, type, url: safeUrl, caption, alt });
    }
  }

  if (!allowEmpty && normalized.length === 0) {
    throw new StoreError(400, 'Votre article doit contenir au moins un paragraphe, un titre, une citation ou une image.');
  }

  return normalized;
}

function normalizeCover(rawCover, existingCover) {
  if (rawCover === undefined) {
    return existingCover ? { ...existingCover } : { ...DEFAULT_COVER };
  }
  if (!rawCover || typeof rawCover !== 'object') {
    throw new StoreError(400, "L'image de couverture choisie n'est pas valide.");
  }

  const type = rawCover.type === 'upload' ? 'upload' : 'preset';
  const presetId = normalizeString(rawCover.presetId, 100) || (type === 'preset' ? DEFAULT_COVER.presetId : '');
  const rawImageUrl = normalizeString(rawCover.imageUrl, 500);

  let imageUrl = '';
  if (rawImageUrl) {
    imageUrl = sanitizeUrl(rawImageUrl, { allowExternal: false, strictLocalAsset: true });
    if (!imageUrl) {
      throw new StoreError(400, "L'adresse de l'image n'est pas autorisée.");
    }
  } else if (type === 'preset') {
    imageUrl = `/assets/covers/${slugify(presetId, 'aube-terracotta')}.svg`;
  } else {
    throw new StoreError(400, "L'adresse de l'image n'est pas autorisée.");
  }

  const alt = normalizeString(rawCover.alt, 500);
  return { type, presetId, imageUrl, alt };
}

function normalizeTags(rawTags, existingTags = []) {
  if (rawTags === undefined) {
    return Array.isArray(existingTags) ? [...existingTags] : [];
  }
  if (!Array.isArray(rawTags)) {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const tag of rawTags) {
    const clean = normalizeString(tag, 60);
    if (!clean) {
      continue;
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
    if (out.length >= 20) {
      break;
    }
  }
  return out;
}

function deriveExcerpt(explicitExcerpt, blocks) {
  if (explicitExcerpt) {
    return explicitExcerpt;
  }
  for (const block of blocks) {
    const candidate = block.text || (Array.isArray(block.items) ? block.items[0] : '');
    if (candidate) {
      if (candidate.length <= 180) {
        return candidate;
      }
      return `${candidate.slice(0, 177).trimEnd()}...`;
    }
  }
  return '';
}

function deduplicateSlug(baseSlug, articles, excludeId = null) {
  const used = new Set([
    'admin',
    'api',
    ...articles
      .filter((a) => a.id !== excludeId)
      .map((a) => a.slug),
  ]);
  if (!used.has(baseSlug)) {
    return baseSlug;
  }
  let counter = 2;
  while (used.has(`${baseSlug}-${counter}`)) {
    counter += 1;
  }
  return `${baseSlug}-${counter}`;
}

function normalizeArticlePayload(payload, site, existingArticles, existingArticle = null) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new StoreError(400, 'Les informations de l’article sont incomplètes.');
  }

  const title = payload.title !== undefined
    ? normalizeString(payload.title, 200)
    : (existingArticle ? existingArticle.title : '');
  if (!title) {
    throw new StoreError(400, 'Veuillez donner un titre à votre article.');
  }

  const validCategorySlugs = new Set((site.categories || DEFAULT_CATEGORIES).map((c) => c.slug));
  const category = payload.category !== undefined
    ? normalizeString(payload.category, 100)
    : (existingArticle ? existingArticle.category : 'vivre-avec');
  if (!validCategorySlugs.has(category)) {
    throw new StoreError(400, "La thématique choisie n'est pas valide.");
  }

  const mood = payload.mood !== undefined
    ? normalizeString(payload.mood, 60)
    : (existingArticle ? existingArticle.mood : 'temoignage');
  if (!VALID_MOODS.has(mood)) {
    throw new StoreError(400, "Le ton choisi pour l'article n'est pas valide.");
  }

  const status = payload.status !== undefined
    ? normalizeString(payload.status, 30)
    : (existingArticle ? existingArticle.status : 'draft');
  if (!VALID_STATUSES.has(status)) {
    throw new StoreError(400, "Le choix de publication n'est pas valide.");
  }

  const blocks = payload.blocks !== undefined
    ? normalizeBlocks(payload.blocks, { allowEmpty: false })
    : normalizeBlocks(existingArticle ? existingArticle.blocks : [], { allowEmpty: false });

  const subtitle = payload.subtitle !== undefined
    ? normalizeString(payload.subtitle, 300)
    : (existingArticle ? existingArticle.subtitle : '');

  const rawExcerpt = payload.excerpt !== undefined
    ? normalizeString(payload.excerpt, 500)
    : (existingArticle ? existingArticle.excerpt : '');
  const excerpt = deriveExcerpt(rawExcerpt, blocks);

  const tags = normalizeTags(payload.tags, existingArticle ? existingArticle.tags : []);
  const cover = normalizeCover(payload.cover, existingArticle ? existingArticle.cover : null);

  const featured = payload.featured !== undefined
    ? Boolean(payload.featured)
    : (existingArticle ? Boolean(existingArticle.featured) : false);

  const showSupportBanner = payload.showSupportBanner !== undefined
    ? Boolean(payload.showSupportBanner)
    : (existingArticle ? Boolean(existingArticle.showSupportBanner) : false);

  const authorNote = payload.authorNote !== undefined
    ? normalizeString(payload.authorNote, 1000)
    : (existingArticle ? existingArticle.authorNote : '');

  let slug;
  if (existingArticle) {
    const requestedSlug = payload.slug !== undefined ? normalizeString(payload.slug, 150) : '';
    if (requestedSlug) {
      slug = deduplicateSlug(slugify(requestedSlug, 'article'), existingArticles, existingArticle.id);
    } else {
      slug = existingArticle.slug;
    }
  } else {
    const baseSlug = slugify(normalizeString(payload.slug, 150) || title, 'article');
    slug = deduplicateSlug(baseSlug, existingArticles, null);
  }

  const now = new Date().toISOString();
  const createdAt = existingArticle ? existingArticle.createdAt : now;
  let publishedAt = null;
  let publishAt = null;
  if (status === 'scheduled') {
    const rawPublishAt = payload.publishAt !== undefined
      ? payload.publishAt
      : (existingArticle ? existingArticle.publishAt : null);
    publishAt = parsePublishAt(rawPublishAt);
    if (!publishAt) {
      throw new StoreError(400, 'Choisissez la date et l’heure de publication de cet article.');
    }
    publishedAt = publishAt;
  } else if (status === 'published') {
    if (existingArticle && existingArticle.status === 'published' && existingArticle.publishedAt) {
      publishedAt = existingArticle.publishedAt;
    } else if (existingArticle && existingArticle.status === 'scheduled' && existingArticle.publishAt
      && Date.parse(existingArticle.publishAt) <= Date.now()) {
      // Programmé puis arrivé à son heure : il garde sa date de publication prévue.
      publishedAt = existingArticle.publishAt;
    } else {
      publishedAt = now;
    }
  }

  return {
    id: existingArticle ? existingArticle.id : crypto.randomUUID(),
    slug,
    title,
    subtitle,
    excerpt,
    category,
    tags,
    mood,
    cover,
    readingTimeMinutes: computeReadingTime(blocks),
    status,
    featured,
    showSupportBanner,
    authorNote,
    blocks,
    createdAt,
    updatedAt: now,
    publishedAt,
    publishAt,
    // L'annonce sur les réseaux se gère à part (updateAnnouncement) : l'atelier ne l'écrase pas.
    ...(existingArticle && existingArticle.annonce ? { annonce: existingArticle.annonce } : {}),
  };
}

function normalizeSearchText(str) {
  return String(str || '')
    .replace(/[œŒ]/g, 'oe')
    .replace(/[æÆ]/g, 'ae')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function articleMatchesQuery(article, normalizedQuery) {
  const haystack = [
    article.title,
    article.subtitle,
    article.excerpt,
    article.authorNote,
    ...(Array.isArray(article.tags) ? article.tags : []),
    ...(Array.isArray(article.blocks)
      ? article.blocks.flatMap((b) => [b.text, b.title, b.attribution, ...(Array.isArray(b.items) ? b.items : [])])
      : []),
  ]
    .filter(Boolean)
    .map(normalizeSearchText)
    .join(' ');

  return haystack.includes(normalizedQuery);
}

function sortArticlesDeterministically(articles) {
  return [...articles].sort((a, b) => {
    const aPrimary = Date.parse(a.publishedAt || a.updatedAt || a.createdAt || 0) || 0;
    const bPrimary = Date.parse(b.publishedAt || b.updatedAt || b.createdAt || 0) || 0;
    if (bPrimary !== aPrimary) {
      return bPrimary - aPrimary;
    }
    const aUpdated = Date.parse(a.updatedAt || a.createdAt || 0) || 0;
    const bUpdated = Date.parse(b.updatedAt || b.createdAt || 0) || 0;
    if (bUpdated !== aUpdated) {
      return bUpdated - aUpdated;
    }
    return String(a.id).localeCompare(String(b.id));
  });
}

export async function getSite() {
  const paths = await ensureStoreReady();
  const site = await readSiteUnlocked(paths);
  return structuredClone(site);
}

export async function updateSite(payload) {
  const paths = await ensureStoreReady();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new StoreError(400, 'Les réglages envoyés ne sont pas valides.');
  }

  return withWriteLock(paths.dataDir, async () => {
    const current = await readSiteUnlocked(paths);

    const blogTitle = payload.blogTitle !== undefined
      ? normalizeString(payload.blogTitle, 160)
      : current.blogTitle;
    if (!blogTitle) {
      throw new StoreError(400, 'Veuillez indiquer le titre de votre blog.');
    }

    const tagline = payload.tagline !== undefined
      ? normalizeString(payload.tagline, 400)
      : (current.tagline || '');
    const authorName = payload.authorName !== undefined
      ? normalizeString(payload.authorName, 120)
      : (current.authorName || '');
    const authorRole = payload.authorRole !== undefined
      ? normalizeString(payload.authorRole, 120)
      : (current.authorRole || '');
    const authorBio = payload.authorBio !== undefined
      ? normalizeString(payload.authorBio, 2000)
      : (current.authorBio || '');
    const aboutTitle = payload.aboutTitle !== undefined
      ? normalizeString(payload.aboutTitle, 200)
      : (current.aboutTitle || 'Mon parcours');
    const aboutBlocks = payload.aboutBlocks !== undefined
      ? normalizeBlocks(payload.aboutBlocks, { allowEmpty: true })
      : (Array.isArray(current.aboutBlocks) ? structuredClone(current.aboutBlocks) : []);

    let publicUrl = current.publicUrl || '';
    if (payload.publicUrl !== undefined) {
      const raw = normalizeString(payload.publicUrl, 300);
      publicUrl = raw ? normalizePublicUrl(raw) : '';
      if (raw && !publicUrl) {
        throw new StoreError(400, "L'adresse du blog en ligne doit commencer par https:// et ne contenir aucun espace.");
      }
    }

    let contactEmail = current.contactEmail || '';
    if (payload.contactEmail !== undefined) {
      contactEmail = normalizeString(payload.contactEmail, 200);
      if (contactEmail && !CONTACT_EMAIL_RE.test(contactEmail)) {
        throw new StoreError(400, "L'adresse e-mail de contact n'est pas valide.");
      }
    }

    const publication = payload.publication !== undefined
      ? normalizeRhythm(payload.publication)
      : normalizeRhythm(current.publication);

    const reseaux = normalizeSocialSettings(
      payload.reseaux,
      current.reseaux,
      (message) => new StoreError(400, message)
    );

    const nextSite = {
      version: 1,
      blogTitle,
      tagline,
      authorName,
      authorRole,
      authorBio,
      aboutTitle,
      publicUrl,
      contactEmail,
      publication,
      reseaux,
      aboutBlocks,
      // Les pages modifiées depuis « Mes pages » se gardent telles quelles (updatePage).
      ...(current.pages && typeof current.pages === 'object' ? { pages: structuredClone(current.pages) } : {}),
      categories: Array.isArray(current.categories) && current.categories.length > 0
        ? structuredClone(current.categories)
        : DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    };

    await createRollingBackupUnlocked(paths);
    await atomicWriteJson(paths.siteFile, nextSite);
    return structuredClone(nextSite);
  });
}

/**
 * Enregistre la version de l'autrice d'une page (« parcours », « comprendre », « associations ») :
 * la mention « texte d'exemple » disparaît de cette page. Pour « Mon parcours », le texte reste
 * dans aboutBlocks (le titre et la présentation se règlent dans les paramètres).
 */
export async function updatePage(key, payload) {
  const paths = await ensureStoreReady();
  if (!PAGE_KEYS.includes(key)) {
    throw new StoreError(404, 'Cette page n’existe pas.');
  }
  return withWriteLock(paths.dataDir, async () => {
    const current = await readSiteUnlocked(paths);
    const page = normalizePage(key, payload, {
      normalizeBlocks,
      makeError: (message) => new StoreError(400, message),
    });
    const pages = current.pages && typeof current.pages === 'object' ? { ...current.pages } : {};
    const nextSite = { ...current };
    if (key === 'parcours') {
      nextSite.aboutBlocks = page.blocs;
      pages.parcours = { personnalise: true };
    } else {
      pages[key] = page;
    }
    nextSite.pages = pages;
    await createRollingBackupUnlocked(paths);
    await atomicWriteJson(paths.siteFile, nextSite);
    return structuredClone(nextSite);
  });
}

export async function listArticles({ status, category, query, now = Date.now() } = {}) {
  const paths = await ensureStoreReady();
  const doc = await readArticlesUnlocked(paths);
  let results = doc.articles.map((article) => effectiveArticle(article, now));

  if (status && status !== 'all') {
    results = results.filter((a) => a.status === status);
  }

  if (category && category !== 'all') {
    results = results.filter((a) => a.category === category);
  }

  if (typeof query === 'string' && query.trim()) {
    const normalizedQuery = normalizeSearchText(query.trim());
    results = results.filter((a) => articleMatchesQuery(a, normalizedQuery));
  }

  return structuredClone(sortArticlesDeterministically(results));
}

export async function getArticleById(id) {
  if (typeof id !== 'string' || !id.trim()) {
    return null;
  }
  const paths = await ensureStoreReady();
  const doc = await readArticlesUnlocked(paths);
  const found = doc.articles.find((a) => a.id === id);
  return found ? structuredClone(found) : null;
}

export async function getArticleBySlug(slug) {
  if (typeof slug !== 'string' || !slug.trim()) {
    return null;
  }
  const paths = await ensureStoreReady();
  const doc = await readArticlesUnlocked(paths);
  const found = doc.articles.find((a) => a.slug === slug);
  return found ? structuredClone(effectiveArticle(found)) : null;
}

export async function createArticle(payload) {
  const paths = await ensureStoreReady();
  return withWriteLock(paths.dataDir, async () => {
    const site = await readSiteUnlocked(paths);
    const doc = await readArticlesUnlocked(paths);
    const article = normalizeArticlePayload(payload, site, doc.articles, null);

    await createRollingBackupUnlocked(paths);
    const nextDoc = {
      version: 1,
      articles: [...doc.articles, article],
    };
    await atomicWriteJson(paths.articlesFile, nextDoc);
    return structuredClone(article);
  });
}

export async function updateArticle(id, payload) {
  const paths = await ensureStoreReady();
  if (typeof id !== 'string' || !id.trim()) {
    throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
  }

  return withWriteLock(paths.dataDir, async () => {
    const site = await readSiteUnlocked(paths);
    const doc = await readArticlesUnlocked(paths);
    const index = doc.articles.findIndex((a) => a.id === id);
    if (index === -1) {
      throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
    }

    const updated = normalizeArticlePayload(payload, site, doc.articles, doc.articles[index]);
    await createRollingBackupUnlocked(paths);

    const nextArticles = [...doc.articles];
    nextArticles[index] = updated;
    await atomicWriteJson(paths.articlesFile, { version: 1, articles: nextArticles });
    return structuredClone(updated);
  });
}

export async function setArticleStatus(id, status, publishAtInput = undefined) {
  const paths = await ensureStoreReady();
  const cleanStatus = typeof status === 'string' ? status.trim() : '';
  if (!VALID_STATUSES.has(cleanStatus)) {
    throw new StoreError(400, "Le choix de publication n'est pas valide.");
  }
  if (typeof id !== 'string' || !id.trim()) {
    throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
  }

  return withWriteLock(paths.dataDir, async () => {
    const doc = await readArticlesUnlocked(paths);
    const index = doc.articles.findIndex((a) => a.id === id);
    if (index === -1) {
      throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
    }

    const existing = doc.articles[index];
    const now = new Date().toISOString();
    let publishedAt = null;
    let publishAt = null;
    if (cleanStatus === 'scheduled') {
      publishAt = parsePublishAt(publishAtInput !== undefined ? publishAtInput : existing.publishAt);
      if (!publishAt) {
        throw new StoreError(400, 'Choisissez la date et l’heure de publication de cet article.');
      }
      publishedAt = publishAt;
    } else if (cleanStatus === 'published') {
      const current = effectiveArticle(existing);
      publishedAt = current.status === 'published' && current.publishedAt
        ? current.publishedAt
        : now;
    }

    const updated = {
      ...existing,
      status: cleanStatus,
      updatedAt: now,
      publishedAt,
      publishAt,
    };

    await createRollingBackupUnlocked(paths);
    const nextArticles = [...doc.articles];
    nextArticles[index] = updated;
    await atomicWriteJson(paths.articlesFile, { version: 1, articles: nextArticles });
    return structuredClone(updated);
  });
}

/**
 * Modifie l'annonce d'un article (textes, diapositives, images, validation) ou y note un envoi
 * (« envoi » : { reseau, resultat }) ou un partage fait à la main (« partage » : { cible }).
 * Ne touche jamais au texte de l'article ni à sa date de mise à jour.
 */
export async function updateAnnouncement(id, patch = {}) {
  const paths = await ensureStoreReady();
  if (typeof id !== 'string' || !id.trim()) {
    throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
  }
  return withWriteLock(paths.dataDir, async () => {
    const doc = await readArticlesUnlocked(paths);
    const index = doc.articles.findIndex((a) => a.id === id);
    if (index === -1) {
      throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
    }
    const article = doc.articles[index];
    if (isSeededSampleArticle(article) && (patch.active || patch.envoi || patch.partage)) {
      throw new StoreError(400, "Les textes d'exemple ne s'annoncent pas sur les réseaux.");
    }
    const now = new Date();
    const annonce = applyAnnouncementPatch(article, patch, now);
    if (patch.envoi && typeof patch.envoi === 'object' && typeof patch.envoi.reseau === 'string') {
      annonce.envois[patch.envoi.reseau] = { ...patch.envoi.resultat, date: now.toISOString() };
    }
    if (patch.partage && typeof patch.partage === 'object' && typeof patch.partage.cible === 'string') {
      annonce.partages = [...annonce.partages, { cible: patch.partage.cible.slice(0, 80), date: now.toISOString() }];
    }
    const nextArticles = [...doc.articles];
    nextArticles[index] = { ...article, annonce };
    await atomicWriteJson(paths.articlesFile, { version: 1, articles: nextArticles });
    return structuredClone(nextArticles[index]);
  });
}

export async function deleteArticle(id) {
  const paths = await ensureStoreReady();
  if (typeof id !== 'string' || !id.trim()) {
    throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
  }

  return withWriteLock(paths.dataDir, async () => {
    const doc = await readArticlesUnlocked(paths);
    const index = doc.articles.findIndex((a) => a.id === id);
    if (index === -1) {
      throw new StoreError(404, 'Cet article est introuvable ou a peut-être été supprimé.');
    }

    await createRollingBackupUnlocked(paths);
    const nextArticles = doc.articles.filter((a) => a.id !== id);
    await atomicWriteJson(paths.articlesFile, { version: 1, articles: nextArticles });
    return { ok: true, id };
  });
}

export async function listBackups() {
  const paths = await ensureStoreReady();
  const entries = await fs.readdir(paths.backupsDir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((entry) => entry.isFile() && BACKUP_FILENAME_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));

  const backups = [];
  for (const filename of names) {
    const fullPath = path.join(paths.backupsDir, filename);
    const stat = await fs.stat(fullPath).catch(() => null);
    if (!stat) {
      continue;
    }
    backups.push({
      filename,
      createdAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
    });
  }
  return backups;
}

export async function restoreBackup(filename) {
  const paths = await ensureStoreReady();
  if (
    typeof filename !== 'string' ||
    filename !== path.basename(filename) ||
    !BACKUP_FILENAME_RE.test(filename)
  ) {
    throw new StoreError(400, "Cette sauvegarde n'est pas reconnue.");
  }

  const resolvedBackup = safeResolvePath(paths.backupsDir, filename);
  if (!resolvedBackup) {
    throw new StoreError(400, "Cette sauvegarde n'est pas reconnue.");
  }

  return withWriteLock(paths.dataDir, async () => {
    let snapshot;
    try {
      snapshot = await readJsonFile(resolvedBackup);
    } catch {
      throw new StoreError(404, 'Cette sauvegarde est introuvable ou endommagée.');
    }

    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      !snapshot.site ||
      typeof snapshot.site !== 'object' ||
      !Array.isArray(snapshot.articles)
    ) {
      throw new StoreError(400, "Le contenu de cette sauvegarde n'est pas valide.");
    }

    await createRollingBackupUnlocked(paths);

    const restoredSite = {
      ...createDefaultSite(),
      ...snapshot.site,
      version: 1,
      categories: Array.isArray(snapshot.site.categories) && snapshot.site.categories.length > 0
        ? snapshot.site.categories
        : DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    };
    const restoredArticles = {
      version: 1,
      articles: snapshot.articles,
    };

    await atomicWriteJson(paths.siteFile, restoredSite);
    await atomicWriteJson(paths.articlesFile, restoredArticles);

    return {
      ok: true,
      restoredFrom: filename,
      articleCount: restoredArticles.articles.length,
    };
  });
}

export async function exportBackupBundle() {
  const paths = await ensureStoreReady();
  const site = await readSiteUnlocked(paths);
  const doc = await readArticlesUnlocked(paths);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    site: structuredClone(site),
    articles: structuredClone(doc.articles),
  };
}
