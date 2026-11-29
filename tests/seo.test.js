import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exportStaticSite } from '../src/exporter.js';
import {
  absoluteUrl,
  basePathOf,
  buildRssFeed,
  buildSitemap,
  jsonLdScript,
  normalizePublicUrl,
  rewriteInternalUrls,
  withTrailingSlash,
} from '../src/seo.js';
import * as store from '../src/store.js';
import { renderPage } from '../src/templates.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_URL = 'https://exemple.github.io/entre-deux-souffles';
const tempDirs = [];

async function makeTempDir(prefix = 'eds-seo-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

async function readSeed() {
  const site = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'site.json'), 'utf8'));
  const { articles } = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'data', 'articles.json'), 'utf8'));
  return { site: { ...site, publicUrl: PUBLIC_URL }, articles };
}

function realArticle(overrides = {}) {
  return {
    id: 'vrai-article-1',
    slug: 'mon-premier-vrai-carnet',
    title: 'Mon premier vrai carnet & mes « mots »',
    subtitle: '',
    excerpt: 'Un résumé avec <balise> et des guillemets "doubles".',
    category: 'vivre-avec',
    tags: ['quotidien'],
    mood: 'temoignage',
    cover: { type: 'preset', presetId: 'sauge-espoir', imageUrl: '/assets/covers/sauge-espoir.svg', alt: 'Sauge' },
    readingTimeMinutes: 2,
    status: 'published',
    featured: false,
    showSupportBanner: false,
    authorNote: '',
    blocks: [{ id: 'b1', type: 'paragraph', text: 'Un vrai texte.' }],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-02T09:00:00.000Z',
    publishedAt: '2026-12-01T17:00:00.000Z',
    ...overrides,
  };
}

describe('seo.js : adresses du site en ligne', () => {
  it('nettoie l’adresse publique et en déduit le sous-dossier', () => {
    assert.equal(normalizePublicUrl(' https://exemple.github.io/entre-deux-souffles/ '), PUBLIC_URL);
    assert.equal(normalizePublicUrl('javascript:alert(1)'), '');
    assert.equal(normalizePublicUrl('ftp://exemple.org'), '');
    assert.equal(normalizePublicUrl('https://moi:secret@exemple.org'), '');
    assert.equal(basePathOf(PUBLIC_URL), '/entre-deux-souffles');
    assert.equal(basePathOf('https://www.entre-deux-souffles.fr'), '');
    assert.equal(absoluteUrl(PUBLIC_URL, '/articles/un-carnet'), `${PUBLIC_URL}/articles/un-carnet/`);
    assert.equal(absoluteUrl(PUBLIC_URL, '/'), `${PUBLIC_URL}/`);
    assert.equal(absoluteUrl('', '/'), '');
  });

  it('préfixe les liens internes et termine les pages par « / », sans toucher au reste', () => {
    assert.equal(withTrailingSlash('/articles'), '/articles/');
    assert.equal(withTrailingSlash('/styles/main.css'), '/styles/main.css');
    const html = [
      '<a href="/">a</a>',
      '<a href="/articles">b</a>',
      '<a href="/themes/vivre-avec">c</a>',
      '<link href="/styles/main.css">',
      '<img src="/assets/covers/sauge-espoir.svg">',
      '<form action="/articles">',
      '<a href="/articles?theme=x#haut">d</a>',
      '<a href="#main-content">e</a>',
      '<a href="//ailleurs.example/x">f</a>',
      '<a href="https://www.endofrance.org">g</a>',
      '<p data-x="/pas-un-lien">h</p>',
    ].join('');
    const out = rewriteInternalUrls(html, '/entre-deux-souffles');
    assert.ok(out.includes('href="/entre-deux-souffles/"'));
    assert.ok(out.includes('href="/entre-deux-souffles/articles/"'));
    assert.ok(out.includes('href="/entre-deux-souffles/themes/vivre-avec/"'));
    assert.ok(out.includes('href="/entre-deux-souffles/styles/main.css"'));
    assert.ok(out.includes('src="/entre-deux-souffles/assets/covers/sauge-espoir.svg"'));
    assert.ok(out.includes('action="/entre-deux-souffles/articles/"'));
    assert.ok(out.includes('href="/entre-deux-souffles/articles/?theme=x#haut"'));
    assert.ok(out.includes('href="#main-content"'));
    assert.ok(out.includes('href="//ailleurs.example/x"'));
    assert.ok(out.includes('href="https://www.endofrance.org"'));
    assert.ok(out.includes('data-x="/pas-un-lien"'));
  });

  it('écrit des données structurées qui ne peuvent pas refermer leur balise', () => {
    const script = jsonLdScript({ headline: 'Fin </script><script>alert(1)</script>' });
    assert.equal(script.match(/<\/script>/g).length, 1);
    const json = script.replace('<script type="application/ld+json">', '').replace('</script>', '');
    assert.equal(JSON.parse(json).headline, 'Fin </script><script>alert(1)</script>');
  });
});

describe('seo.js : flux RSS et plan du site', () => {
  it('ne met dans le flux que les vrais articles publiés, échappés', async () => {
    const { site, articles } = await readSeed();
    const draft = realArticle({ id: 'brouillon', slug: 'un-brouillon', status: 'draft', publishedAt: null });
    const feed = buildRssFeed({
      site,
      articles: [realArticle(), draft, ...articles],
      buildDate: new Date('2026-12-03T10:00:00Z'),
    });
    assert.ok(feed.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(feed.includes(`<atom:link href="${PUBLIC_URL}/flux.xml" rel="self"`));
    assert.equal((feed.match(/<item>/g) || []).length, 1);
    assert.ok(feed.includes(`<link>${PUBLIC_URL}/articles/mon-premier-vrai-carnet/</link>`));
    assert.ok(feed.includes('Mon premier vrai carnet &amp; mes « mots »'));
    assert.ok(feed.includes('&lt;balise&gt;'));
    assert.ok(feed.includes('<pubDate>Tue, 01 Dec 2026 17:00:00 GMT</pubDate>'));
    assert.equal(feed.includes('un-brouillon'), false);
    assert.equal(buildRssFeed({ site: { ...site, publicUrl: '' }, articles: [realArticle()] }), '');
  });

  it('écrit un plan du site valide', () => {
    const xml = buildSitemap({
      publicUrl: PUBLIC_URL,
      entries: [{ route: '/' }, { route: '/articles/x', lastmod: '2026-12-02T09:00:00.000Z' }],
    });
    assert.ok(xml.includes(`<loc>${PUBLIC_URL}/</loc>`));
    assert.ok(xml.includes(`<loc>${PUBLIC_URL}/articles/x/</loc>`));
    assert.ok(xml.includes('<lastmod>2026-12-02</lastmod>'));
  });
});

describe('templates.js : référencement, partage et pages légales', () => {
  it('ferme aux moteurs de recherche tout le blog tant qu’il n’a que des textes d’exemple', async () => {
    const { site, articles } = await readSeed();
    const published = articles.filter((a) => a.status === 'published');
    const home = renderPage({ route: '/', kind: 'home', site, articles: published });
    assert.ok(home.includes('<meta name="robots" content="noindex, nofollow">'));
    assert.ok(home.includes(`<link rel="canonical" href="${PUBLIC_URL}/">`));
    assert.ok(home.includes('<link rel="icon" href="/favicon.svg" type="image/svg+xml">'));
    assert.ok(home.includes('<link rel="alternate" type="application/rss+xml"'));

    const sample = renderPage({ route: `/articles/${published[0].slug}`, kind: 'article', site, articles: published, article: published[0] });
    assert.ok(sample.includes('noindex'));
  });

  it('ouvre un vrai article aux moteurs et aux aperçus de partage', async () => {
    const { site, articles } = await readSeed();
    const article = realArticle();
    const published = [article, ...articles.filter((a) => a.status === 'published')];
    const html = renderPage({ route: `/articles/${article.slug}`, kind: 'article', site, articles: published, article });
    const url = `${PUBLIC_URL}/articles/mon-premier-vrai-carnet/`;
    assert.equal(html.includes('noindex'), false);
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`));
    assert.ok(html.includes('<meta property="og:type" content="article">'));
    assert.ok(html.includes(`<meta property="og:url" content="${url}">`));
    assert.ok(html.includes('<meta property="og:title" content="Mon premier vrai carnet &amp; mes « mots »">'));
    assert.ok(html.includes('<meta property="article:published_time" content="2026-12-01T17:00:00.000Z">'));
    assert.ok(html.includes('<meta property="article:tag" content="quotidien">'));
    const ld = /<script type="application\/ld\+json">([^<]*)<\/script>/.exec(html);
    const data = JSON.parse(ld[1]);
    assert.equal(data['@type'], 'BlogPosting');
    assert.equal(data.author.name, site.authorName);
    assert.equal(data.url, url);
    assert.ok(html.includes(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`));
    assert.ok(html.includes('https://wa.me/?text='));
    assert.ok(html.includes(`data-copy-link="${url}"`));
  });

  it('affiche les mentions légales, la confidentialité et des liens légaux dans le pied de page', async () => {
    const { site, articles } = await readSeed();
    const legal = renderPage({ route: '/mentions-legales', kind: 'mentions-legales', site: { ...site, contactEmail: 'carnet@exemple.org' }, articles });
    assert.ok(legal.includes('<h1>Mentions légales</h1>'));
    assert.ok(legal.includes('GitHub, Inc., 88 Colin P. Kelly Jr. St., San Francisco, CA 94107'));
    assert.ok(legal.includes('loi n° 2004-575 du 21 juin 2004'));
    assert.ok(legal.includes('mailto:carnet@exemple.org'));
    const privacy = renderPage({ route: '/confidentialite', kind: 'confidentialite', site, articles });
    assert.ok(privacy.includes('<h1>Confidentialité</h1>'));
    assert.ok(privacy.includes('CNIL'));
    assert.equal(privacy.includes('mailto:'), false);
    assert.ok(privacy.includes('<a href="/mentions-legales">Mentions légales</a>'));
    assert.ok(privacy.includes('<a href="/flux.xml">Flux RSS</a>'));
  });

  it('ne garde plus aucune trace du volet 3114 retiré le 20/11', async () => {
    const { site, articles } = await readSeed();
    const resources = renderPage({ route: '/ressources', kind: 'resources', site, articles });
    assert.equal(/3114|numéros d'aide|Ressources et aide/.test(resources), false);
    assert.ok(resources.includes('<title>Associations &amp; repères — Entre deux souffles</title>'));
  });
});

describe('exporter.js : site prêt pour GitHub Pages', () => {
  it('préfixe chaque lien, produit flux, plan du site et pages légales, et exclut les exemples', async () => {
    const rootTmp = await makeTempDir();
    const dataDir = path.join(rootTmp, 'data');
    const exportDir = path.join(rootTmp, 'export');
    await fs.mkdir(dataDir, { recursive: true });
    const { site, articles } = await readSeed();
    await fs.writeFile(path.join(dataDir, 'site.json'), JSON.stringify(site));
    await fs.writeFile(path.join(dataDir, 'articles.json'), JSON.stringify({ version: 1, articles: [realArticle(), ...articles] }));
    await store.initStore({ dataDir });

    await exportStaticSite({
      store,
      renderPage,
      publicDir: path.join(PROJECT_ROOT, 'public'),
      exportDir,
      dataDir,
      publicUrl: PUBLIC_URL,
      buildDate: new Date('2026-12-03T10:00:00Z'),
    });

    const home = await fs.readFile(path.join(exportDir, 'index.html'), 'utf8');
    const internal = [...home.matchAll(/\s(?:href|src|action)="(\/[^"]*)"/g)].map((m) => m[1]);
    assert.ok(internal.length > 10);
    for (const url of internal) {
      assert.ok(url.startsWith('/entre-deux-souffles/'), `lien non préfixé : ${url}`);
    }
    assert.ok(home.includes('<meta http-equiv="Content-Security-Policy"'));
    assert.equal(home.includes('noindex'), false, 'un vrai article est publié : l’accueil s’ouvre aux moteurs');
    assert.equal(home.includes('/admin'), false);

    const article = await fs.readFile(path.join(exportDir, 'articles', 'mon-premier-vrai-carnet', 'index.html'), 'utf8');
    assert.ok(article.includes(`<link rel="canonical" href="${PUBLIC_URL}/articles/mon-premier-vrai-carnet/">`));

    const feed = await fs.readFile(path.join(exportDir, 'flux.xml'), 'utf8');
    assert.equal((feed.match(/<item>/g) || []).length, 1);
    const sitemap = await fs.readFile(path.join(exportDir, 'sitemap.xml'), 'utf8');
    assert.ok(sitemap.includes(`${PUBLIC_URL}/articles/mon-premier-vrai-carnet/`));
    for (const sample of articles) {
      assert.equal(sitemap.includes(sample.slug), false, `texte d'exemple dans le plan : ${sample.slug}`);
    }
    assert.equal(sitemap.includes('/comprendre/'), false);
    assert.ok((await fs.readFile(path.join(exportDir, 'robots.txt'), 'utf8')).includes(`Sitemap: ${PUBLIC_URL}/sitemap.xml`));
    await fs.access(path.join(exportDir, '.nojekyll'));
    await assert.rejects(fs.access(path.join(exportDir, 'CNAME')), 'pas de CNAME sur l’adresse github.io');
    await fs.access(path.join(exportDir, 'favicon.svg'));
    await fs.access(path.join(exportDir, 'mentions-legales', 'index.html'));
    await fs.access(path.join(exportDir, 'confidentialite', 'index.html'));
    await assert.rejects(fs.access(path.join(exportDir, 'admin')));
  });

  it('refuse une adresse publique ou une adresse de contact invalides', async () => {
    const rootTmp = await makeTempDir();
    const dataDir = path.join(rootTmp, 'data');
    await store.initStore({ dataDir, emptySeed: true });
    await assert.rejects(store.updateSite({ publicUrl: 'pas une adresse' }), /https:\/\//);
    await assert.rejects(store.updateSite({ contactEmail: 'nulle-part' }), /e-mail/);
    const saved = await store.updateSite({ publicUrl: `${PUBLIC_URL}/`, contactEmail: 'carnet@exemple.org' });
    assert.equal(saved.publicUrl, PUBLIC_URL);
    assert.equal(saved.contactEmail, 'carnet@exemple.org');
    assert.equal((await store.updateSite({ publicUrl: '', contactEmail: '' })).publicUrl, '');
  });
});
