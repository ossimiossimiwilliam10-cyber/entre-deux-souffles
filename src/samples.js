/**
 * Les textes d'exemple livrés avec le blog (maquette du 17/11/2026).
 *
 * Ils montrent la mise en page en attendant les vrais textes de l'autrice. Ils ne doivent jamais
 * être proposés aux moteurs de recherche ni annoncés sur les réseaux sociaux : seuls les vrais
 * articles le sont.
 */
export const SEEDED_SAMPLE_IDS = new Set([
  'art-comprendre-sans-jargon',
  'art-douleur-deborde-regles',
  'art-manque-de-repit',
  'art-idees-sombres-sans-tabou',
  'art-courbatures-corps-pese',
  'art-impact-sur-la-vie',
  'art-vivre-avec-jours-moins-lourds',
  'starter-entre-deux-souffles',
]);

export function isSeededSampleArticle(article) {
  return Boolean(article && SEEDED_SAMPLE_IDS.has(article.id));
}

/** Vrai dès qu'au moins un article publié n'est pas un texte d'exemple. */
export function hasRealPublishedArticle(articles) {
  return Array.isArray(articles)
    && articles.some((article) => article && article.status === 'published' && !isSeededSampleArticle(article));
}
