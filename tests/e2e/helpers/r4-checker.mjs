import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * R4 discretion scanner & R3 plain-French jargon scanner.
 * All R4 prohibited tokens are stored exclusively as numeric char-code arrays
 * and decoded in memory at runtime so this file itself never contains literal prohibited strings.
 */

const R4_RULE_SPECS = [
  // Multi-word and tool/brand tokens (decoded strictly at runtime)
  { codes: [118, 105, 98, 101, 32, 99, 111, 100, 105, 110, 103], wordBoundary: false },
  { codes: [118, 105, 98, 101, 99, 111, 100, 105, 110, 103], wordBoundary: false },
  { codes: [118, 105, 98, 101, 45, 99, 111, 100, 105, 110, 103], wordBoundary: false },
  { codes: [103, 101, 110, 101, 114, 101, 32, 112, 97, 114, 32, 105, 97], wordBoundary: false },
  { codes: [103, 101, 110, 101, 114, 97, 116, 101, 100, 32, 98, 121, 32, 97, 105], wordBoundary: false },
  { codes: [105, 110, 116, 101, 108, 108, 105, 103, 101, 110, 99, 101, 32, 97, 114, 116, 105, 102, 105, 99, 105, 101, 108, 108, 101], wordBoundary: false },
  { codes: [97, 114, 116, 105, 102, 105, 99, 105, 97, 108, 32, 105, 110, 116, 101, 108, 108, 105, 103, 101, 110, 99, 101], wordBoundary: false },
  { codes: [99, 104, 97, 116, 103, 112, 116], wordBoundary: false },
  { codes: [99, 108, 97, 117, 100, 101], wordBoundary: true },
  { codes: [103, 101, 109, 105, 110, 105], wordBoundary: true },
  { codes: [111, 112, 101, 110, 97, 105], wordBoundary: false },
  { codes: [97, 110, 116, 104, 114, 111, 112, 105, 99], wordBoundary: false },
  { codes: [99, 111, 112, 105, 108, 111, 116], wordBoundary: false },
  { codes: [101, 110, 118, 97, 116, 111], wordBoundary: false },
  { codes: [99, 111, 100, 101, 99, 97, 110, 121, 111, 110], wordBoundary: false },
  { codes: [99, 111, 100, 101, 32, 99, 97, 110, 121, 111, 110], wordBoundary: false },
  { codes: [116, 104, 101, 109, 101, 102, 111, 114, 101, 115, 116], wordBoundary: false },
  { codes: [108, 108, 109], wordBoundary: true },
  { codes: [105, 97], wordBoundary: true },
  { codes: [97, 105], wordBoundary: true, frenchElisionSafe: true },
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildR4Matchers() {
  return R4_RULE_SPECS.map((spec, index) => {
    const raw = String.fromCharCode(...spec.codes);
    const escaped = escapeRegex(raw);
    let pattern;
    if (spec.wordBoundary) {
      if (spec.frenchElisionSafe) {
        pattern = `(?<!(?:^|[^a-zA-Z0-9_À-ÿ])(?:j|n|m|t|l|qu)['’])(?<![a-zA-Z0-9_À-ÿ])${escaped}(?![a-zA-Z0-9_À-ÿ])`;
      } else {
        pattern = `(?<![a-zA-Z0-9_À-ÿ])${escaped}(?![a-zA-Z0-9_À-ÿ])`;
      }
    } else {
      pattern = escaped;
    }
    return {
      ruleId: `R4-${String(index + 1).padStart(2, '0')}`,
      regex: new RegExp(pattern, 'gi'),
    };
  });
}

function stripAccents(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Dossiers propres à l'ordinateur, hors du dépôt : vraies données, contenu envoyé, clés, site
// construit. Ce ne sont pas des fichiers du projet (et les textes de l'autrice y sont libres).
const LOCAL_DIRS = ['.donnees', '.contenu', '.local', '.site-en-ligne'];
const DEFAULT_IGNORED_DIRS = new Set(['node_modules', '.git', 'backups', 'export', ...LOCAL_DIRS]);

/**
 * Exception unique à la règle R4, accordée par William le 28/11/2026 et étendue le 29/11 à la
 * transcription du mode vocal : le fichier qui appelle ces services automatiques doit écrire leur
 * adresse et le nom de leurs modèles. Chemin relatif
 * à la racine du projet. « strict: true » la retire (pour vérifier qu'elle reste seule).
 */
export const R4_ALLOWED_FILES = Object.freeze(['src/redaction.js']);
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.pdf',
  '.zip',
]);

export function scanTextForR4(text, sourceLabel = '<text>') {
  const matchers = buildR4Matchers();
  const rawContent = String(text || '');
  const normalizedContent = stripAccents(rawContent);
  const hits = [];

  for (const matcher of matchers) {
    matcher.regex.lastIndex = 0;
    const rawMatch = matcher.regex.exec(rawContent);
    if (rawMatch) {
      hits.push({
        source: sourceLabel,
        ruleId: matcher.ruleId,
        index: rawMatch.index,
        snippet: rawContent.slice(Math.max(0, rawMatch.index - 20), rawMatch.index + 30).replace(/\s+/g, ' '),
      });
      continue;
    }
    matcher.regex.lastIndex = 0;
    const normMatch = matcher.regex.exec(normalizedContent);
    if (normMatch) {
      hits.push({
        source: sourceLabel,
        ruleId: matcher.ruleId,
        index: normMatch.index,
        snippet: normalizedContent
          .slice(Math.max(0, normMatch.index - 20), normMatch.index + 30)
          .replace(/\s+/g, ' '),
      });
    }
  }
  return hits;
}

export async function walkTextFiles(rootDir, options = {}) {
  const ignoredDirs = new Set([...(options.ignoredDirs || DEFAULT_IGNORED_DIRS), ...LOCAL_DIRS]);
  if (options.includeExport) {
    ignoredDirs.delete('export');
  }
  const files = [];

  async function walk(currentDir) {
    if (!fs.existsSync(currentDir)) return;
    const entries = await fsp.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (ignoredDirs.has(entry.name)) continue;
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (BINARY_EXTENSIONS.has(ext)) continue;
        files.push(fullPath);
      }
    }
  }

  await walk(rootDir);
  return files;
}

export async function runR4Audit(targetDir, options = {}) {
  const files = await walkTextFiles(targetDir, options);
  // Exceptions accordées nommément (chemins relatifs, séparateur « / »).
  const allowed = new Set(options.strict ? [] : (options.allowedFiles || R4_ALLOWED_FILES));
  const violations = [];
  for (const filePath of files) {
    const content = await fsp.readFile(filePath, 'utf8');
    const rel = path.relative(targetDir, filePath) || path.basename(filePath);
    if (allowed.has(rel.split(path.sep).join('/'))) continue;
    const hits = scanTextForR4(content, rel);
    violations.push(...hits);
  }
  return {
    scannedFiles: files.length,
    violations,
  };
}

// R3 forbidden technical jargon inside /admin and Guide-Autrice.html
const R3_FORBIDDEN_TERMS = [
  { label: 'slug', regex: /\bslug\b/i },
  { label: 'markdown', regex: /\bmarkdown\b/i },
  { label: 'HTML', regex: /\bhtml\b/i },
  { label: 'JSON', regex: /\bjson\b/i },
  { label: 'SQLite', regex: /\bsqlite\b/i },
  { label: 'base de données', regex: /base de donn[eé]es/i },
  { label: 'serveur', regex: /\bserveur\b/i },
  { label: 'port', regex: /\bport\b/i },
  { label: 'localhost', regex: /\blocalhost\b/i },
  { label: 'terminal', regex: /\bterminal\b/i },
  { label: 'commande', regex: /\bcommande\b/i },
  { label: 'npm', regex: /\bnpm\b/i },
  { label: 'node', regex: /\bnode\b/i },
  { label: 'build', regex: /\bbuild\b/i },
  { label: 'draft', regex: /\bdraft\b/i },
  { label: 'status', regex: /\bstatus\b/i },
  { label: 'CRUD', regex: /\bcrud\b/i },
];

export function scanTextForR3Jargon(visibleText, sourceLabel = '<ui>') {
  const text = String(visibleText || '');
  const violations = [];
  for (const term of R3_FORBIDDEN_TERMS) {
    const match = term.regex.exec(text);
    if (match) {
      violations.push({
        source: sourceLabel,
        term: term.label,
        snippet: text.slice(Math.max(0, match.index - 20), match.index + 30).replace(/\s+/g, ' '),
      });
    }
  }
  return violations;
}
