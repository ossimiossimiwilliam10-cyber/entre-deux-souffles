/**
 * Utilitaires de sécurité, d'assainissement des entrées et de typographie française.
 *
 * Garanties :
 * - Échappement systématique des caractères spéciaux pour neutraliser toute injection.
 * - Filtrage strict des adresses d'illustrations (interdiction des schémas exécutables).
 * - Génération d'identifiants d'adresse lisibles (gestion des accents et ligatures œ/æ).
 * - Protection contre la traversée d'arborescence (path traversal) et les octets nuls.
 */
import path from 'node:path';

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

export function escapeHtml(str) {
  if (str === null || str === undefined) {
    return '';
  }
  return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function sanitizeUrl(url, options = {}) {
  if (typeof url !== 'string') {
    return '';
  }

  const cleaned = url.replace(CONTROL_CHARS_RE, '').trim();
  if (!cleaned || cleaned.includes('\\') || cleaned.startsWith('//')) {
    return '';
  }

  if (cleaned.startsWith('/uploads/') || cleaned.startsWith('/assets/')) {
    if (/["'<>]/.test(cleaned) || /%252e|%252f|%255c/i.test(cleaned)) {
      return '';
    }

    const queryOrHashIdx = cleaned.search(/[?#]/);
    if (options.strictLocalAsset && queryOrHashIdx !== -1) {
      return '';
    }

    const pathPart = queryOrHashIdx === -1 ? cleaned : cleaned.slice(0, queryOrHashIdx);
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathPart);
    } catch {
      return '';
    }

    if (
      decodedPath.includes('\\') ||
      decodedPath.includes('\0') ||
      /["'<>]/.test(decodedPath) ||
      /%2e|%2f|%5c/i.test(decodedPath)
    ) {
      return '';
    }

    const rawSegments = pathPart.split('/').filter(Boolean);
    const decodedSegments = decodedPath.split('/').filter(Boolean);
    if (
      rawSegments.some((seg) => seg === '.' || seg === '..') ||
      decodedSegments.some((seg) => seg === '.' || seg === '..')
    ) {
      return '';
    }

    const normalized = path.posix.normalize(pathPart);
    if (!normalized.startsWith('/uploads/') && !normalized.startsWith('/assets/')) {
      return '';
    }

    return cleaned;
  }

  if (options.allowExternal !== false && /^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        return parsed.href;
      }
    } catch {
      return '';
    }
  }

  return '';
}

export function formatInlineText(str, options = {}) {
  let out = escapeHtml(str);
  if (!out) {
    return '';
  }

  // Restore exact attribute-free <strong> and <em> pairs only (up to 2 passes for simple nesting).
  for (let pass = 0; pass < 2; pass += 1) {
    out = out
      .replace(/&lt;strong&gt;((?:(?!&lt;\/?strong&gt;)[\s\S])*?)&lt;\/strong&gt;/g, '<strong>$1</strong>')
      .replace(/&lt;em&gt;((?:(?!&lt;\/?em&gt;)[\s\S])*?)&lt;\/em&gt;/g, '<em>$1</em>');
  }

  // Convert ***bold italic***, **bold**, and *italic* with whitespace boundaries and disjoint inner char classes.
  out = out.replace(/\*\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(
    /(?<!\*)\*\*([^\s*\n](?:(?:[^*\n]|(?<!\*)\*(?!\*))*?[^\s*\n])?)\*\*(?!\*)/g,
    '<strong>$1</strong>'
  );
  out = out.replace(/(?<!\*)\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*(?!\*)/g, '<em>$1</em>');

  if (options && options.lineBreaks) {
    out = out.replace(/\r?\n/g, '<br>');
  }

  return out;
}

export function slugify(text, fallback = 'article') {
  if (typeof text !== 'string') {
    return fallback;
  }

  let slug = text
    .replace(/[œŒ]/g, 'oe')
    .replace(/[æÆ]/g, 'ae')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (slug.length > 100) {
    slug = slug.slice(0, 100).replace(/-+$/g, '');
  }

  return slug || fallback;
}

export function isSafeSlug(slug) {
  return (
    typeof slug === 'string' &&
    slug.length > 0 &&
    slug.length <= 120 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) &&
    slug !== 'admin' &&
    slug !== 'api'
  );
}

export function computeReadingTime(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return 1;
  }

  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') {
      continue;
    }
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        if (typeof block.text === 'string' && block.text.trim()) {
          parts.push(block.text);
        }
        break;
      case 'quote':
        if (typeof block.text === 'string' && block.text.trim()) {
          parts.push(block.text);
        }
        if (typeof block.attribution === 'string' && block.attribution.trim()) {
          parts.push(block.attribution);
        }
        break;
      case 'callout':
        if (typeof block.title === 'string' && block.title.trim()) {
          parts.push(block.title);
        }
        if (typeof block.text === 'string' && block.text.trim()) {
          parts.push(block.text);
        }
        break;
      case 'list':
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (typeof item === 'string' && item.trim()) {
              parts.push(item);
            }
          }
        }
        break;
      default:
        break;
    }
  }

  const totalWords = parts
    .join(' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

  return Math.max(1, Math.ceil(totalWords / 200));
}

export function safeResolvePath(baseDir, userPath, options = {}) {
  if (typeof baseDir !== 'string' || typeof userPath !== 'string' || !baseDir || !userPath) {
    return null;
  }

  if (userPath.includes('\0')) {
    return null;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(userPath);
  } catch {
    return null;
  }

  if (!decoded || decoded.includes('\0')) {
    return null;
  }

  if (
    userPath.startsWith('/') ||
    userPath.startsWith('\\') ||
    /^[a-zA-Z]:/.test(userPath) ||
    decoded.startsWith('/') ||
    decoded.startsWith('\\') ||
    /^[a-zA-Z]:/.test(decoded)
  ) {
    return null;
  }

  if (decoded !== userPath && /%2e|%2f|%5c/i.test(decoded)) {
    return null;
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, decoded);
  const rel = path.relative(resolvedBase, resolvedTarget);

  if (
    (!options.allowBase && rel === '') ||
    rel === '..' ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    return null;
  }

  return resolvedTarget;
}
