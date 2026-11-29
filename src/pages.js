/**
 * Les pages du blog qui ne sont pas des articles : « Mon parcours », « Comprendre
 * l'endométriose » et « Associations & repères ».
 *
 * Leur contenu de départ est celui de la maquette du 17/11/2026 (marqué « texte d'exemple »).
 * Dès que l'autrice enregistre sa version depuis l'onglet « Mes pages », la mention disparaît
 * et la page peut être proposée aux moteurs de recherche. La mise en page ne change pas : chaque
 * élément (chiffres clés, gestes, cartes d'associations) devient une liste modifiable.
 */
import { sanitizeUrl } from './sanitize.js';

export const PAGE_KEYS = Object.freeze(['parcours', 'comprendre', 'associations']);

const LIMITS = { titre: 200, chapo: 600, court: 120, texte: 1500, items: 12 };

export function defaultComprendre() {
  return {
    titre: "Comprendre l'endométriose sans jargon",
    chapo: 'Des repères simples et fiables pour mettre des mots sur une maladie fréquente, chronique et encore trop souvent banalisée.',
    chiffres: [
      { valeur: '1 femme sur 10', texte: "Proportion estimée de femmes en âge de procréer touchées par l'endométriose." },
      { valeur: '~7 ans', texte: "Délai moyen constaté en France avant qu'un diagnostic ne soit posé." },
      { valeur: 'Des endométrioses', texte: "Chaque parcours est singulier, et l'intensité des douleurs ne dépend pas toujours de la taille des lésions." },
    ],
    blocs: [
      { id: 'comprendre-1', type: 'heading', text: 'Que se passe-t-il dans le corps ?' },
      { id: 'comprendre-2', type: 'paragraph', text: "Chaque mois, la muqueuse qui tapisse l'intérieur de l'utérus — appelée endomètre — se prépare à une éventuelle grossesse puis s'évacue pendant les règles. Dans l'endométriose, des cellules semblables à cette muqueuse se développent en dehors de l'utérus : sur les ovaires, les ligaments du bassin, la paroi abdominale, parfois près de la vessie ou de l'intestin." },
      { id: 'comprendre-3', type: 'paragraph', text: "Sous l'effet des hormones du cycle, ces tissus réagissent et saignent localement sans pouvoir s'évacuer. L'organisme tente alors de nettoyer ce sang piégé, ce qui déclenche une réaction inflammatoire répétée mois après mois. Cette inflammation irrite les tissus et les nerfs voisins, et peut laisser des adhérences fibreuses qui tirent au moindre mouvement." },
      { id: 'comprendre-4', type: 'heading', text: 'Pourquoi ce n\'est pas « juste des règles douloureuses »' },
      { id: 'comprendre-5', type: 'paragraph', text: "Une douleur qui empêche de travailler, d'étudier, de dormir ou de marcher normalement n'est jamais anodine. La maladie déborde très souvent la semaine des règles : douleurs pendant l'ovulation, fatigue inflammatoire profonde, courbatures et irradiations dans le bas du dos ou les jambes, troubles digestifs ou urinaires liés au cycle, douleurs lors des rapports profonds, et hypersensibilité du système nerveux après des mois d'alertes non soulagées." },
      { id: 'comprendre-6', type: 'callout', title: 'Un repère essentiel', text: "Des douleurs répétées qui obligent à renoncer à sa journée méritent toujours d'être explorées avec sérieux. Même si un premier examen est rassurant, l'écoute attentive par un professionnel formé à l'endométriose reste primordiale." },
    ],
    gestesTitre: "Pour l'entourage : 5 gestes concrets pour aider vraiment",
    gestes: [
      { titre: '1. Croire sa parole sans minimiser ni comparer', texte: "Éviter les remarques comme « moi aussi mes règles me font mal parfois » ou « tu es sûre que ce n'est pas le stress ? ». Reconnaître que la douleur est réelle allège déjà une part du poids moral." },
      { titre: "2. Proposer une aide précise plutôt qu'une formule vague", texte: "Au lieu de « dis-moi si tu as besoin », proposer concrètement : « Je passe déposer des courses ce soir ? » ou « Tu veux que je m'occupe de ce trajet ? »." },
      { titre: '3. Accueillir les annulations de dernière minute sans rancune', texte: "Répondre avec douceur (« Prends soin de toi, on reporte sans souci ») retire une immense culpabilité." },
      { titre: "4. S'informer par soi-même", texte: "Lire quelques repères fiables pour lui éviter d'avoir à expliquer sa maladie de zéro à chaque nouvelle crise." },
      { titre: "5. Adapter les moments partagés à l'énergie du jour", texte: "Privilégier un moment calme à la maison, une courte promenade ou un appel doux quand une longue sortie demande trop d'effort." },
    ],
  };
}

export function defaultAssociations() {
  return {
    titre: "Associations et repères utiles autour de l'endométriose",
    chapo: "Des pistes d'information fiables, des associations de patientes et des conseils pratiques pour préparer vos rendez-vous médicaux.",
    associationsTitre: "Associations et information fiable sur l'endométriose",
    associations: [
      { nom: 'EndoFrance', description: "Association française de lutte contre l'endométriose animée par des patientes expertes : fiches médicales relues, groupes de parole et actions locales.", adresse: 'https://www.endofrance.org' },
      { nom: 'EndoMind', description: 'Association engagée pour la sensibilisation du grand public, le soutien aux personnes concernées et le financement de la recherche.', adresse: 'https://www.endomind.org' },
    ],
    reperesTitre: 'Repères doux pour préparer votre parcours de soin',
    reperes: [
      { titre: 'Tenir un petit carnet de symptômes sur 2 à 3 cycles', texte: "Noter les dates, l'intensité de la douleur (de 1 à 10), les signes digestifs, urinaires ou musculaires, et ce qui empêche de dormir ou de travailler." },
      { titre: 'Préparer deux ou trois questions avant la consultation', texte: 'Les écrire sur un papier aide à garder le fil même les jours de grande fatigue.' },
      { titre: 'Se faire accompagner si besoin', texte: 'Venir avec un proche de confiance permet parfois de mieux retenir les explications et de se sentir soutenue.' },
      { titre: 'Oser demander un second avis', texte: "Si vos douleurs restent banalisées ou sans réponse, consulter un professionnel formé ou s'orienter vers une filière régionale endométriose est tout à fait légitime." },
    ],
  };
}

/** Le contenu affiché d'une page : celui de l'autrice s'il existe, sinon celui de la maquette. */
export function pageContent(site, key) {
  const stored = site && site.pages && site.pages[key];
  if (key === 'comprendre') {
    return stored && stored.personnalise ? stored : defaultComprendre();
  }
  if (key === 'associations') {
    return stored && stored.personnalise ? stored : defaultAssociations();
  }
  return stored || {};
}

/** Vrai quand l'autrice a enregistré sa propre version de la page. */
export function isPagePersonalized(site, key) {
  return Boolean(site && site.pages && site.pages[key] && site.pages[key].personnalise);
}

function clean(value, max) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : '';
}

function cleanPairs(raw, { first, second, max = LIMITS.items }) {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((item) => ({
      [first]: clean(item && item[first], first === 'valeur' ? 60 : LIMITS.court + 80),
      [second]: clean(item && item[second], LIMITS.texte),
    }))
    .filter((item) => item[first] || item[second])
    .slice(0, max);
}

/**
 * Une page enregistrée par l'autrice, propre. normalizeBlocks vient du magasin (mêmes règles que
 * les articles) ; makeError fabrique l'erreur lisible.
 */
export function normalizePage(key, raw, { normalizeBlocks, makeError = (message) => new Error(message) }) {
  const source = raw && typeof raw === 'object' ? raw : {};
  if (key === 'parcours') {
    return { personnalise: true, blocs: normalizeBlocks(source.blocs, { allowEmpty: true }) };
  }
  if (key === 'comprendre') {
    return {
      personnalise: true,
      titre: clean(source.titre, LIMITS.titre) || defaultComprendre().titre,
      chapo: clean(source.chapo, LIMITS.chapo),
      chiffres: cleanPairs(source.chiffres, { first: 'valeur', second: 'texte', max: 4 }),
      blocs: normalizeBlocks(source.blocs, { allowEmpty: true }),
      gestesTitre: clean(source.gestesTitre, LIMITS.titre),
      gestes: cleanPairs(source.gestes, { first: 'titre', second: 'texte' }),
    };
  }
  if (key === 'associations') {
    const associations = (Array.isArray(source.associations) ? source.associations : [])
      .map((item) => {
        const nom = clean(item && item.nom, LIMITS.court);
        const rawAddress = clean(item && item.adresse, 300);
        const adresse = rawAddress ? sanitizeUrl(rawAddress) : '';
        if (rawAddress && !/^https?:\/\//i.test(adresse)) {
          throw makeError(`L'adresse de « ${nom || 'l’association'} » doit commencer par https://`);
        }
        return { nom, description: clean(item && item.description, LIMITS.texte), adresse };
      })
      .filter((item) => item.nom || item.description)
      .slice(0, LIMITS.items);
    return {
      personnalise: true,
      titre: clean(source.titre, LIMITS.titre) || defaultAssociations().titre,
      chapo: clean(source.chapo, LIMITS.chapo),
      associationsTitre: clean(source.associationsTitre, LIMITS.titre),
      associations,
      reperesTitre: clean(source.reperesTitre, LIMITS.titre),
      reperes: cleanPairs(source.reperes, { first: 'titre', second: 'texte' }),
    };
  }
  throw makeError('Cette page n’existe pas.');
}

/** Ce que l'onglet « Mes pages » affiche : le contenu actuel de chaque page et son état. */
export function describePagesForEditing(site) {
  return {
    parcours: {
      personnalise: isPagePersonalized(site, 'parcours'),
      blocs: site && Array.isArray(site.aboutBlocks) ? site.aboutBlocks : [],
    },
    comprendre: { ...pageContent(site, 'comprendre'), personnalise: isPagePersonalized(site, 'comprendre') },
    associations: { ...pageContent(site, 'associations'), personnalise: isPagePersonalized(site, 'associations') },
  };
}
