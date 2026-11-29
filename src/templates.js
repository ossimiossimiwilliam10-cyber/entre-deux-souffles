/**
 * Moteur de gabarits éditoriaux (rendu côté serveur et prévisualisation dynamique).
 *
 * Ce module assemble les pages publiques du blog « Entre deux souffles » ainsi que
 * l'interface de l'Espace d'écriture (/admin) en appliquant un échappement strict
 * de toutes les chaînes dynamiques et le balisage explicite des contenus de démonstration.
 */
import { escapeHtml, formatInlineText, isSafeSlug, sanitizeUrl } from './sanitize.js';
import { hasRealPublishedArticle, isSeededSampleArticle } from './samples.js';
import { listedAccounts } from './comptes.js';
import { isPagePersonalized, pageContent } from './pages.js';
import { DAY_LABELS, formatSlot, normalizeRhythm } from './planning.js';
import { absoluteUrl, jsonLdScript, normalizePublicUrl } from './seo.js';

/**
 * Politique de contenu du site exporté (GitHub Pages ne permet pas d'en-têtes) : posée en balise
 * meta. « frame-ancestors » n'y est pas reconnu ; le reste protège comme sur le blog local.
 */
const STATIC_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/** « de » devant le nom de l'autrice, élidé devant une voyelle ou un h : « Mot d'Anne Princesse », « Mot de Claire ». */
function deNom(name) {
  return /^[aeiouyhàâäéèêëîïôöùûüÿæœ]/i.test(name) ? `d'${name}` : `de ${name}`;
}

function renderSamplePageNotice(contextLabel, authorName) {
  return `<aside class="sample-notice" aria-label="Note de maquette">
  <div class="sample-notice__badge">Contenu rédigé uniquement en guise d'exemple</div>
  <div class="sample-notice__text">${escapeHtml(contextLabel)} a été rédigé uniquement à titre d'exemple pour illustrer le rendu visuel et la mise en page dans le design. ${escapeHtml(authorName || 'Anne Princesse')} pourra librement modifier, remplacer ou supprimer ce contenu selon ses propres idées.</div>
</aside>`;
}

export const COVER_PRESETS = Object.freeze([
  {
    id: 'aube-terracotta',
    label: 'Aube terracotta',
    imageUrl: '/assets/covers/aube-terracotta.svg',
    alt: "Illustration d'une aube douce aux tons terre cuite et papier lin",
  },
  {
    id: 'vulgarisation-herbier',
    label: 'Herbier éditorial',
    imageUrl: '/assets/covers/vulgarisation-herbier.svg',
    alt: 'Illustration façon herbier éditorial aux formes végétales terre cuite et sauge',
  },
  {
    id: 'repit-prune',
    label: 'Crépuscule prune',
    imageUrl: '/assets/covers/repit-prune.svg',
    alt: 'Illustration apaisée de vagues calmes aux nuances prune et parchemin',
  },
  {
    id: 'nuit-etoilee',
    label: 'Nuit feutrée',
    imageUrl: '/assets/covers/nuit-etoilee.svg',
    alt: "Illustration d'une nuit feutrée éclairée d'une lueur chaude et de fines étoiles",
  },
  {
    id: 'courbatures-ocre',
    label: 'Chaleur ocre',
    imageUrl: '/assets/covers/courbatures-ocre.svg',
    alt: 'Illustration chaleureuse de courbes ocre miel et de tiges végétales',
  },
  {
    id: 'vie-quotidienne',
    label: 'Carnet du quotidien',
    imageUrl: '/assets/covers/vie-quotidienne.svg',
    alt: "Illustration intimiste d'un carnet ouvert, d'une tasse chaude et d'un brin de sauge",
  },
  {
    id: 'sauge-espoir',
    label: 'Horizon sauge',
    imageUrl: '/assets/covers/sauge-espoir.svg',
    alt: 'Illustration de feuilles de sauge déployées sur un horizon clair',
  },
]);

const MOOD_LABELS = Object.freeze({
  temoignage: 'Témoignage',
  vulgarisation: 'Vulgarisation',
  journal: 'Journal',
  espoir: 'Éclairage & espoir',
});

const BOTANICAL_LEAF_SVG = `<svg class="brand__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <path d="M4 20C6 13 11 7 20 4C18 12 13 18 4 20Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M4 20C9 15 14 10 19 5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
</svg>`;

const BOTANICAL_DIVIDER_HTML = `<div class="botanical-divider" aria-hidden="true">
  <svg viewBox="0 0 24 24" fill="none">
    <path d="M12 20V6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M12 14C8.5 14 6 11.5 6 8.5C9 8.5 11.5 10.5 12 14Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.3"/>
    <path d="M12 11C15.5 11 18 8.5 18 5.5C15 5.5 12.5 7.5 12 11Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.3"/>
  </svg>
</div>`;

function formatFrenchDate(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') {
    return '';
  }
  try {
    const date = new Date(isoStr);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    return new Intl.DateTimeFormat('fr-FR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Europe/Paris',
    }).format(date);
  } catch {
    return '';
  }
}

function isSensitiveArticle(article) {
  return Boolean(article && article.showSupportBanner === true);
}

function resolveSafeCover(cover, fallbackTitle) {
  const safeUrl = sanitizeUrl(cover?.imageUrl, { allowExternal: false, strictLocalAsset: true })
    || '/assets/covers/aube-terracotta.svg';
  const safeAlt = cover?.alt || fallbackTitle || 'Illustration éditoriale';
  return { url: safeUrl, alt: safeAlt };
}

function findCategory(categories, slug) {
  if (!Array.isArray(categories)) {
    return null;
  }
  return categories.find((cat) => cat && cat.slug === slug) || null;
}

function getSafeThemeHref(slug) {
  return isSafeSlug(slug) ? `/themes/${escapeHtml(slug)}` : '/articles';
}

function getSafeArticleHref(slug) {
  return isSafeSlug(slug) ? `/articles/${escapeHtml(slug)}` : '/articles';
}

function renderThemeBadge(categorySlug, categories, { asLink = false } = {}) {
  const cat = findCategory(categories, categorySlug);
  const label = cat ? cat.label : 'Carnet';
  const safeSlugClass = isSafeSlug(categorySlug) ? ` theme-badge--${escapeHtml(categorySlug)}` : '';
  if (asLink && isSafeSlug(categorySlug)) {
    return `<a class="theme-badge${safeSlugClass}" href="${getSafeThemeHref(categorySlug)}">${escapeHtml(label)}</a>`;
  }
  return `<span class="theme-badge${safeSlugClass}">${escapeHtml(label)}</span>`;
}

export function renderBlocks(blocks, options = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return '';
  }

  const dropCapFirstParagraph = Boolean(options && options.dropCapFirstParagraph);
  let usedDropCap = false;

  return blocks
    .map((block) => {
      if (!block || typeof block !== 'object') {
        return '';
      }

      switch (block.type) {
        case 'paragraph': {
          const text = typeof block.text === 'string' ? block.text.trim() : '';
          if (!text) {
            return '';
          }
          const useDropCap = dropCapFirstParagraph && !usedDropCap;
          if (useDropCap) {
            usedDropCap = true;
          }
          return `<p${useDropCap ? ' class="lead-dropcap"' : ''}>${formatInlineText(text, { lineBreaks: true })}</p>`;
        }
        case 'heading': {
          const text = typeof block.text === 'string' ? block.text.trim() : '';
          return text ? `<h2>${formatInlineText(text)}</h2>` : '';
        }
        case 'quote': {
          const text = typeof block.text === 'string' ? block.text.trim() : '';
          if (!text) {
            return '';
          }
          const attribution = typeof block.attribution === 'string' && block.attribution.trim()
            ? `<cite>${escapeHtml(block.attribution.trim())}</cite>`
            : '';
          return `<blockquote class="article-quote"><p>${formatInlineText(text, { lineBreaks: true })}</p>${attribution}</blockquote>`;
        }
        case 'callout': {
          const title = typeof block.title === 'string' && block.title.trim()
            ? `<h3>${escapeHtml(block.title.trim())}</h3>`
            : '';
          const body = typeof block.text === 'string' && block.text.trim()
            ? `<p>${formatInlineText(block.text.trim(), { lineBreaks: true })}</p>`
            : '';
          return title || body ? `<aside class="article-callout">${title}${body}</aside>` : '';
        }
        case 'list': {
          const items = Array.isArray(block.items)
            ? block.items
              .filter((item) => typeof item === 'string' && item.trim())
              .map((item) => `<li>${formatInlineText(item.trim())}</li>`)
              .join('')
            : '';
          return items ? `<ul class="article-list">${items}</ul>` : '';
        }
        case 'image': {
          const safeUrl = sanitizeUrl(block.url, { allowExternal: false });
          if (!safeUrl) {
            return '';
          }
          const alt = escapeHtml(block.alt || '');
          const caption = typeof block.caption === 'string' && block.caption.trim()
            ? `<figcaption>${escapeHtml(block.caption.trim())}</figcaption>`
            : '';
          return `<figure class="article-image"><img src="${escapeHtml(safeUrl)}" alt="${alt}">${caption}</figure>`;
        }
        default:
          return '';
      }
    })
    .filter(Boolean)
    .join('\n');
}

function renderArticleCard(article, categories) {
  const cover = resolveSafeCover(article.cover, article.title);
  const href = getSafeArticleHref(article.slug);
  const dateLabel = formatFrenchDate(article.publishedAt || article.updatedAt || article.createdAt);
  const readingTime = Number.isFinite(Number(article.readingTimeMinutes))
    ? Math.max(1, Math.round(Number(article.readingTimeMinutes)))
    : 1;
  const sensitive = isSensitiveArticle(article);
  const cat = findCategory(categories, article.category);
  const searchIndex = [
    article.title || '',
    article.subtitle || '',
    article.excerpt || '',
    cat ? cat.label : '',
    Array.isArray(article.tags) ? article.tags.join(' ') : '',
  ].join(' ');

  return `<article class="story-card" data-article-card data-search="${escapeHtml(searchIndex)}">
  <a class="story-card__media" href="${href}" tabindex="-1" aria-hidden="true">
    <img src="${escapeHtml(cover.url)}" alt="${escapeHtml(cover.alt)}">
  </a>
  <div class="story-card__body">
    <div class="story-card__meta">
      ${renderThemeBadge(article.category, categories, { asLink: true })}
      ${isSeededSampleArticle(article) ? '<span class="sample-pill">Texte d&#39;exemple</span>' : ''}
    </div>
    <h3 class="story-card__title"><a href="${href}">${escapeHtml(article.title)}</a></h3>
    ${article.excerpt ? `<p class="story-card__excerpt">${escapeHtml(article.excerpt)}</p>` : ''}
    ${sensitive ? `<p class="story-card__sensitive">Aborde les pensées sombres (avec ressources d'aide)</p>` : ''}
    <div class="story-card__footer">
      <span>${dateLabel ? escapeHtml(dateLabel) : 'Carnet publié'}</span>
      <span>${readingTime} min de lecture</span>
    </div>
  </div>
</article>`;
}

function renderSupportBox({ id = 'soutien-3114', compact = false } = {}) {
  return `<aside${id ? ` id="${escapeHtml(id)}"` : ''} class="support-banner" aria-labelledby="support-heading">
  <h2 id="support-heading" class="support-banner__title">Vous n'êtes pas seule — des personnes formées peuvent vous écouter maintenant</h2>
  <p>Quand la douleur physique et la fatigue morale deviennent trop lourdes, demander de l'aide est un droit, à toute heure du jour et de la nuit.</p>
  <ul class="support-numbers">
    <li><strong>3114</strong> — Numéro national de prévention du suicide : 24h/24 et 7j/7, appel gratuit et confidentiel (<a href="https://3114.fr" rel="noopener noreferrer">3114.fr</a>).</li>
    <li><strong>09 72 39 40 50</strong> — S.O.S Amitié : écoute anonyme et bienveillante 24h/24 et 7j/7.</li>
    ${compact ? '' : '<li><strong>0800 235 236</strong> — Fil Santé Jeunes (12–25 ans) : appel gratuit et anonyme, 7j/7 de 9h à 23h.</li>'}
    <li><strong>15</strong> (SAMU) ou <strong>112</strong> — En cas d'urgence médicale ou de danger immédiat.</li>
  </ul>
  <p><a class="btn btn-soft" href="/ressources">Consulter toutes les ressources et associations</a></p>
</aside>`;
}

function renderLayout({
  pageTitle,
  description = '',
  activeNav = '',
  isArticle = false,
  isStaticExport = false,
  site = {},
  bodyHtml = '',
  extraStylesheet = '',
  extraScript = '',
  noindex = false,
  canonicalUrl = '',
  ogType = 'website',
  ogTitle = '',
  ogImage = null,
  articleMeta = null,
  jsonLd = [],
}) {
  const blogTitle = site.blogTitle || 'Entre deux souffles';
  const tagline = site.tagline || '';
  const authorName = site.authorName || 'Anne Princesse';
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const hasFeed = Boolean(normalizePublicUrl(site.publicUrl));
  const accounts = listedAccounts(site.reseaux);

  const socialMetaHtml = [
    `<meta property="og:site_name" content="${escapeHtml(blogTitle)}">`,
    '<meta property="og:locale" content="fr_FR">',
    `<meta property="og:type" content="${ogType === 'article' ? 'article' : 'website'}">`,
    `<meta property="og:title" content="${escapeHtml(ogTitle || pageTitle)}">`,
    description ? `<meta property="og:description" content="${escapeHtml(description)}">` : '',
    canonicalUrl ? `<meta property="og:url" content="${escapeHtml(canonicalUrl)}">` : '',
    ogImage && ogImage.url ? `<meta property="og:image" content="${escapeHtml(ogImage.url)}">` : '',
    ogImage && ogImage.width ? `<meta property="og:image:width" content="${Number(ogImage.width)}">` : '',
    ogImage && ogImage.height ? `<meta property="og:image:height" content="${Number(ogImage.height)}">` : '',
    ogImage && ogImage.alt ? `<meta property="og:image:alt" content="${escapeHtml(ogImage.alt)}">` : '',
    `<meta name="twitter:card" content="${ogImage && ogImage.url ? 'summary_large_image' : 'summary'}">`,
    articleMeta && articleMeta.publishedTime ? `<meta property="article:published_time" content="${escapeHtml(articleMeta.publishedTime)}">` : '',
    articleMeta && articleMeta.modifiedTime ? `<meta property="article:modified_time" content="${escapeHtml(articleMeta.modifiedTime)}">` : '',
    articleMeta && articleMeta.section ? `<meta property="article:section" content="${escapeHtml(articleMeta.section)}">` : '',
    ...(articleMeta && Array.isArray(articleMeta.tags)
      ? articleMeta.tags.map((tag) => `<meta property="article:tag" content="${escapeHtml(tag)}">`)
      : []),
  ].filter(Boolean).join('\n  ');

  const headExtrasHtml = [
    isStaticExport ? `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(STATIC_CONTENT_SECURITY_POLICY)}">` : '',
    isStaticExport ? '<meta name="referrer" content="strict-origin-when-cross-origin">' : '',
    canonicalUrl ? `<link rel="canonical" href="${escapeHtml(canonicalUrl)}">` : '',
    '<meta name="theme-color" content="#F9F5EE">',
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    hasFeed ? `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(blogTitle)}" href="/flux.xml">` : '',
    socialMetaHtml,
    ...(Array.isArray(jsonLd) ? jsonLd.filter(Boolean).map((data) => jsonLdScript(data)) : []),
  ].filter(Boolean).join('\n  ');

  const navItems = [
    { key: 'home', href: '/', label: 'Accueil' },
    { key: 'articles', href: '/articles', label: 'Les carnets' },
    { key: 'comprendre', href: '/comprendre', label: 'Comprendre' },
    { key: 'about', href: '/a-propos', label: 'Mon parcours' },
    { key: 'resources', href: '/ressources', label: 'Associations & repères', isHelp: true },
  ];

  const navHtml = navItems
    .map((item) => {
      const classes = ['nav-link'];
      if (item.isHelp) {
        classes.push('nav-link--help');
      }
      const ariaCurrent = activeNav === item.key ? ' aria-current="page"' : '';
      return `<a class="${classes.join(' ')}" href="${item.href}"${ariaCurrent}>${escapeHtml(item.label)}</a>`;
    })
    .join('\n        ');

  const categoryFooterLinks = categories
    .filter((cat) => cat && isSafeSlug(cat.slug))
    .map((cat) => `<li><a href="${getSafeThemeHref(cat.slug)}">${escapeHtml(cat.label)}</a></li>`)
    .join('\n          ');

  const adminLinkHtml = isStaticExport
    ? ''
    : '<a class="footer-admin-link" href="/admin">Espace d\'écriture</a>';

  const progressHtml = isArticle
    ? '<div class="reading-progress" aria-hidden="true"><div class="reading-progress__fill" data-reading-progress></div></div>\n  '
    : '';

  return `<!DOCTYPE html>
<html lang="fr" data-reading-theme="papier" data-reading-size="standard">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pageTitle)}</title>
  ${description ? `<meta name="description" content="${escapeHtml(description)}">` : ''}
  ${noindex ? '<meta name="robots" content="noindex, nofollow">' : ''}
  ${headExtrasHtml}
  <link rel="stylesheet" href="/styles/main.css">
  ${extraStylesheet ? `<link rel="stylesheet" href="${escapeHtml(extraStylesheet)}">` : ''}
  <script src="/scripts/blog.js" defer></script>
  ${(Array.isArray(extraScript) ? extraScript : [extraScript]).filter(Boolean).map((src) => `<script src="${escapeHtml(src)}" defer></script>`).join('\n  ')}
</head>
<body>
  <a class="skip-link" href="#main-content">Aller au contenu</a>
  ${progressHtml}<header class="site-header">
    <div class="site-header__inner">
      <a class="brand" href="/">
        ${BOTANICAL_LEAF_SVG}
        <span>${escapeHtml(blogTitle)}</span>
      </a>
      <button class="nav-toggle" type="button" data-nav-toggle aria-expanded="false" aria-controls="site-nav" aria-label="Ouvrir le menu de navigation">
        <span>Menu</span>
      </button>
      <nav id="site-nav" class="site-nav" data-nav-menu aria-label="Navigation principale">
        ${navHtml}
      </nav>
    </div>
  </header>

  <main id="main-content" class="site-main">
    ${bodyHtml}
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-grid">
        <div class="footer-col">
          <h2>${escapeHtml(blogTitle)}</h2>
          ${tagline ? `<p>${escapeHtml(tagline)}</p>` : ''}
          <p>Rédigé par ${escapeHtml(authorName)}. Ces pages partagent un vécu personnel et des repères accessibles : elles ne remplacent pas un avis médical.</p>
          ${accounts.length > 0 ? `<p class="footer-follow"><span>Suivre le carnet :</span> ${accounts.map((account) => `<a href="${escapeHtml(account.url)}" rel="noopener noreferrer me">${escapeHtml(account.label)}</a>`).join(' · ')}</p>` : ''}
        </div>
        <div class="footer-col">
          <h2>Thématiques</h2>
          <ul class="footer-links">
          ${categoryFooterLinks}
          </ul>
        </div>
        <div class="footer-col">
          <h2>Navigation &amp; repères</h2>
          <ul class="footer-links">
            <li><a href="/">Accueil</a></li>
            <li><a href="/articles">Tous les carnets</a></li>
            <li><a href="/comprendre">Comprendre l'endométriose</a></li>
            <li><a href="/a-propos">Mon parcours</a></li>
            <li><a href="/ressources">Associations &amp; repères</a></li>
          </ul>
        </div>
      </div>
      <div class="footer-bottom">
        <p>${escapeHtml(blogTitle)} — Sensibilisation et vécu autour de l'endométriose</p>
        <nav class="footer-legal" aria-label="Informations légales">
          <a href="/mentions-legales">Mentions légales</a>
          <a href="/confidentialite">Confidentialité</a>
          ${hasFeed ? '<a href="/flux.xml">Flux RSS</a>' : ''}
        </nav>
        ${adminLinkHtml}
      </div>
    </div>
  </footer>
</body>
</html>
`;
}

function renderHomePage({ site, articles }) {
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const published = Array.isArray(articles) ? articles : [];
  const featuredArticle = published.find((a) => a && a.featured) || published[0] || null;
  const recentArticles = published
    .filter((a) => !featuredArticle || a.id !== featuredArticle.id)
    .slice(0, 4);

  const featuredHtml = featuredArticle
    ? (() => {
        const cover = resolveSafeCover(featuredArticle.cover, featuredArticle.title);
        const href = getSafeArticleHref(featuredArticle.slug);
        const dateLabel = formatFrenchDate(featuredArticle.publishedAt || featuredArticle.updatedAt);
        const readingTime = Math.max(1, Math.round(Number(featuredArticle.readingTimeMinutes || 1)));
        return `<section class="section-block" aria-labelledby="featured-heading">
  <div class="section-heading">
    <h2 id="featured-heading">À la une du carnet</h2>
    <a href="/articles">Voir tous les carnets</a>
  </div>
  <article class="featured-story">
    <a class="featured-story__media" href="${href}" tabindex="-1" aria-hidden="true">
      <img src="${escapeHtml(cover.url)}" alt="${escapeHtml(cover.alt)}">
    </a>
    <div class="featured-story__body">
      <div>
        ${renderThemeBadge(featuredArticle.category, categories, { asLink: true })}
        ${isSeededSampleArticle(featuredArticle) ? '<span class="sample-pill">Texte d&#39;exemple</span>' : ''}
      </div>
      <h3><a href="${href}">${escapeHtml(featuredArticle.title)}</a></h3>
      ${featuredArticle.excerpt ? `<p>${escapeHtml(featuredArticle.excerpt)}</p>` : ''}
      <div class="story-card__footer">
        <span>${dateLabel ? escapeHtml(dateLabel) : 'Carnet à découvrir'} · ${readingTime} min de lecture</span>
        <a class="btn btn-primary" href="${href}">Lire ce récit</a>
      </div>
    </div>
  </article>
</section>`;
      })()
    : '';

  const themeRowsHtml = categories
    .filter((cat) => cat && isSafeSlug(cat.slug))
    .map((cat) => {
      const count = published.filter((a) => a && a.category === cat.slug).length;
      const countText = count === 1 ? '1 récit' : `${count} récits`;
      return `<article class="theme-row theme-row--${escapeHtml(cat.slug)}">
  <div class="theme-row__top">
    <h3 class="theme-row__title"><a href="${getSafeThemeHref(cat.slug)}">${escapeHtml(cat.label)}</a></h3>
    <span class="theme-row__count">${countText}</span>
  </div>
  ${cat.description ? `<p class="theme-row__desc">${escapeHtml(cat.description)}</p>` : ''}
</article>`;
    })
    .join('\n');

  const recentHtml = recentArticles.length > 0
    ? `<section class="section-block" aria-labelledby="recent-heading">
  <div class="section-heading">
    <h2 id="recent-heading">Derniers carnets publiés</h2>
    <a href="/articles">Explorer tout le catalogue</a>
  </div>
  <div class="story-grid">
    ${recentArticles.map((art) => renderArticleCard(art, categories)).join('\n')}
  </div>
</section>`
    : '';

  return `<div class="container">
  <section class="opening" aria-labelledby="home-title">
    <div class="opening__copy">
      <p class="eyebrow">Carnet de sensibilisation &amp; de vécu</p>
      <h1 id="home-title">${escapeHtml(site.blogTitle || 'Entre deux souffles')}</h1>
      <p class="lead">${escapeHtml(site.tagline || "Mettre des mots simples sur l'endométriose, expliquer la maladie sans jargon et montrer qu'on peut vivre avec.")}</p>
      <div class="opening__actions">
        <a class="btn btn-primary" href="/comprendre">Comprendre l'endométriose</a>
        <a class="btn btn-secondary" href="/articles">Parcourir les carnets</a>
      </div>
    </div>
    <aside class="opening__aside" aria-label="Repères clés">
      <div class="opening__card">
        <p class="eyebrow">Des repères concrets</p>
        <p>L'endométriose dépasse largement la semaine des règles : fatigue profonde, manque de répit, courbatures et retentissement sur toute la vie.</p>
        <div class="stat-pair">
          <div>
            <span class="stat-item__value">1 sur 10</span>
            <span class="stat-item__label">femme concernée</span>
          </div>
          <div>
            <span class="stat-item__value">~7 ans</span>
            <span class="stat-item__label">d'errance diagnostique</span>
          </div>
        </div>
        <a href="/a-propos">Découvrir mon parcours</a>
      </div>
    </aside>
  </section>

  ${featuredHtml}

  ${BOTANICAL_DIVIDER_HTML}

  <section class="section-block" aria-labelledby="themes-heading">
    <div class="section-heading">
      <h2 id="themes-heading">Six thématiques pour tout dire avec justesse</h2>
    </div>
    <div class="theme-ledger">
      ${themeRowsHtml}
    </div>
  </section>

  ${recentHtml}
</div>`;
}

function renderArticlesPage({
  site,
  articles,
  filteredArticles,
  selectedCategory = '',
  searchQuery = '',
  isStaticExport = false,
}) {
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const items = Array.isArray(filteredArticles) ? filteredArticles : (Array.isArray(articles) ? articles : []);
  const activeCatObj = selectedCategory ? findCategory(categories, selectedCategory) : null;

  const pillsHtml = [
    `<a class="filter-pill${!selectedCategory ? ' is-active' : ''}" href="/articles"${!selectedCategory ? ' aria-current="true"' : ''}>Tous les récits</a>`,
    ...categories
      .filter((cat) => cat && isSafeSlug(cat.slug))
      .map((cat) => {
        const isActive = selectedCategory === cat.slug;
        return `<a class="filter-pill${isActive ? ' is-active' : ''}" href="${getSafeThemeHref(cat.slug)}"${isActive ? ' aria-current="true"' : ''}>${escapeHtml(cat.label)}</a>`;
      }),
  ].join('\n      ');

  const hasFilter = Boolean(selectedCategory || (searchQuery && searchQuery.trim()));
  const countLabel = items.length === 1 ? '1 récit affiché' : `${items.length} récits affichés`;

  const staticEmptyStateHtml = isStaticExport && items.length > 0
    ? `\n<div class="empty-state" data-static-empty-state hidden>
  <h2>Aucun carnet ne correspond à cette recherche</h2>
  <p>Essayez un autre mot-clé (par exemple : répit, courbatures, diagnostic, travail) ou effacez votre recherche.</p>
  <div class="empty-state__actions">
    <button class="btn btn-primary" type="button" data-static-reset>Tout afficher</button>
  </div>
</div>`
    : '';

  const gridHtml = items.length > 0
    ? `<div class="story-grid">\n${items.map((art) => renderArticleCard(art, categories)).join('\n')}\n</div>${staticEmptyStateHtml}`
    : `<div class="empty-state">
  <h2>Aucun carnet ne correspond à cette recherche</h2>
  <p>Essayez un autre mot-clé (par exemple : répit, courbatures, diagnostic, travail) ou affichez tous les récits.</p>
  <div class="empty-state__actions">
    <a class="btn btn-primary" href="/articles">Tout afficher</a>
  </div>
</div>`;

  return `<div class="container">
  <header class="page-header">
    <p class="eyebrow">Catalogue des publications</p>
    <h1>Les carnets</h1>
    <p class="lead">Récits de vécu, repères de vulgarisation et pistes concrètes pour mieux comprendre l'endométriose et vivre avec au quotidien.</p>
  </header>

  <section class="filter-bar" aria-label="Filtres des carnets">
    <div class="filter-pills">
      ${pillsHtml}
    </div>
    <form class="search-form" method="get" action="/articles" data-articles-filter-form${isStaticExport ? ' data-static-export="true"' : ''}>
      ${selectedCategory ? `<input type="hidden" name="theme" value="${escapeHtml(selectedCategory)}">` : ''}
      <input class="search-input" type="search" name="q" value="${escapeHtml(searchQuery || '')}" placeholder="Rechercher un mot, un symptôme, un thème..." aria-label="Rechercher dans les carnets">
      <button class="btn btn-primary" type="submit">Rechercher</button>
      ${hasFilter ? '<a class="btn btn-secondary" href="/articles">Tout afficher</a>' : ''}
    </form>
  </section>

  <div class="search-summary">
    <span data-articles-count>${escapeHtml(countLabel)}</span>
    ${activeCatObj ? `<span>Thématique active : <strong>${escapeHtml(activeCatObj.label)}</strong></span>` : ''}
  </div>

  ${gridHtml}
</div>`;
}

function renderThemePage({ site, category, themeArticles }) {
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const list = Array.isArray(themeArticles) ? themeArticles : [];
  const catLabel = category?.label || 'Thématique';
  const catDesc = category?.description || '';
  const isDarkTheme = category?.slug === 'idees-sombres';

  const siblingPills = [
    `<a class="filter-pill" href="/articles">Tous les récits</a>`,
    ...categories
      .filter((cat) => cat && isSafeSlug(cat.slug))
      .map((cat) => {
        const isActive = category && cat.slug === category.slug;
        return `<a class="filter-pill${isActive ? ' is-active' : ''}" href="${getSafeThemeHref(cat.slug)}"${isActive ? ' aria-current="true"' : ''}>${escapeHtml(cat.label)}</a>`;
      }),
  ].join('\n      ');

  const contentHtml = list.length > 0
    ? `<div class="story-grid">\n${list.map((art) => renderArticleCard(art, categories)).join('\n')}\n</div>`
    : `<div class="empty-state">
  <h2>Aucun récit publié dans cette thématique pour le moment</h2>
  <p>Les prochains carnets viendront bientôt nourrir cette rubrique.</p>
  <div class="empty-state__actions">
    <a class="btn btn-primary" href="/articles">Voir tous les carnets</a>
  </div>
</div>`;

  return `<div class="container">
  <header class="page-header">
    <nav class="breadcrumb" aria-label="Fil d'Ariane">
      <a href="/">Accueil</a>
      <span aria-hidden="true">&rsaquo;</span>
      <a href="/articles">Les carnets</a>
      <span aria-hidden="true">&rsaquo;</span>
      <span>${escapeHtml(catLabel)}</span>
    </nav>
    <h1>${escapeHtml(catLabel)}</h1>
    ${catDesc ? `<p class="lead">${escapeHtml(catDesc)}</p>` : ''}
  </header>

  <div class="filter-pills" style="margin-bottom: 1.75rem;">
    ${siblingPills}
  </div>

  ${contentHtml}
</div>`;
}

function renderShareBlock(article, shareUrl) {
  if (!shareUrl) {
    return '';
  }
  const facebook = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(`${article.title} ${shareUrl}`)}`;
  return `<section class="share-block" aria-labelledby="share-heading">
  <h2 id="share-heading" class="share-block__title">Partager ce carnet</h2>
  <div class="share-block__links">
    <a class="btn btn-soft" href="${escapeHtml(facebook)}" target="_blank" rel="noopener noreferrer">Facebook</a>
    <a class="btn btn-soft" href="${escapeHtml(whatsapp)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>
    <button class="btn btn-soft" type="button" data-copy-link="${escapeHtml(shareUrl)}" hidden>Copier le lien</button>
  </div>
</section>`;
}

function renderSingleArticlePage({ site, articles, article, shareUrl = '' }) {
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const allPublished = Array.isArray(articles) ? articles : [];
  const cat = findCategory(categories, article.category);
  const cover = resolveSafeCover(article.cover, article.title);
  const dateLabel = formatFrenchDate(article.publishedAt || article.updatedAt || article.createdAt);
  const readingTime = Math.max(1, Math.round(Number(article.readingTimeMinutes || 1)));
  const moodLabel = MOOD_LABELS[article.mood] || 'Carnet';
  const sensitive = isSensitiveArticle(article);

  const currentIndex = allPublished.findIndex((a) => a && a.slug === article.slug);
  const prevArticle = currentIndex > 0 ? allPublished[currentIndex - 1] : null;
  const nextArticle = currentIndex >= 0 && currentIndex < allPublished.length - 1 ? allPublished[currentIndex + 1] : null;
  const relatedArticles = allPublished
    .filter((a) => a && a.slug !== article.slug)
    .sort((a, b) => {
      const aSame = a.category === article.category ? 0 : 1;
      const bSame = b.category === article.category ? 0 : 1;
      return aSame - bSame;
    })
    .slice(0, 2);

  const sensitiveWarningHtml = sensitive
    ? `<aside class="sensitive-warning" aria-label="Note de bienveillance">
  <h2 class="sensitive-warning__title">Lecture sensible — prenez soin de vous</h2>
  <p>Ce carnet aborde l'épuisement moral et les idées sombres qui peuvent accompagner la douleur chronique. Lisez-le à votre rythme, et n'hésitez pas à contacter le <strong>3114</strong> (24h/24, gratuit, confidentiel) si vous ressentez le besoin de parler.</p>
  <p><a href="#soutien-3114">Accéder directement aux numéros d'écoute et de soutien</a></p>
</aside>`
    : '';

  const tagsHtml = Array.isArray(article.tags) && article.tags.length > 0
    ? `<ul class="tag-list" aria-label="Mots-clés">\n${article.tags
        .filter((t) => typeof t === 'string' && t.trim())
        .map((t) => `<li class="tag-pill"># ${escapeHtml(t.trim())}</li>`)
        .join('\n')}\n</ul>`
    : '';

  const authorNoteHtml = article.authorNote
    ? `<aside class="author-note-card" aria-label="Mot de l'autrice">
  <p class="author-note-card__label">Mot ${escapeHtml(deNom(site.authorName || 'Anne Princesse'))}</p>
  <p>${formatInlineText(article.authorNote, { lineBreaks: true })}</p>
</aside>`
    : '';

  const prevNextHtml = prevArticle || nextArticle
    ? `<nav class="article-nav-links" aria-label="Navigation entre les carnets">
  ${prevArticle ? `<a class="article-nav-card" href="${getSafeArticleHref(prevArticle.slug)}"><span class="article-nav-card__dir">&larr; Récit plus récent</span><span class="article-nav-card__title">${escapeHtml(prevArticle.title)}</span></a>` : '<div></div>'}
  ${nextArticle ? `<a class="article-nav-card" href="${getSafeArticleHref(nextArticle.slug)}"><span class="article-nav-card__dir">Récit précédent &rarr;</span><span class="article-nav-card__title">${escapeHtml(nextArticle.title)}</span></a>` : '<div></div>'}
</nav>`
    : '';

  const relatedHtml = relatedArticles.length > 0
    ? `<section class="related-section" aria-labelledby="related-heading">
  <h2 id="related-heading">Pour continuer la lecture</h2>
  <div class="related-grid">
    ${relatedArticles.map((art) => renderArticleCard(art, categories)).join('\n')}
  </div>
</section>`
    : '';

  return `<div class="container">
  <article class="reading-shell">
    <header class="article-header">
      <nav class="breadcrumb" aria-label="Fil d'Ariane">
        <a href="/">Accueil</a>
        <span aria-hidden="true">&rsaquo;</span>
        <a href="/articles">Les carnets</a>
        ${cat ? `<span aria-hidden="true">&rsaquo;</span><a href="${getSafeThemeHref(cat.slug)}">${escapeHtml(cat.label)}</a>` : ''}
      </nav>
      <div class="article-header__meta">
        ${renderThemeBadge(article.category, categories, { asLink: true })}
        <span>${escapeHtml(moodLabel)}</span>
        ${dateLabel ? `<span>· ${escapeHtml(dateLabel)}</span>` : ''}
        <span>· ${readingTime} min de lecture</span>
      </div>
      <h1>${escapeHtml(article.title)}</h1>
      ${article.subtitle ? `<p class="article-subtitle">${escapeHtml(article.subtitle)}</p>` : ''}
    </header>

    <section class="comfort-bar" aria-label="Confort de lecture">
      <div class="comfort-group" role="group" aria-label="Taille du texte">
        <span class="comfort-label">Taille :</span>
        <button class="comfort-btn" type="button" data-comfort-size="standard" aria-pressed="true">Standard</button>
        <button class="comfort-btn" type="button" data-comfort-size="agrandie" aria-pressed="false">Agrandie</button>
      </div>
      <div class="comfort-group" role="group" aria-label="Ambiance visuelle">
        <span class="comfort-label">Ambiance :</span>
        <button class="comfort-btn" type="button" data-comfort-theme="papier" aria-pressed="true">Papier</button>
        <button class="comfort-btn" type="button" data-comfort-theme="sepia" aria-pressed="false">Sépia doux</button>
        <button class="comfort-btn" type="button" data-comfort-theme="soir" aria-pressed="false">Soir feutré</button>
      </div>
    </section>

    ${isSeededSampleArticle(article) ? renderSamplePageNotice('Cet article complet', site.authorName) : ''}

    ${sensitiveWarningHtml}

    <figure class="article-cover">
      <img src="${escapeHtml(cover.url)}" alt="${escapeHtml(cover.alt)}">
    </figure>

    ${BOTANICAL_DIVIDER_HTML}

    <div class="article-body" data-article-content>
      ${renderBlocks(article.blocks, { dropCapFirstParagraph: true })}
    </div>

    ${authorNoteHtml}

    ${sensitive ? renderSupportBox({ id: 'soutien-3114', compact: false }) : ''}

    ${BOTANICAL_DIVIDER_HTML}

    ${tagsHtml}

    ${renderShareBlock(article, shareUrl)}

    ${prevNextHtml}
  </article>

  <div class="reading-shell">
    ${relatedHtml}
  </div>
</div>`;
}

function renderStepsList(items) {
  const list = Array.isArray(items) ? items.filter((item) => item && (item.titre || item.texte)) : [];
  if (list.length === 0) {
    return '';
  }
  return `<ol class="gestures-list">
${list.map((item) => `      <li class="gesture-item">
        ${item.titre ? `<h3>${escapeHtml(item.titre)}</h3>` : ''}
        ${item.texte ? `<p>${formatInlineText(item.texte)}</p>` : ''}
      </li>`).join('\n')}
    </ol>`;
}

function renderComprendrePage({ site = {} } = {}) {
  const page = pageContent(site, 'comprendre');
  const chiffres = Array.isArray(page.chiffres) ? page.chiffres.filter((c) => c && (c.valeur || c.texte)) : [];
  const statsHtml = chiffres.length > 0
    ? `<section class="stats-strip" aria-label="Chiffres clés">
${chiffres.map((c) => `      <div class="stat-card">
        <span class="stat-card__value">${escapeHtml(c.valeur)}</span>
        <p class="stat-card__desc">${escapeHtml(c.texte)}</p>
      </div>`).join('\n')}
    </section>`
    : '';
  const gestes = renderStepsList(page.gestes);
  return `<div class="container">
  <header class="page-header">
    <p class="eyebrow">Vulgarisation &amp; repères fiables</p>
    <h1>${escapeHtml(page.titre)}</h1>
    ${page.chapo ? `<p class="lead">${escapeHtml(page.chapo)}</p>` : ''}
  </header>

  <div class="reading-shell">
    ${isPagePersonalized(site, 'comprendre') ? '' : renderSamplePageNotice('Ce dossier de vulgarisation « Comprendre l’endométriose »', site.authorName)}
    ${statsHtml}

    <div class="article-body">
      ${renderBlocks(page.blocs, { dropCapFirstParagraph: true })}
      ${gestes && page.gestesTitre ? `<h2>${escapeHtml(page.gestesTitre)}</h2>` : ''}
    </div>

    ${gestes}

    <div class="opening__actions" style="margin-top: 2rem;">
      <a class="btn btn-primary" href="/themes/comprendre-endometriose">Lire les carnets de vulgarisation</a>
      <a class="btn btn-secondary" href="/ressources">Voir les associations et repères</a>
    </div>
  </div>
</div>`;
}

function renderAboutPage({ site }) {
  const authorName = site.authorName || 'Anne Princesse';
  const authorRole = site.authorRole || 'Autrice du carnet';
  const authorBio = site.authorBio || '';
  const aboutTitle = site.aboutTitle || 'Pourquoi ce carnet existe';

  return `<div class="container">
  <header class="page-header">
    <p class="eyebrow">À propos</p>
    <h1>${escapeHtml(aboutTitle)}</h1>
  </header>

  <div class="reading-shell">
    ${isPagePersonalized(site, 'parcours') ? '' : renderSamplePageNotice('Le contenu de cette page « Mon parcours »', site.authorName)}
    <section class="author-card" aria-label="Présentation de l'autrice">
      <p class="author-card__name">${escapeHtml(authorName)}</p>
      <p class="author-card__role">${escapeHtml(authorRole)}</p>
      ${authorBio ? `<p class="author-card__bio">${escapeHtml(authorBio)}</p>` : ''}
    </section>

    <div class="article-body">
      ${renderBlocks(site.aboutBlocks, { dropCapFirstParagraph: true })}
    </div>

    <div class="opening__actions" style="margin-top: 2.25rem;">
      <a class="btn btn-primary" href="/articles">Découvrir tous les carnets</a>
      <a class="btn btn-secondary" href="/ressources">Associations &amp; repères</a>
    </div>
  </div>
</div>`;
}

function renderResourcesPage({ site = {} } = {}) {
  const page = pageContent(site, 'associations');
  const assos = Array.isArray(page.associations) ? page.associations.filter((a) => a && (a.nom || a.description)) : [];
  const cardsHtml = assos.map((asso) => {
    let link = '';
    if (asso.adresse) {
      let host = asso.adresse;
      try {
        host = new URL(asso.adresse).hostname.replace(/^www\./, '');
      } catch {
        host = asso.adresse;
      }
      link = `<p><a href="${escapeHtml(asso.adresse)}" rel="noopener noreferrer">Consulter ${escapeHtml(host)}</a></p>`;
    }
    return `      <article class="resource-card">
        ${asso.nom ? `<h3>${escapeHtml(asso.nom)}</h3>` : ''}
        ${asso.description ? `<p>${formatInlineText(asso.description)}</p>` : ''}
        ${link}
      </article>`;
  }).join('\n');
  const reperes = renderStepsList(page.reperes);
  return `<div class="container">
  <header class="page-header">
    <p class="eyebrow">Associations &amp; accompagnement</p>
    <h1>${escapeHtml(page.titre)}</h1>
    ${page.chapo ? `<p class="lead">${escapeHtml(page.chapo)}</p>` : ''}
  </header>

  ${isPagePersonalized(site, 'associations') ? '' : renderSamplePageNotice('Cette page « Associations & repères »', site.authorName)}

  ${assos.length > 0 ? `<section class="section-block" aria-labelledby="assoc-heading">
    <div class="section-heading">
      <h2 id="assoc-heading">${escapeHtml(page.associationsTitre || 'Associations')}</h2>
    </div>
    <div class="resources-grid">
${cardsHtml}
    </div>
  </section>` : ''}

  ${BOTANICAL_DIVIDER_HTML}

  ${reperes ? `<section class="reading-shell" aria-labelledby="prep-heading">
    <h2 id="prep-heading">${escapeHtml(page.reperesTitre || 'Repères')}</h2>
    ${reperes}
  </section>` : ''}
</div>`;
}

function renderNotFoundPage() {
  return `<div class="container">
  <section class="empty-state">
    <p class="eyebrow">Page introuvable</p>
    <h1>Cette page n'a pas été trouvée</h1>
    <p>Le carnet ou la thématique demandé n'est plus disponible à cette adresse, ou son titre a changé.</p>
    <div class="empty-state__actions">
      <a class="btn btn-primary" href="/">Revenir à l'accueil</a>
      <a class="btn btn-secondary" href="/articles">Parcourir les carnets</a>
    </div>
  </section>
</div>`;
}

/*
 * Mentions légales et confidentialité. Sources vérifiées le 28/11/2026 :
 * - adresse de l'hébergeur : déclaration de confidentialité de GitHub,
 *   https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
 * - adresses IP des visiteurs gardées pour la sécurité : « What is GitHub Pages? »,
 *   https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages
 * - préférences d'affichage dispensées de consentement : CNIL, « Cookies et traceurs : que dit
 *   la loi ? », https://www.cnil.fr/fr/cookies-et-autres-traceurs/regles/cookies/que-dit-la-loi
 * - cadre : loi n° 2004-575 du 21 juin 2004 pour la confiance dans l'économie numérique.
 */
const GITHUB_PRIVACY_URL = 'https://docs.github.com/fr/site-policy/privacy-policies/github-general-privacy-statement';

function renderContactLine(site, prefix) {
  const email = typeof site.contactEmail === 'string' ? site.contactEmail.trim() : '';
  if (!email) {
    return '';
  }
  return `<p>${escapeHtml(prefix)} <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>.</p>`;
}

function renderLegalNoticePage({ site }) {
  const blogTitle = site.blogTitle || 'Entre deux souffles';
  const authorName = site.authorName || 'Anne Princesse';
  return `<div class="container">
  <header class="page-header">
    <p class="eyebrow">Informations légales</p>
    <h1>Mentions légales</h1>
    <p class="lead">Les informations prévues par la loi n° 2004-575 du 21 juin 2004 pour la confiance dans l'économie numérique.</p>
  </header>

  <div class="reading-shell">
    <div class="article-body">
      <h2>Édition</h2>
      <p>« ${escapeHtml(blogTitle)} » est un carnet personnel, tenu à titre non professionnel par ${escapeHtml(authorName)}.</p>
      ${renderContactLine(site, "Pour écrire à l'autrice :")}

      <h2>Hébergement</h2>
      <p>Le site est hébergé par GitHub, Inc., 88 Colin P. Kelly Jr. St., San Francisco, CA 94107, États-Unis.</p>

      <h2>Contenus</h2>
      <p>Les textes et les illustrations de ce carnet sont protégés par le droit d'auteur : merci de demander l'accord de l'autrice avant toute reprise. Les articles partagent un vécu personnel et des repères accessibles ; ils ne remplacent pas l'avis d'un professionnel de santé.</p>

      <h2>Liens</h2>
      <p>Les liens vers d'autres sites, comme ceux des associations ou des réseaux sociaux, mènent vers des contenus que ce carnet ne contrôle pas.</p>
    </div>
  </div>
</div>`;
}

function renderPrivacyPage({ site }) {
  return `<div class="container">
  <header class="page-header">
    <p class="eyebrow">Informations légales</p>
    <h1>Confidentialité</h1>
    <p class="lead">Ce carnet se lit sans compte, sans publicité et sans mesure d'audience.</p>
  </header>

  <div class="reading-shell">
    <div class="article-body">
      <h2>Ce que le blog garde de vous</h2>
      <p>Rien. Le blog ne dépose aucun cookie de mesure d'audience ou de publicité, et n'utilise aucun outil de statistiques.</p>

      <h2>Vos préférences de lecture</h2>
      <p>La taille du texte et l'ambiance que vous choisissez (Papier, Sépia doux, Soir feutré) sont retenues par votre navigateur, sur votre appareil, pour vos prochaines visites. Elles ne sont jamais envoyées. Une telle mémorisation, qui sert seulement à afficher le blog comme vous l'avez demandé, est dispensée de consentement selon la CNIL. Pour l'effacer, supprimez les données de ce site dans votre navigateur.</p>

      <h2>L'hébergeur</h2>
      <p>Comme tout hébergeur, GitHub enregistre l'adresse IP des personnes qui visitent ses pages, pour des raisons de sécurité. Ces enregistrements relèvent de la <a href="${escapeHtml(GITHUB_PRIVACY_URL)}" rel="noopener noreferrer">déclaration de confidentialité de GitHub</a>.</p>

      <h2>Partage et liens</h2>
      <p>Les boutons de partage sont de simples liens : rien n'est chargé depuis Facebook ou WhatsApp tant que vous ne cliquez pas. Les sites vers lesquels mènent les liens appliquent leurs propres règles.</p>
      ${renderContactLine(site, 'Une question ? Écrivez à')}
    </div>
  </div>
</div>`;
}

export function renderArticlePreview(payload = {}, site = {}) {
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const title = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim()
    : 'Aperçu de votre carnet';
  const subtitle = typeof payload.subtitle === 'string' ? payload.subtitle.trim() : '';
  const authorNote = typeof payload.authorNote === 'string' ? payload.authorNote.trim() : '';
  const category = typeof payload.category === 'string' ? payload.category : 'vivre-avec';
  // Le volet d'écoute (3114) a été retiré le 20/11/2026 : seul un ancien article qui l'aurait
  // explicitement demandé l'affiche encore.
  const showSupport = payload.showSupportBanner === true;
  const blocksHtml = renderBlocks(Array.isArray(payload.blocks) ? payload.blocks : [], {
    dropCapFirstParagraph: true,
  });

  return `<article class="admin-preview-card reading-shell">
  <header class="article-header">
    <div class="article-header__meta">
      ${renderThemeBadge(category, categories)}
    </div>
    <h2 class="article-header__title">${escapeHtml(title)}</h2>
    ${subtitle ? `<p class="article-header__subtitle">${escapeHtml(subtitle)}</p>` : ''}
  </header>
  ${showSupport ? renderSupportBox({ id: '', compact: true }) : ''}
  <div class="article-prose">
    ${blocksHtml || '<p class="text-muted">Ajoutez un paragraphe pour prévisualiser votre récit.</p>'}
  </div>
  ${authorNote ? `<aside class="author-note"><h3>Un mot de l'autrice</h3><p>${formatInlineText(authorNote, { lineBreaks: true })}</p></aside>` : ''}
</article>`;
}

/** Une ligne de la liste des groupes Facebook (vide pour le modèle d'ajout). */
function renderGroupRow(group = {}) {
  const liens = group.liens || 'oui';
  const option = (value, label) => `<option value="${value}"${liens === value ? ' selected' : ''}>${label}</option>`;
  return `<div class="admin-group-row" data-group-row data-group-id="${escapeHtml(group.id || '')}">
            <div class="admin-grid-2">
              <label class="admin-field">Nom du groupe
                <input type="text" class="admin-input" data-group-field="nom" value="${escapeHtml(group.nom || '')}">
              </label>
              <label class="admin-field">Adresse du groupe
                <input type="url" class="admin-input" data-group-field="adresse" value="${escapeHtml(group.adresse || '')}" placeholder="https://www.facebook.com/groups/...">
              </label>
            </div>
            <div class="admin-grid-2">
              <label class="admin-field">Liens vers le blog
                <select class="admin-select" data-group-field="liens">
                  ${option('oui', 'Autorisés dans le message')}
                  ${option('commentaire', 'Seulement en commentaire')}
                  ${option('non', 'Interdits')}
                </select>
              </label>
              <label class="admin-field">Au plus un partage tous les … jours
                <input type="number" min="1" max="365" class="admin-input" data-group-field="intervalleJours" value="${Number(group.intervalleJours) || 30}">
              </label>
            </div>
            <label class="admin-field">Règles à retenir
              <input type="text" class="admin-input" data-group-field="notes" value="${escapeHtml(group.notes || '')}" placeholder="Ex. : partages de blogs le dimanche seulement">
            </label>
            <button type="button" class="btn btn-danger btn-sm" data-remove-group>Retirer ce groupe</button>
          </div>`;
}

export function renderAdminPage({ site = {}, articles = [], backups = [] } = {}) {
  const blogTitle = site.blogTitle || 'Entre deux souffles';
  const categories = Array.isArray(site.categories) ? site.categories : [];
  const allArticles = Array.isArray(articles) ? articles : [];
  const allBackups = Array.isArray(backups) ? backups : [];

  const totalCount = allArticles.length;
  const publishedCount = allArticles.filter((a) => a && a.status === 'published').length;
  const scheduledCount = allArticles.filter((a) => a && a.status === 'scheduled').length;
  const draftCount = totalCount - publishedCount - scheduledCount;
  const rhythm = normalizeRhythm(site.publication);
  const social = site.reseaux && typeof site.reseaux === 'object' ? site.reseaux : {};

  const categoryOptionsHtml = categories
    .map((cat) => `<option value="${escapeHtml(cat.slug)}">${escapeHtml(cat.label)}</option>`)
    .join('\n              ');

  const coverPresetOptionsHtml = COVER_PRESETS.map(
    (preset) => `<option value="${escapeHtml(preset.id)}" data-url="${escapeHtml(preset.imageUrl)}" data-alt="${escapeHtml(preset.alt)}">${escapeHtml(preset.label)}</option>`
  ).join('\n              ');

  const rowsHtml = allArticles
    .map((art) => {
      const cat = findCategory(categories, art.category);
      const catLabel = cat ? cat.label : 'Carnet';
      const isPub = art.status === 'published';
      const isScheduled = art.status === 'scheduled';
      let stateKey = 'brouillon';
      let stateLabel = 'Brouillon';
      let stateClass = 'admin-badge--brouillon';
      if (isPub) {
        stateKey = 'published';
        stateLabel = 'Publié en ligne';
        stateClass = 'admin-badge--published';
      } else if (isScheduled) {
        stateKey = 'programme';
        stateLabel = `Programmé · ${formatSlot(new Date(art.publishAt))}`;
        stateClass = 'admin-badge--programme';
      }
      const dateStr = formatFrenchDate(art.publishedAt || art.updatedAt || art.createdAt);
      const searchStr = [art.title, art.subtitle, art.excerpt, catLabel].filter(Boolean).join(' ');
      const id = escapeHtml(art.id);
      let statusActions = `<button type="button" class="btn btn-primary btn-sm" data-admin-action="publish" data-article-id="${id}">Publier</button>`;
      if (isPub) {
        statusActions = `<button type="button" class="btn btn-soft btn-sm" data-admin-action="unpublish" data-article-id="${id}">Dépublier</button>`;
      } else if (isScheduled) {
        statusActions = `<button type="button" class="btn btn-primary btn-sm" data-admin-action="publish" data-article-id="${id}">Publier maintenant</button>
                  <button type="button" class="btn btn-soft btn-sm" data-admin-action="unpublish" data-article-id="${id}">Annuler la programmation</button>`;
      }

      return `<tr class="admin-article-row" data-article-row data-article-id="${id}" data-article-state="${stateKey}" data-article-search="${escapeHtml(searchStr)}">
              <td class="admin-table__main">
                <strong class="admin-article-row__title">${escapeHtml(art.title)}</strong>
                ${art.subtitle ? `<span class="admin-article-row__sub">${escapeHtml(art.subtitle)}</span>` : ''}
                <span class="admin-article-row__meta">${escapeHtml(catLabel)} · ${Number(art.readingTimeMinutes) || 1} min · ${escapeHtml(dateStr || 'Récemment')}</span>
              </td>
              <td class="admin-table__state">
                <span class="admin-badge ${stateClass}">${escapeHtml(stateLabel)}</span>
              </td>
              <td class="admin-table__actions">
                <div class="admin-row-actions">
                  <button type="button" class="btn btn-secondary btn-sm" data-admin-action="edit" data-article-id="${id}">Modifier</button>
                  ${statusActions}
                  <button type="button" class="btn btn-danger btn-sm" data-admin-action="delete" data-article-id="${id}" data-article-title="${escapeHtml(art.title)}">Supprimer</button>
                </div>
              </td>
            </tr>`;
    })
    .join('\n            ');

  const backupsHtml = allBackups.length > 0
    ? allBackups
        .map(
          (b) => `<li class="admin-backup-item">
              <div>
                <strong>Copie automatique (${escapeHtml(formatFrenchDate(b.createdAt) || 'Sauvegarde')})</strong>
                <span class="admin-backup-item__sub">${escapeHtml(String(b.filename || '').replace(/\.json$/i, ''))}</span>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-restore-backup="${escapeHtml(b.filename)}">Restaurer cette version</button>
            </li>`
        )
        .join('\n          ')
    : '<li class="admin-backup-empty">Aucune copie antérieure enregistrée pour le moment.</li>';

  const bodyHtml = `<div class="container admin-shell">
  <header class="admin-header">
    <div class="admin-header__intro">
      <p class="eyebrow">Atelier de rédaction</p>
      <h1>Espace d'écriture</h1>
      <p>Écrivez, illustrez et mettez en ligne vos récits en toute simplicité, à votre propre rythme.</p>
    </div>
    <div class="admin-header__actions">
      <button type="button" class="btn btn-primary" id="btn-create-article" data-admin-open-create>Nouvel article</button>
      <a class="btn btn-secondary" href="/">Voir le blog public</a>
      <form method="post" action="/admin/deconnexion">
        <button type="submit" class="btn btn-soft">Se déconnecter</button>
      </form>
    </div>
  </header>

  <section class="admin-stats" aria-label="Compteurs de vos carnets">
    <article class="admin-stat-card">
      <span class="admin-stat-card__label">Total des récits</span>
      <strong class="admin-stat-card__value" id="stat-total-count" data-stat-total>${totalCount}</strong>
    </article>
    <article class="admin-stat-card">
      <span class="admin-stat-card__label">Articles publiés</span>
      <strong class="admin-stat-card__value" id="stat-published-count" data-stat-published>${publishedCount}</strong>
    </article>
    <article class="admin-stat-card">
      <span class="admin-stat-card__label">Programmés</span>
      <strong class="admin-stat-card__value" id="stat-scheduled-count" data-stat-scheduled>${scheduledCount}</strong>
    </article>
    <article class="admin-stat-card">
      <span class="admin-stat-card__label">Brouillons en réserve</span>
      <strong class="admin-stat-card__value" id="stat-draft-count" data-stat-drafts>${draftCount}</strong>
    </article>
  </section>

  <div id="admin-toast" class="admin-toast" role="status" aria-live="polite" hidden></div>

  <div class="admin-tabs" role="tablist" aria-label="Rubriques de l'espace d'écriture">
    <button type="button" role="tab" aria-selected="true" class="admin-tab is-active" id="tab-btn-articles" data-admin-tab="articles">Mes articles</button>
    <button type="button" role="tab" aria-selected="false" class="admin-tab" id="tab-btn-voix" data-admin-tab="voix">À voix haute</button>
    <button type="button" role="tab" aria-selected="false" class="admin-tab" id="tab-btn-editor" data-admin-tab="editor">Atelier d'écriture</button>
    <button type="button" role="tab" aria-selected="false" class="admin-tab" id="tab-btn-pages" data-admin-tab="pages">Mes pages</button>
    <button type="button" role="tab" aria-selected="false" class="admin-tab" id="tab-btn-settings" data-admin-tab="settings">Mon blog &amp; Paramètres</button>
    <button type="button" role="tab" aria-selected="false" class="admin-tab" id="tab-btn-export" data-admin-tab="export">Mise en ligne &amp; Sauvegarde</button>
    <button type="button" role="tab" aria-selected="false" class="admin-tab" id="tab-btn-help" data-admin-tab="help">Aide &amp; Mode d'emploi</button>
  </div>

  <!-- Onglet 1 : Liste des articles -->
  <section class="admin-panel" id="panel-articles" data-admin-panel="articles" aria-labelledby="tab-btn-articles">
    <div class="admin-toolbar">
      <div class="admin-toolbar__search">
        <label for="admin-search-input" class="sr-only">Rechercher un article</label>
        <input id="admin-search-input" type="search" role="searchbox" class="admin-input" placeholder="Rechercher un article par titre ou thème..." aria-label="Rechercher un article">
      </div>
      <div class="admin-toolbar__filter" role="group" aria-label="Filtrer par visibilité">
        <button type="button" class="btn btn-secondary btn-sm is-active" data-admin-state-filter="all">Tous les récits</button>
        <button type="button" class="btn btn-secondary btn-sm" data-admin-state-filter="published">Publiés</button>
        <button type="button" class="btn btn-secondary btn-sm" data-admin-state-filter="programme">Programmés</button>
        <button type="button" class="btn btn-secondary btn-sm" data-admin-state-filter="brouillon">Brouillons</button>
      </div>
    </div>

    <div class="admin-table-wrap">
      <table class="admin-table" aria-label="Liste de vos articles">
        <thead>
          <tr>
            <th scope="col">Récit &amp; Thématique</th>
            <th scope="col">Visibilité</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody id="admin-articles-tbody">
          ${rowsHtml}
        </tbody>
      </table>
    </div>

    <div id="admin-articles-empty" class="admin-empty-box"${totalCount === 0 ? '' : ' hidden'}>
      <p>Aucun article trouvé qui correspond à votre recherche (0 récit affiché).</p>
    </div>
  </section>

  <!-- Onglet : À voix haute (public/scripts/admin-voix.js) -->
  <section class="admin-panel" id="panel-voix" data-admin-panel="voix" aria-labelledby="tab-btn-voix" hidden>
    <div class="admin-card-block voice-intro">
      <h2>Raconter un article à voix haute</h2>
      <p>Parlez comme vous le feriez à une amie, aussi longtemps que vous le souhaitez : dix, vingt, trente minutes. Le blog écrit ce que vous dites, puis le range en brouillon d'article, avec vos mots. Vous n'avez plus qu'à relire, corriger et publier comme d'habitude.</p>
      <p class="admin-form__hint voice-service" id="voix-service" hidden></p>
    </div>

    <div class="voice-recorder" id="voix-enregistreur" data-etat="pret">
      <div class="voice-recorder__ring" id="voix-anneau" aria-hidden="true"><span></span></div>
      <p class="voice-recorder__timer" id="voix-minuteur">0:00</p>
      <div class="voice-recorder__actions">
        <button type="button" class="btn btn-primary" id="voix-commencer">Commencer à raconter</button>
        <button type="button" class="btn btn-secondary" id="voix-pause" hidden>Faire une pause</button>
        <button type="button" class="btn btn-primary" id="voix-finir" hidden>C'est fini</button>
      </div>
      <p class="voice-recorder__state" id="voix-etat" role="status" aria-live="polite">Quand vous le souhaitez, appuyez sur « Commencer à raconter » : votre navigateur vous demandera la permission d'utiliser le micro.</p>
      <div class="voice-recorder__result" id="voix-resultat" hidden></div>
    </div>

    <div class="admin-card-block voice-tips">
      <h3>Pour que tout se passe bien</h3>
      <ul>
        <li>Gardez cette page ouverte et l'écran allumé pendant que vous parlez.</li>
        <li>Faites des pauses, reprenez, corrigez-vous en parlant : le blog s'en accommode.</li>
        <li>Un endroit calme l'aide à bien entendre chaque mot.</li>
        <li>Si la connexion coupe, ne fermez pas la page : l'envoi reprend tout seul.</li>
      </ul>
      <h3>Où va votre voix</h3>
      <p>Votre voix part de votre appareil jusqu'à l'ordinateur du blog, qui la garde. Pour écrire vos paroles, elle passe par un service en ligne (Cloudflare) qui ne la conserve pas. Le texte est ensuite mis en forme par le service de rédaction, comme les annonces. Chaque enregistrement peut être réécouté ou effacé ci-dessous.</p>
    </div>

    <div class="admin-card-block">
      <h2>Mes enregistrements</h2>
      <ul class="voice-list" id="voix-liste"></ul>
      <p class="admin-empty-box" id="voix-liste-vide">Aucun enregistrement pour l'instant.</p>
    </div>
  </section>

  <!-- Onglet 2 : Éditeur visuel par blocs -->
  <section class="admin-panel" id="panel-editor" data-admin-panel="editor" aria-labelledby="tab-btn-editor" hidden>
    <form id="admin-article-form" class="admin-form" novalidate>
      <input type="hidden" id="article-id-input" value="">
      <div class="admin-form__header">
        <h2 id="editor-heading-title">Composer un nouveau récit</h2>
        <p class="admin-form__hint">Remplissez les champs ci-dessous puis assemblez vos paragraphes, citations ou illustrations.</p>
      </div>
      <div id="voix-origine" class="voice-source" hidden></div>

      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="article-title-input">Titre de l'article</label>
          <input id="article-title-input" type="text" class="admin-input" placeholder="Titre de l'article" required>
        </div>
        <div class="admin-field">
          <label for="article-subtitle-input">Sous-titre ou accroche</label>
          <input id="article-subtitle-input" type="text" class="admin-input" placeholder="Sous-titre ou accroche douce">
        </div>
      </div>

      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="article-category-select">Thématique</label>
          <select id="article-category-select" name="category" class="admin-select">
            ${categoryOptionsHtml}
          </select>
        </div>
        <div class="admin-field">
          <label for="article-mood-select">Ton de l'écrit</label>
          <select id="article-mood-select" name="mood" class="admin-select">
            <option value="temoignage">Témoignage personnel</option>
            <option value="vulgarisation">Repères &amp; vulgarisation</option>
            <option value="journal">Page de carnet</option>
            <option value="espoir">Éclairage &amp; espoir</option>
          </select>
        </div>
      </div>

      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="article-excerpt-input">Résumé ou chapeau</label>
          <input id="article-excerpt-input" type="text" class="admin-input" placeholder="Résumé court présenté sur la liste des carnets">
        </div>
        <div class="admin-field">
          <label for="article-author-note-input">Note personnelle de l'autrice</label>
          <input id="article-author-note-input" type="text" class="admin-input" placeholder="Mot doux de fin d'article (facultatif)">
        </div>
      </div>

      <div class="admin-cover-box">
        <div class="admin-field">
          <label for="article-cover-preset">Illustration de couverture</label>
          <select id="article-cover-preset" class="admin-select">
            ${coverPresetOptionsHtml}
            <option value="custom-upload">Image personnalisée importée</option>
          </select>
        </div>
        <div class="admin-field">
          <label for="admin-media-file-input">Importer une image personnelle (PNG, JPEG, WebP — max 5 Mo)</label>
          <div class="admin-upload-row">
            <input id="admin-media-file-input" type="file" accept="image/png,image/jpeg,image/webp" class="admin-file-input" aria-label="Téléverser une image personnalisée">
            <span id="admin-upload-feedback" class="admin-upload-feedback"></span>
          </div>
          <input type="hidden" id="article-cover-url" value="/assets/covers/aube-terracotta.svg">
          <input type="hidden" id="article-cover-alt" value="Illustration douce aux tons terracotta et papier">
        </div>
      </div>

      <div class="admin-checks-row">
        <label class="admin-check-label">
          <input id="article-featured" type="checkbox">
          <span>Mettre cet article à la une sur la page d'accueil</span>
        </label>
      </div>

      <div class="admin-blocks-section">
        <div class="admin-blocks-section__head">
          <h3>Contenu de l'article (blocs de lecture)</h3>
          <p class="admin-form__hint">Astuce : entourez un mot de <code>**deux étoiles**</code> pour le mettre en gras, ou d'<code>*une étoile*</code> pour l'italique.</p>
        </div>

        <div id="admin-blocks-list" class="admin-blocks-list"></div>

        <div class="admin-add-blocks-bar" role="group" aria-label="Ajouter un bloc au récit">
          <button type="button" class="btn btn-secondary btn-sm" data-add-block="paragraph">+ Paragraphe</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-block="heading">+ Sous-titre</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-block="quote">+ Citation</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-block="callout">+ Encadré repère</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-block="list">+ Liste à puces</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-block="image">+ Image</button>
        </div>
      </div>

      <div class="admin-editor-actions">
        <button type="button" class="btn btn-secondary" id="btn-preview-article">Aperçu</button>
        <button type="button" class="btn btn-secondary" id="btn-save-draft">Enregistrer le brouillon</button>
        <button type="button" class="btn btn-primary" id="btn-save-article">Enregistrer les modifications</button>
        <button type="button" class="btn btn-primary" id="btn-publish-article">Publier l'article</button>
      </div>

      <div class="admin-card-block admin-schedule-box">
        <h3>Programmer la publication</h3>
        <p class="admin-form__hint">L'article paraîtra tout seul à la date choisie (heure de Paris), même si cet ordinateur est éteint. Votre rythme : ${escapeHtml(rhythm.jours.map((d) => DAY_LABELS[d]).join(' et ') || 'aucun jour choisi')} à ${escapeHtml(rhythm.heure.replace(':', ' h '))}.</p>
        <div class="admin-grid-2">
          <div class="admin-field">
            <label for="article-publish-at">Date et heure de publication</label>
            <input id="article-publish-at" type="datetime-local" class="admin-input">
          </div>
          <div class="admin-editor-actions">
            <button type="button" class="btn btn-secondary" id="btn-next-slot">Prochain créneau libre</button>
            <button type="button" class="btn btn-primary" id="btn-schedule-article">Programmer la publication</button>
          </div>
        </div>
      </div>
    </form>

    <section class="admin-card-block admin-annonce" id="admin-annonce" aria-labelledby="annonce-titre" hidden>
      <h3 id="annonce-titre">Annonce sur les réseaux</h3>
      <p class="admin-form__hint" id="annonce-aide">Le carrousel part tout seul sur Instagram une fois l'article publié et l'annonce validée. Pour TikTok et les groupes Facebook, tout est préparé ici : il ne reste qu'à coller et publier.</p>
      <label class="admin-check-label">
        <input id="annonce-active" type="checkbox">
        <span>Annoncer cet article sur les réseaux</span>
      </label>
      <div class="admin-editor-actions">
        <button type="button" class="btn btn-secondary" id="btn-annonce-proposer">Proposer les textes automatiquement</button>
      </div>
      <h4>Diapositives du carrousel (une idée clé chacune)</h4>
      <p class="admin-form__hint">La page de titre et la page « Lien dans la bio » s'ajoutent toutes seules, avant et après.</p>
      <div id="annonce-diapositives" class="admin-annonce__slides"></div>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-annonce-ajouter-diapo">+ Diapositive</button>
      <label class="admin-field" for="annonce-instagram">Légende Instagram</label>
      <textarea id="annonce-instagram" rows="6" class="admin-textarea"></textarea>
      <label class="admin-field" for="annonce-tiktok">Légende TikTok</label>
      <textarea id="annonce-tiktok" rows="3" class="admin-textarea"></textarea>
      <label class="admin-field" for="annonce-groupe">Message pour les groupes Facebook</label>
      <textarea id="annonce-groupe" rows="5" class="admin-textarea"></textarea>
      <div class="admin-editor-actions">
        <button type="button" class="btn btn-secondary" id="btn-annonce-apercu">Voir les images</button>
        <button type="button" class="btn btn-secondary" id="btn-annonce-enregistrer">Enregistrer l'annonce</button>
        <button type="button" class="btn btn-primary" id="btn-annonce-valider">Valider l'annonce</button>
      </div>
      <div id="annonce-images" class="admin-annonce__images"></div>
      <p id="annonce-etat" class="admin-export-status" role="status" aria-live="polite"></p>
      <div id="annonce-partages" class="admin-annonce__partages"></div>
    </section>

    <div id="admin-preview-wrapper" class="admin-preview-wrapper" hidden>
      <h3>Aperçu fidèle de votre article</h3>
      <div id="admin-preview-Region"></div>
    </div>
  </section>

  <!-- Onglet : Mes pages -->
  <section class="admin-panel" id="panel-pages" data-admin-panel="pages" aria-labelledby="tab-btn-pages" hidden>
    <div class="admin-card-block">
      <h2>Mes pages</h2>
      <p class="admin-form__hint">Les pages du blog qui ne sont pas des articles. Tant que vous n'avez pas enregistré votre version d'une page, elle porte la mention « texte d'exemple » et les moteurs de recherche ne la voient pas. La mise en page reste la même : vous changez seulement les textes.</p>
      <div class="admin-field">
        <label for="page-select">Page à modifier</label>
        <select id="page-select" class="admin-select">
          <option value="parcours">Mon parcours</option>
          <option value="comprendre">Comprendre l'endométriose</option>
          <option value="associations">Associations &amp; repères</option>
        </select>
      </div>
      <p id="page-etat" class="admin-form__hint" role="status" aria-live="polite"></p>
      <form id="admin-page-form" class="admin-form">
        <div id="page-fields"></div>
        <div class="admin-editor-actions">
          <a class="btn btn-secondary" id="page-voir" href="/a-propos" target="_blank" rel="noopener noreferrer">Voir la page</a>
          <button type="submit" class="btn btn-primary" id="btn-save-page">Enregistrer la page</button>
        </div>
      </form>
    </div>
  </section>

  <!-- Onglet 3 : Mon blog & Paramètres -->
  <section class="admin-panel" id="panel-settings" data-admin-panel="settings" aria-labelledby="tab-btn-settings" hidden>
    <form id="admin-settings-form" class="admin-form">
      <h2>Personnaliser l'identité du blog et la page « Mon parcours »</h2>
      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="settings-blog-title">Titre du blog</label>
          <input id="settings-blog-title" type="text" class="admin-input" value="${escapeHtml(site.blogTitle || '')}" placeholder="Titre du blog" required>
        </div>
        <div class="admin-field">
          <label for="settings-tagline">Sous-titre et phrase d'accroche</label>
          <input id="settings-tagline" type="text" class="admin-input" value="${escapeHtml(site.tagline || '')}" placeholder="Sous-titre ou accroche du blog">
        </div>
      </div>

      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="settings-author-name">Prénom ou signature de l'autrice</label>
          <input id="settings-author-name" type="text" class="admin-input" value="${escapeHtml(site.authorName || '')}" placeholder="Votre prénom">
        </div>
        <div class="admin-field">
          <label for="settings-author-role">Présentation courte de l'autrice</label>
          <input id="settings-author-role" type="text" class="admin-input" value="${escapeHtml(site.authorRole || '')}" placeholder="Ex. Autrice du carnet">
        </div>
      </div>

      <div class="admin-field">
        <label for="settings-author-bio">Biographie et présentation (Qui suis-je)</label>
        <textarea id="settings-author-bio" rows="3" class="admin-textarea" placeholder="Quelques lignes pour vous présenter aux lectrices et lecteurs">${escapeHtml(site.authorBio || '')}</textarea>
      </div>

      <div class="admin-field">
        <label for="settings-about-title">Titre de la page Mon parcours</label>
        <input id="settings-about-title" type="text" class="admin-input" value="${escapeHtml(site.aboutTitle || '')}" placeholder="Titre de votre parcours">
      </div>

      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="settings-public-url">Adresse du blog en ligne</label>
          <input id="settings-public-url" type="url" class="admin-input" value="${escapeHtml(site.publicUrl || '')}" placeholder="https://...">
          <p class="admin-form__hint">Elle sert aux liens de partage et aux moteurs de recherche. À changer seulement si le blog déménage.</p>
        </div>
        <div class="admin-field">
          <label for="settings-contact-email">Adresse e-mail de contact (facultative)</label>
          <input id="settings-contact-email" type="email" class="admin-input" value="${escapeHtml(site.contactEmail || '')}" placeholder="Laissez vide pour ne rien afficher">
          <p class="admin-form__hint">Si vous la remplissez, elle apparaît dans les mentions légales et la page de confidentialité.</p>
        </div>
      </div>

      <fieldset class="admin-fieldset">
        <legend>Rythme de publication</legend>
        <p class="admin-form__hint">Les jours et l'heure où paraissent vos articles programmés (heure de Paris). Le bouton « Prochain créneau libre » de l'atelier choisit le premier de ces créneaux où rien d'autre ne paraît : un article par jour au plus, pour un rythme régulier.</p>
        <div class="admin-checks-row" role="group" aria-label="Jours de publication">
          ${DAY_LABELS.slice(1).map((label, index) => `<label class="admin-check-label">
            <input type="checkbox" data-rhythm-day="${index + 1}"${rhythm.jours.includes(index + 1) ? ' checked' : ''}>
            <span>${escapeHtml(label.charAt(0).toUpperCase() + label.slice(1))}</span>
          </label>`).join('\n          ')}
        </div>
        <div class="admin-field">
          <label for="settings-rhythm-time">Heure de parution</label>
          <input id="settings-rhythm-time" type="time" class="admin-input" value="${escapeHtml(rhythm.heure)}">
        </div>
      </fieldset>

      <fieldset class="admin-fieldset">
        <legend>Comptes du carnet sur les réseaux</legend>
        <p class="admin-form__hint">Collez l'adresse de chaque page, ou seulement le pseudo (par exemple @mon.carnet). Les comptes renseignés apparaissent en bas du blog, sous « Suivre le carnet », et recevront les annonces de vos articles dès qu'ils seront reliés.</p>
        <div class="admin-grid-2">
          <div class="admin-field">
            <label for="settings-facebook">Page Facebook</label>
            <input id="settings-facebook" type="text" class="admin-input" value="${escapeHtml(social.facebook?.adresse || '')}" placeholder="https://www.facebook.com/...">
          </div>
          <div class="admin-field">
            <label for="settings-instagram">Compte Instagram</label>
            <input id="settings-instagram" type="text" class="admin-input" value="${escapeHtml(social.instagram?.adresse || '')}" placeholder="@mon.carnet">
          </div>
          <div class="admin-field">
            <label for="settings-tiktok">Compte TikTok</label>
            <input id="settings-tiktok" type="text" class="admin-input" value="${escapeHtml(social.tiktok?.adresse || '')}" placeholder="@mon.carnet">
          </div>
        </div>
        <label class="admin-check-label">
          <input id="settings-review" type="checkbox"${social.relecture === false ? '' : ' checked'}>
          <span>Je relis et je valide chaque annonce avant qu'elle parte</span>
        </label>
      </fieldset>

      <fieldset class="admin-fieldset">
        <legend>Groupes Facebook où partager</legend>
        <p class="admin-form__hint">Les groupes que vous avez rejoints et où vous voulez partager vos articles. Facebook n'accepte plus aucune publication automatique dans les groupes : à chaque article, l'atelier prépare le message, vous n'avez qu'à le coller. Notez ce que permettent les règles de chaque groupe ; l'atelier respecte l'écart choisi entre deux partages dans un même groupe.</p>
        <div id="settings-groups-list" class="admin-groups-list">
          ${(Array.isArray(social.groupes) ? social.groupes : []).map((group) => renderGroupRow(group)).join('\n          ')}
        </div>
        <template id="group-row-template">${renderGroupRow({})}</template>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-add-group">+ Ajouter un groupe</button>
      </fieldset>

      <div class="admin-editor-actions">
        <button type="submit" class="btn btn-primary" id="btn-save-settings">Enregistrer les paramètres</button>
      </div>
    </form>

    <div class="admin-card-block" id="admin-keys">
      <h2>Rédaction automatique, transcription et compte Instagram</h2>
      <p class="admin-form__hint">Ces clés restent sur cet ordinateur. L'Espace d'écriture peut les enregistrer ou les effacer, jamais les réafficher.</p>
      <form id="admin-key-redaction" class="admin-form">
        <h3>Rédaction automatique des annonces</h3>
        <p class="admin-form__hint" id="key-redaction-status">Recherche de la clé…</p>
        <label class="admin-field" for="key-redaction-input">Clé de rédaction</label>
        <input id="key-redaction-input" type="password" class="admin-input" autocomplete="off" spellcheck="false">
        <div class="admin-editor-actions">
          <button type="submit" class="btn btn-primary">Enregistrer la clé</button>
          <button type="button" class="btn btn-soft" id="btn-key-redaction-delete">Effacer la clé</button>
        </div>
      </form>
      <form id="admin-key-instagram" class="admin-form">
        <h3>Compte Instagram relié</h3>
        <p class="admin-form__hint" id="key-instagram-status">Recherche du compte…</p>
        <label class="admin-field" for="key-instagram-token">Jeton d'accès Instagram</label>
        <input id="key-instagram-token" type="password" class="admin-input" autocomplete="off" spellcheck="false">
        <p class="admin-form__hint">Collez seulement le jeton : le blog retrouve tout seul votre compte. Pour obtenir le jeton, suivez le tutoriel « Relier votre compte Instagram » de l'onglet « Aide &amp; Mode d'emploi ». Tant qu'aucun compte n'est relié, les annonces se jouent en mode essai : rien ne part.</p>
        <details class="admin-details">
          <summary>Réglage de secours (si le blog ne retrouve pas le compte)</summary>
          <div class="admin-grid-2">
            <div class="admin-field">
              <label for="key-instagram-id">Numéro du compte Instagram</label>
              <input id="key-instagram-id" type="text" class="admin-input" inputmode="numeric" autocomplete="off">
            </div>
            <div class="admin-field">
              <label for="key-instagram-pseudo">Pseudo du compte (sans @)</label>
              <input id="key-instagram-pseudo" type="text" class="admin-input" autocomplete="off">
            </div>
          </div>
        </details>
        <div class="admin-editor-actions">
          <button type="submit" class="btn btn-primary">Relier le compte</button>
          <button type="button" class="btn btn-soft" id="btn-key-instagram-delete">Délier le compte</button>
        </div>
      </form>
      <form id="admin-key-transcription" class="admin-form">
        <h3>Service qui écrit vos enregistrements (« À voix haute »)</h3>
        <p class="admin-form__hint" id="key-transcription-status">Recherche de la clé…</p>
        <div class="admin-grid-2">
          <div class="admin-field">
            <label for="key-transcription-compte">Numéro de compte Cloudflare</label>
            <input id="key-transcription-compte" type="text" class="admin-input" autocomplete="off" spellcheck="false">
          </div>
          <div class="admin-field">
            <label for="key-transcription-jeton">Clé Cloudflare</label>
            <input id="key-transcription-jeton" type="password" class="admin-input" autocomplete="off" spellcheck="false">
          </div>
        </div>
        <p class="admin-form__hint">Les deux se trouvent dans le compte Cloudflare. Ils restent sur cet ordinateur, et le blog vérifie aussitôt qu'ils fonctionnent. Sans eux, les enregistrements sont gardés et attendent.</p>
        <div class="admin-editor-actions">
          <button type="submit" class="btn btn-primary">Enregistrer</button>
          <button type="button" class="btn btn-soft" id="btn-key-transcription-delete">Effacer</button>
        </div>
      </form>
    </div>

    <form id="admin-password-form" class="admin-form">
      <h2>Mot de passe de l'Espace d'écriture</h2>
      <p class="admin-form__hint">Une phrase de quatre ou cinq mots est plus sûre qu'un mot compliqué, et plus facile à retenir. Changer le mot de passe ferme l'Espace d'écriture partout ailleurs.</p>
      <input type="text" name="identifiant" autocomplete="username" value="${escapeHtml(site.authorName || '')}" hidden>
      <div class="admin-field">
        <label for="password-current">Mot de passe actuel</label>
        <input id="password-current" type="password" class="admin-input" autocomplete="current-password" required>
      </div>
      <div class="admin-grid-2">
        <div class="admin-field">
          <label for="password-new">Nouveau mot de passe (10 caractères au moins)</label>
          <input id="password-new" type="password" class="admin-input" autocomplete="new-password" minlength="10" required>
        </div>
        <div class="admin-field">
          <label for="password-confirm">Confirmez le nouveau mot de passe</label>
          <input id="password-confirm" type="password" class="admin-input" autocomplete="new-password" minlength="10" required>
        </div>
      </div>
      <div class="admin-editor-actions">
        <button type="submit" class="btn btn-primary" id="btn-save-password">Changer le mot de passe</button>
      </div>
    </form>
  </section>

  <!-- Onglet 4 : Mise en ligne & Sauvegarde -->
  <section class="admin-panel" id="panel-export" data-admin-panel="export" aria-labelledby="tab-btn-export" hidden>
    <div class="admin-card-block" id="admin-online-card">
      <h2>Mise en ligne</h2>
      <p>Chaque article publié ou programmé part tout seul vers le blog en ligne, quelques secondes après l'enregistrement ; le blog en ligne se met à jour dans les minutes qui suivent. Vos brouillons restent sur cet ordinateur.</p>
      <p id="admin-online-status" class="admin-export-status" role="status" aria-live="polite">Recherche de l'état de la mise en ligne…</p>
      <div class="admin-editor-actions">
        <button type="button" class="btn btn-secondary" id="btn-send-online">Envoyer maintenant</button>
        ${normalizePublicUrl(site.publicUrl) ? `<a class="btn btn-secondary" href="${escapeHtml(normalizePublicUrl(site.publicUrl))}/" target="_blank" rel="noopener noreferrer">Voir le blog en ligne</a>` : ''}
      </div>
    </div>

    <div class="admin-card-block">
      <h2>Exporter une copie du site</h2>
      <p>En un clic, générez une version complète et autonome de votre blog public (sans cet espace privé d'écriture ni vos brouillons), prête à être déposée chez un autre hébergeur si un jour le blog déménage.</p>
      <div class="admin-editor-actions">
        <button type="button" class="btn btn-primary" id="btn-export-site">Exporter le site</button>
      </div>
      <div id="admin-export-status" class="admin-export-status" hidden></div>
    </div>

    <div class="admin-card-block">
      <h2>Copies de sécurité automatiques</h2>
      <p>À chaque modification d'un récit ou de vos réglages, une copie de sécurité est conservée automatiquement. Vous pouvez aussi télécharger une copie complète sur votre ordinateur ou revenir à une version précédente.</p>
      <div class="admin-editor-actions">
        <a class="btn btn-secondary" href="/api/admin/backup" download="sauvegarde-entre-deux-souffles.json">Télécharger une copie de sécurité complète</a>
      </div>
      <ul id="admin-backups-list" class="admin-backups-list">
        ${backupsHtml}
      </ul>
    </div>
  </section>

  <!-- Onglet 5 : Aide & Mode d'emploi -->
  <section class="admin-panel" id="panel-help" data-admin-panel="help" aria-labelledby="tab-btn-help" hidden>
    <div class="admin-card-block">
      <h2>Mode d'emploi pas à pas</h2>
      <p>Cet espace a été conçu pour que vous puissiez écrire, organiser et publier vos textes en toute sérénité, sans aucune manipulation complexe.</p>
      <ol class="gestures-list">
        <li class="gesture-item">
          <h3>1. Écrire un brouillon à votre rythme</h3>
          <p>Cliquez sur <strong>Nouvel article</strong>, choisissez un titre, une thématique et ajoutez des blocs (paragraphe, sous-titre, citation, encadré repère, liste à puces ou image). Cliquez sur <strong>Enregistrer le brouillon</strong> : votre texte reste privé tant que vous ne cliquez pas sur <strong>Publier</strong>.</p>
        </li>
        <li class="gesture-item">
          <h3>2. Illustrer vos récits</h3>
          <p>Vous pouvez choisir l'une des sept illustrations douces intégrées au carnet ou importer votre propre photo (PNG, JPEG ou WebP jusqu'à 5 Mo).</p>
        </li>
        <li class="gesture-item">
          <h3>3. Personnaliser l'accueil et les thématiques</h3>
          <p>Vous pouvez choisir de mettre un récit à la une sur la page d'accueil et le classer dans la thématique qui lui correspond le mieux.</p>
        </li>
        <li class="gesture-item">
          <h3>4. Mettre en ligne et sauvegarder</h3>
          <p>Vos articles publiés ou programmés partent tout seuls vers le blog en ligne. L'onglet <strong>Mise en ligne &amp; Sauvegarde</strong> montre où en est l'envoi, et permet de restaurer à tout moment une version précédente en cas d'erreur.</p>
        </li>
        <li class="gesture-item">
          <h3>5. Programmer et annoncer</h3>
          <p>En bas de l'atelier, programmez la parution d'un article, puis préparez son annonce sur les réseaux : les textes proposés automatiquement sont à relire, rien ne part sans votre validation.</p>
        </li>
        <li class="gesture-item">
          <h3>6. Modifier vos pages</h3>
          <p>L'onglet <strong>Mes pages</strong> permet d'écrire votre version de « Mon parcours », « Comprendre l'endométriose » et « Associations &amp; repères ». Une fois enregistrée, la mention « texte d'exemple » disparaît.</p>
        </li>
        <li class="gesture-item">
          <h3>7. Raconter un article à voix haute</h3>
          <p>Dans l'onglet <strong>À voix haute</strong>, appuyez sur <strong>Commencer à raconter</strong> et parlez librement, avec des pauses si besoin. Quand vous avez fini, le blog écrit vos paroles et les range en brouillon : vous le retrouvez dans <strong>Mes articles</strong>, avec, au-dessus du texte, ce que vous avez dit mot pour mot et les passages à vérifier.</p>
        </li>
      </ol>
    </div>

    <div class="admin-card-block" id="tutoriel-instagram">
      <h2>Relier votre compte Instagram (une seule fois, environ dix minutes)</h2>
      <p>Une fois votre compte relié, chaque annonce validée part toute seule sur Instagram quand l'article paraît. À faire sur un ordinateur.</p>
      <div class="tip-box">
        <strong>Avant de commencer :</strong> le compte Instagram du carnet doit être un <strong>compte professionnel</strong> de type « Créateur » (dans Instagram : Paramètres › Type de compte et outils › Passer à un compte professionnel) et rester <strong>public</strong>. Mettez aussi l'adresse du blog dans sa bio : vos légendes disent « lien dans la bio ».
      </div>
      <ol class="gestures-list">
        <li class="gesture-item">
          <h3>1. Ouvrir l'espace des développeurs de Meta</h3>
          <p>Allez sur <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer">developers.facebook.com/apps</a> et connectez-vous avec votre compte Facebook. La première fois, Meta vous demande de vous inscrire (« Get Started ») et parfois de confirmer votre numéro de téléphone.</p>
        </li>
        <li class="gesture-item">
          <h3>2. Créer une application</h3>
          <p>Cliquez sur <strong>Créer une app</strong> (« Create App »), en haut à droite. Si Meta propose de relier une entreprise, choisissez de ne pas le faire pour l'instant, puis <strong>Suivant</strong>.</p>
        </li>
        <li class="gesture-item">
          <h3>3. Choisir « Autre », puis « Entreprise »</h3>
          <p>Comme cas d'usage, choisissez <strong>Autre</strong> (« Other »), puis <strong>Suivant</strong>. Comme type d'application, choisissez <strong>Entreprise</strong> (« Business »), puis <strong>Suivant</strong>.</p>
        </li>
        <li class="gesture-item">
          <h3>4. Nommer l'application</h3>
          <p>Nom : par exemple « Entre deux souffles ». Indiquez votre adresse e-mail, puis validez. Vous arrivez sur le tableau de bord de l'application.</p>
        </li>
        <li class="gesture-item">
          <h3>5. Ajouter Instagram</h3>
          <p>Dans la liste des produits, trouvez <strong>Instagram</strong> et cliquez sur <strong>Configurer</strong> (« Set up »).</p>
        </li>
        <li class="gesture-item">
          <h3>6. Ajouter votre compte Instagram</h3>
          <p>Dans le menu de gauche : <strong>Instagram › Configuration de l'API avec connexion Instagram</strong> (« API setup with Instagram business login »). Cliquez sur <strong>Ajouter un compte</strong> (« Add account ») et connectez-vous avec le compte Instagram du carnet.</p>
        </li>
        <li class="gesture-item">
          <h3>7. Accepter l'invitation, si Instagram la montre</h3>
          <p>Si Instagram parle d'une invitation de testeur : dans Instagram, Paramètres › Applications et sites web › Invitations de testeur, puis acceptez.</p>
        </li>
        <li class="gesture-item">
          <h3>8. Générer le jeton</h3>
          <p>De retour sur la page de l'étape 6, cliquez sur <strong>Générer un jeton</strong> (« Generate token ») à côté de votre compte. Reconnectez-vous si Instagram le demande.</p>
        </li>
        <li class="gesture-item">
          <h3>9. Copier le jeton</h3>
          <p>Un long texte s'affiche : c'est le jeton. Copiez-le en entier. Ne le donnez à personne d'autre : il permet de publier sur votre compte.</p>
        </li>
        <li class="gesture-item">
          <h3>10. Le coller dans l'Espace d'écriture</h3>
          <p>Onglet <strong>Mon blog &amp; Paramètres</strong> › <strong>Compte Instagram relié</strong> : collez le jeton, puis cliquez sur <strong>Relier le compte</strong>. Le blog retrouve tout seul votre compte et affiche son nom. C'est fini : le jeton se prolonge tout seul.</p>
        </li>
      </ol>
      <p class="admin-form__hint">Meta change parfois l'intitulé de ses écrans. Les mots à chercher restent « Instagram », « API setup » et « Generate token ». En cas de doute, demandez à William.</p>
    </div>
  </section>

  <!-- Fenêtre de confirmation de suppression -->
  <div id="admin-delete-dialog" class="admin-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="delete-dialog-title" hidden>
    <div class="admin-modal">
      <h2 id="delete-dialog-title">Confirmer la suppression</h2>
      <p id="delete-dialog-message">Souhaitez-vous vraiment supprimer cet article ? Une copie de sécurité automatique sera conservée avant la suppression.</p>
      <div class="admin-modal__actions">
        <button type="button" class="btn btn-danger" id="btn-confirm-delete">Supprimer définitivement</button>
        <button type="button" class="btn btn-secondary" id="btn-cancel-delete">Annuler</button>
      </div>
    </div>
  </div>
</div>`;

  return renderLayout({
    pageTitle: `Espace d'écriture — ${blogTitle}`,
    description: "Espace d'écriture du blog Entre deux souffles",
    activeNav: '',
    isArticle: false,
    isStaticExport: false,
    site,
    bodyHtml,
    extraStylesheet: '/styles/admin.css',
    // Les visuels des annonces se dessinent avant que l'Espace d'écriture ne s'en serve.
    extraScript: ['/scripts/admin-visuels.js', '/scripts/admin.js', '/scripts/admin-voix.js'],
    noindex: true,
  });
}

export function renderAdminPlaceholder(site = {}) {
  return renderAdminPage({ site, articles: [], backups: [] });
}

const ACCESS_PAGES = Object.freeze({
  creation: {
    lead: "Avant d'écrire, choisissez le mot de passe qui protégera votre Espace d'écriture. Il vous sera demandé à chaque visite, ici comme depuis le lien de partage.",
    action: '/admin/premier-acces',
    button: 'Protéger mon Espace d’écriture',
  },
  connexion: {
    lead: 'Entrez votre mot de passe pour écrire, illustrer et publier vos récits.',
    action: '/admin/connexion',
    button: 'Entrer dans l’Espace d’écriture',
  },
  distant: {
    lead: "L'Espace d'écriture n'est pas encore protégé par un mot de passe. Celui-ci se choisit sur l'ordinateur qui accueille le blog, en ouvrant « Ouvrir-Mon-Blog ». Le lien de partage fonctionnera ensuite.",
    action: '',
    button: '',
  },
});

/**
 * Pages d'accès à l'Espace d'écriture : choix du premier mot de passe (sur l'ordinateur du blog
 * seulement), connexion, ou refus quand le blog n'est pas encore protégé et que la demande vient
 * du lien de partage. Formulaires classiques : aucun script n'est nécessaire pour entrer.
 */
export function renderAccessPage({ site = {}, mode = 'connexion', message = '', isError = false } = {}) {
  const page = ACCESS_PAGES[mode] || ACCESS_PAGES.connexion;
  const blogTitle = site.blogTitle || 'Entre deux souffles';
  const messageHtml = message
    ? `<div class="admin-toast${isError ? ' is-error' : ''}" role="alert">${escapeHtml(message)}</div>`
    : '';

  let formHtml = '';
  if (mode === 'creation') {
    formHtml = `<form class="admin-form" method="post" action="${page.action}">
      <input type="text" name="identifiant" autocomplete="username" value="${escapeHtml(site.authorName || '')}" hidden>
      <div class="admin-field">
        <label for="access-password">Mot de passe (10 caractères au moins)</label>
        <input id="access-password" class="admin-input" type="password" name="mot_de_passe" autocomplete="new-password" minlength="10" required autofocus>
      </div>
      <div class="admin-field">
        <label for="access-confirmation">Confirmez le mot de passe</label>
        <input id="access-confirmation" class="admin-input" type="password" name="confirmation" autocomplete="new-password" minlength="10" required>
      </div>
      <p class="admin-form__hint">Une phrase de quatre ou cinq mots est plus sûre qu'un mot compliqué, et plus facile à retenir.</p>
      <div class="admin-editor-actions">
        <button class="btn btn-primary" type="submit">${escapeHtml(page.button)}</button>
      </div>
    </form>`;
  } else if (mode === 'connexion') {
    formHtml = `<form class="admin-form" method="post" action="${page.action}">
      <input type="text" name="identifiant" autocomplete="username" value="${escapeHtml(site.authorName || '')}" hidden>
      <div class="admin-field">
        <label for="access-password">Mot de passe</label>
        <input id="access-password" class="admin-input" type="password" name="mot_de_passe" autocomplete="current-password" required autofocus>
      </div>
      <div class="admin-editor-actions">
        <button class="btn btn-primary" type="submit">${escapeHtml(page.button)}</button>
      </div>
    </form>`;
  }

  const bodyHtml = `<div class="container admin-shell">
  <header class="admin-header">
    <div class="admin-header__intro">
      <p class="eyebrow">Atelier de rédaction</p>
      <h1>Espace d'écriture</h1>
      <p>${escapeHtml(page.lead)}</p>
    </div>
    <div class="admin-header__actions">
      <a class="btn btn-secondary" href="/">Voir le blog public</a>
    </div>
  </header>
  ${messageHtml}
  ${formHtml}
</div>`;

  return renderLayout({
    pageTitle: `Espace d'écriture — ${blogTitle}`,
    description: "Espace d'écriture du blog Entre deux souffles",
    site,
    bodyHtml,
    extraStylesheet: '/styles/admin.css',
    noindex: true,
  });
}

export function renderPage(pageSpec = {}) {
  const site = pageSpec.site || {};
  const blogTitle = site.blogTitle || 'Entre deux souffles';
  const articles = Array.isArray(pageSpec.articles) ? pageSpec.articles : [];
  const isStaticExport = Boolean(pageSpec.isStaticExport);
  const canonicalUrl = pageSpec.kind === 'not-found' ? '' : absoluteUrl(site.publicUrl, pageSpec.route || '/');
  // Tant qu'aucun vrai article n'est publié, rien n'est proposé aux moteurs de recherche ; les
  // textes et pages d'exemple ne le sont jamais.
  const hasRealContent = hasRealPublishedArticle(articles);

  let pageTitle = blogTitle;
  let ogTitle = '';
  let description = site.tagline || '';
  let activeNav = '';
  let isArticle = false;
  let bodyHtml = '';
  let noindex = !hasRealContent;
  let ogType = 'website';
  let articleMeta = null;
  let ogImage = pageSpec.ogImage || null;
  const jsonLd = [];

  switch (pageSpec.kind) {
    case 'home':
      activeNav = 'home';
      bodyHtml = renderHomePage({ site, articles });
      if (canonicalUrl) {
        jsonLd.push({
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: blogTitle,
          url: canonicalUrl,
          inLanguage: 'fr-FR',
          description: site.tagline || undefined,
        });
      }
      break;
    case 'articles':
      pageTitle = `Les carnets — ${blogTitle}`;
      description = 'Tous les carnets publiés autour de l’endométriose.';
      activeNav = 'articles';
      bodyHtml = renderArticlesPage({
        site,
        articles,
        filteredArticles: pageSpec.filteredArticles,
        selectedCategory: pageSpec.selectedCategory || '',
        searchQuery: pageSpec.searchQuery || '',
        isStaticExport,
      });
      break;
    case 'theme': {
      const label = pageSpec.category?.label || 'Thématique';
      pageTitle = `${label} — ${blogTitle}`;
      description = pageSpec.category?.description || description;
      activeNav = 'articles';
      bodyHtml = renderThemePage({
        site,
        category: pageSpec.category,
        themeArticles: pageSpec.themeArticles,
      });
      break;
    }
    case 'article': {
      const article = pageSpec.article || {};
      const categories = Array.isArray(site.categories) ? site.categories : [];
      const category = findCategory(categories, article.category);
      const tags = Array.isArray(article.tags) ? article.tags.filter((t) => typeof t === 'string' && t.trim()) : [];
      pageTitle = `${article.title || 'Carnet'} — ${blogTitle}`;
      ogTitle = article.title || '';
      description = article.excerpt || article.subtitle || description;
      activeNav = 'articles';
      isArticle = true;
      ogType = 'article';
      noindex = !hasRealContent || isSeededSampleArticle(article);
      // Image d'aperçu des partages : celle tirée de l'annonce validée (1200 × 630).
      const apercu = article.annonce && Array.isArray(article.annonce.visuels)
        ? article.annonce.visuels.find((visual) => visual && visual.role === 'apercu')
        : null;
      const base = normalizePublicUrl(site.publicUrl);
      if (!ogImage && apercu && base) {
        ogImage = { url: `${base}${apercu.url}`, width: apercu.largeur || 1200, height: apercu.hauteur || 630, alt: article.title || '' };
      }
      articleMeta = {
        publishedTime: article.publishedAt || '',
        modifiedTime: article.updatedAt || '',
        section: category ? category.label : '',
        tags,
      };
      if (canonicalUrl) {
        jsonLd.push({
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: article.title,
          description: description || undefined,
          datePublished: article.publishedAt || undefined,
          dateModified: article.updatedAt || article.publishedAt || undefined,
          inLanguage: 'fr-FR',
          mainEntityOfPage: canonicalUrl,
          url: canonicalUrl,
          author: { '@type': 'Person', name: site.authorName || 'Anne Princesse' },
          articleSection: category ? category.label : undefined,
          keywords: tags.length > 0 ? tags.join(', ') : undefined,
          image: ogImage && ogImage.url ? [ogImage.url] : undefined,
        });
      }
      bodyHtml = renderSingleArticlePage({ site, articles, article, shareUrl: canonicalUrl });
      break;
    }
    case 'comprendre':
      pageTitle = `Comprendre l'endométriose — ${blogTitle}`;
      description = "Comprendre les mécanismes de l'endométriose sans jargon médical.";
      activeNav = 'comprendre';
      noindex = !hasRealContent || !isPagePersonalized(site, 'comprendre');
      bodyHtml = renderComprendrePage({ site });
      break;
    case 'about':
      pageTitle = `${site.aboutTitle || 'Mon parcours'} — ${blogTitle}`;
      description = site.authorBio || description;
      activeNav = 'about';
      noindex = !hasRealContent || !isPagePersonalized(site, 'parcours');
      bodyHtml = renderAboutPage({ site });
      break;
    case 'resources':
      pageTitle = `Associations & repères — ${blogTitle}`;
      description = "Associations de patientes, informations fiables et repères pour préparer ses rendez-vous médicaux autour de l'endométriose.";
      activeNav = 'resources';
      noindex = !hasRealContent || !isPagePersonalized(site, 'associations');
      bodyHtml = renderResourcesPage({ site });
      break;
    case 'mentions-legales':
      pageTitle = `Mentions légales — ${blogTitle}`;
      description = `Éditrice, hébergement et conditions de reprise des contenus du carnet ${blogTitle}.`;
      bodyHtml = renderLegalNoticePage({ site });
      break;
    case 'confidentialite':
      pageTitle = `Confidentialité — ${blogTitle}`;
      description = "Ce que le blog garde (rien), vos préférences de lecture et les journaux de l'hébergeur.";
      bodyHtml = renderPrivacyPage({ site });
      break;
    case 'not-found':
    default:
      pageTitle = `Page introuvable — ${blogTitle}`;
      description = 'Cette page est introuvable.';
      noindex = true;
      bodyHtml = renderNotFoundPage();
      break;
  }

  return renderLayout({
    pageTitle,
    description,
    activeNav,
    isArticle,
    isStaticExport,
    site,
    bodyHtml,
    noindex,
    canonicalUrl,
    ogType,
    ogTitle,
    ogImage,
    articleMeta,
    jsonLd,
  });
}
