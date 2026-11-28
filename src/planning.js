/**
 * Rythme de publication : les créneaux de la semaine (jours et heure, heure de Paris) et le
 * prochain créneau libre pour programmer un article.
 *
 * Un créneau est libre quand aucun autre article n'est publié ou programmé ce jour-là : le
 * carnet garde ainsi un rythme régulier, sans rafale.
 */
export const TIME_ZONE = 'Europe/Paris';
export const DEFAULT_RHYTHM = Object.freeze({ jours: [2, 5], heure: '18:00' });
export const DAY_LABELS = Object.freeze(['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche']);

const WEEKDAY_INDEX = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const MAX_DAYS_AHEAD = 120;

export function normalizeRhythm(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const jours = Array.isArray(source.jours)
    ? [...new Set(source.jours.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b)
    : [...DEFAULT_RHYTHM.jours];
  const heure = typeof source.heure === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(source.heure.trim())
    ? source.heure.trim()
    : DEFAULT_RHYTHM.heure;
  return { jours, heure };
}

/** Date et heure de Paris d'un instant : année, mois, jour, jour de la semaine (1 = lundi). */
export function zonedParts(date, timeZone = TIME_ZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date).map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAY_INDEX[parts.weekday],
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function offsetMinutes(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
}

/** L'instant qui correspond à une heure locale de Paris (changements d'heure compris). */
export function zonedTimeToUtc({ year, month, day, hour, minute }, timeZone = TIME_ZONE) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let result = guess - offsetMinutes(new Date(guess), timeZone) * 60000;
  // Second passage : l'écart peut changer entre l'estimation et le résultat (heure d'été).
  result = guess - offsetMinutes(new Date(result), timeZone) * 60000;
  return new Date(result);
}

function dayKey(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Jours déjà pris par un article publié ou programmé (hors l'article qu'on programme). */
function occupiedDays(articles, excludeId, timeZone) {
  const days = new Set();
  for (const article of Array.isArray(articles) ? articles : []) {
    if (!article || article.id === excludeId) {
      continue;
    }
    const when = article.status === 'scheduled' ? article.publishAt : (article.status === 'published' ? article.publishedAt : null);
    const time = Date.parse(when || '');
    if (!Number.isNaN(time)) {
      days.add(dayKey(new Date(time), timeZone));
    }
  }
  return days;
}

/** Le prochain créneau du rythme, strictement à venir, un jour où rien d'autre ne paraît. */
export function nextFreeSlot({ rhythm, articles = [], now = new Date(), excludeId = '', timeZone = TIME_ZONE } = {}) {
  const { jours, heure } = normalizeRhythm(rhythm);
  if (jours.length === 0) {
    return null;
  }
  const [hour, minute] = heure.split(':').map(Number);
  const taken = occupiedDays(articles, excludeId, timeZone);
  const start = zonedParts(now, timeZone);
  for (let offset = 0; offset <= MAX_DAYS_AHEAD; offset += 1) {
    const civil = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const candidate = zonedTimeToUtc({
      year: civil.getUTCFullYear(),
      month: civil.getUTCMonth() + 1,
      day: civil.getUTCDate(),
      hour,
      minute,
    }, timeZone);
    if (candidate.getTime() <= now.getTime()) {
      continue;
    }
    const parts = zonedParts(candidate, timeZone);
    if (!jours.includes(parts.weekday)) {
      continue;
    }
    if (taken.has(dayKey(candidate, timeZone))) {
      continue;
    }
    return candidate;
  }
  return null;
}

/** « mardi 9 décembre à 18 h 00 », heure de Paris. */
export function formatSlot(date, timeZone = TIME_ZONE) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return '';
  }
  const label = new Intl.DateTimeFormat('fr-FR', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(date);
  const p = zonedParts(date, timeZone);
  return `${label} à ${p.hour} h ${String(p.minute).padStart(2, '0')}`;
}
