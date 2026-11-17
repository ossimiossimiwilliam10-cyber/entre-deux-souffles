/**
 * Resilient, contract-driven semantic Playwright locators and French normalization helpers.
 * Avoids brittle CSS class selectors or positional nth-child queries.
 */

export function normFr(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export const R2_CATEGORY_SLUGS = [
  'comprendre-endometriose',
  'manque-de-repit',
  'idees-sombres',
  'courbatures-fatigue',
  'impact-sur-la-vie',
  'vivre-avec',
];

export const PUBLIC_ROUTES = [
  '/',
  '/articles',
  '/comprendre',
  '/a-propos',
  '/ressources',
];

export function mainLandmark(page) {
  return page.getByRole('main').or(page.locator('main')).first();
}

export function primaryHeading(page) {
  return page.locator('main h1, h1').first();
}

export function navRegion(page) {
  return page.getByRole('navigation').first();
}

export function footerRegion(page) {
  return page.getByRole('contentinfo').or(page.locator('footer')).first();
}

export function adminFooterLink(page) {
  return page.locator('footer a[href="/admin"], a[href="/admin"]').first();
}

export function mobileMenuToggle(page) {
  return page
    .getByRole('button', { name: /menu|navigation|ouvrir|fermer/i })
    .first();
}

export function searchInput(page) {
  return page
    .getByRole('searchbox')
    .or(page.getByPlaceholder(/recherch/i))
    .or(page.getByLabel(/recherch/i))
    .and(page.locator(':visible'))
    .first();
}

export function comfortSizeButton(page, sizeLabel) {
  const rx =
    normFr(sizeLabel) === 'agrandie'
      ? /agrandi|grand|plus grand|a\+/i
      : /standard|normal|moyen/i;
  return page.getByRole('button', { name: rx }).first();
}

export function comfortThemeButton(page, themeLabel) {
  const norm = normFr(themeLabel);
  let rx = /papier|clair/i;
  if (norm === 'sepia') rx = /s[eé]pia/i;
  else if (norm === 'soir') rx = /soir|sombre|nuit/i;
  return page.getByRole('button', { name: rx }).first();
}

export function readingProgressElement(page) {
  return page
    .getByRole('progressbar')
    .or(page.locator('progress, [data-reading-progress], [aria-label*="progression" i], [id*="progress"]'))
    .first();
}

export async function adminTabControl(page, nameRegex) {
  const visible = page.locator(':visible');
  const tab = page.getByRole('tab', { name: nameRegex }).and(visible).first();
  if ((await tab.count()) > 0) return tab;

  const btn = page.getByRole('button', { name: nameRegex }).and(visible).first();
  if ((await btn.count()) > 0) return btn;

  return page
    .locator('[role="tablist"]')
    .getByRole('link', { name: nameRegex })
    .and(page.locator(':visible:not([href="/"]):not([href$=".html"])'))
    .first();
}

export function createArticleButton(page) {
  return page
    .getByRole('button', { name: /nouvel article|cr[eé]er.*article|[eé]crire.*article/i })
    .or(page.getByRole('link', { name: /nouvel article|[eé]crire/i }))
    .first();
}

export function articleTitleInput(page) {
  const nonSearch = page.locator(
    'input:not([type="search"]):not([role="searchbox"]):not([placeholder*="recherch" i]):not([aria-label*="recherch" i])'
  );
  const titleRx = /^(?!.*(?:sous-titre|blog|site|recherch))(?=.*\btitre\b)/i;
  const byLabel = page.getByLabel(titleRx).and(nonSearch);
  const byPlaceholder = page.getByPlaceholder(titleRx).and(nonSearch);
  return byLabel.or(byPlaceholder).first();
}

export function articleSubtitleInput(page) {
  return page
    .getByLabel(/sous-titre|accroche/i)
    .or(page.getByPlaceholder(/sous-titre|accroche/i))
    .first();
}

export function articleExcerptInput(page) {
  return page
    .getByLabel(/r[eé]sum[eé]|extrait|chapeau/i)
    .or(page.getByPlaceholder(/r[eé]sum[eé]|extrait/i))
    .first();
}

export function articleAuthorNoteInput(page) {
  return page
    .getByLabel(/note.*autrice|mot.*autrice|note personnelle/i)
    .or(page.getByPlaceholder(/note.*autrice|mot/i))
    .first();
}

export function articleCategorySelect(page) {
  return page
    .getByLabel(/th[eè]m|cat[eé]gorie/i)
    .or(page.locator('select[name*="category" i], select[name*="theme" i], select').first())
    .first();
}

export function articleMoodSelect(page) {
  return page
    .getByLabel(/ton|humeur|registre/i)
    .or(page.locator('select[name*="mood" i], select[name*="ton" i]').first())
    .first();
}

export function blockAddButton(page, blockTypeRegex) {
  return page.getByRole('button', { name: blockTypeRegex }).first();
}

export function previewButton(page) {
  return page.getByRole('button', { name: /aper[cç]u|pr[eé]visualis/i }).first();
}

export async function saveDraftButton(page) {
  const visible = page.locator(':visible');
  const specific = page
    .getByRole('button', { name: /enregistrer.*brouillon|sauvegarder.*brouillon/i })
    .and(visible)
    .first();
  if ((await specific.count()) > 0) return specific;
  return page
    .getByRole('button', { name: /enregistrer|sauvegarder/i })
    .and(visible)
    .first();
}

export async function saveArticleButton(page) {
  const visible = page.locator(':visible');
  const specific = page
    .getByRole('button', {
      name: /enregistrer les modifications|mettre [àa] jour|sauvegarder les modifications|^enregistrer$/i,
    })
    .and(visible)
    .first();
  if ((await specific.count()) > 0) return specific;
  return await saveDraftButton(page);
}

export function saveSettingsButton(page) {
  const formBtn = page
    .locator('form:visible button[type="submit"], form:visible button')
    .filter({ hasText: /enregistrer|sauvegarder|mettre [àa] jour|valider/i })
    .first();
  const anyBtn = page
    .getByRole('button', {
      name: /enregistrer.*(?:param[eè]tres|r[eé]glages|blog|modifications)|sauvegarder|mettre [àa] jour|^enregistrer$/i,
    })
    .and(page.locator(':visible'))
    .first();
  return formBtn.or(anyBtn).first();
}

export function publishButton(page) {
  return page
    .getByRole('button', { name: /^publier|publier l['’]article|mettre en ligne/i })
    .first();
}

export function unpublishButton(page) {
  return page
    .getByRole('button', { name: /d[eé]publier|retirer.*ligne|repasser en brouillon/i })
    .first();
}

export function confirmDialog(page) {
  return page.getByRole('dialog').or(page.locator('[role="alertdialog"], dialog[open]')).first();
}

export function confirmDeleteButton(page) {
  return confirmDialog(page).getByRole('button', { name: /supprimer|confirmer|oui/i }).first();
}

export function cancelDialogButton(page) {
  return confirmDialog(page).getByRole('button', { name: /annuler|garder|fermer|non/i }).first();
}

export function mediaFileInput(page) {
  return page.locator('input[type="file"]').first();
}

export async function ensureMediaFileInput(page) {
  const input = mediaFileInput(page);
  if ((await input.count()) > 0) {
    return input;
  }
  const triggers = [
    page.getByRole('button', {
      name: /image personnalis[eé]e|t[eé]l[eé]verser|importer.*image|m[eé]diath[eè]que|ajouter.*image/i,
    }),
    page.getByRole('button', { name: /^image$/i }),
    page.getByRole('button', { name: /\bimage\b/i }),
  ];
  for (const trig of triggers) {
    const visibleTrig = trig.and(page.locator(':visible')).first();
    if ((await visibleTrig.count()) > 0) {
      await visibleTrig.click();
      await page.waitForTimeout(100);
      if ((await input.count()) > 0) {
        return input;
      }
    }
  }
  await input.waitFor({ state: 'attached', timeout: 3000 });
  return input;
}

export function exportSiteButton(page) {
  return page
    .getByRole('button', { name: /exporter le site|g[eé]n[eé]rer.*site|lancer.*export|^exporter$/i })
    .or(page.locator('button:visible').filter({ hasText: /exporter/i }).last())
    .first();
}

export function findAdminArticleRow(page, title) {
  return page
    .locator('tr, li, article, div')
    .filter({ hasText: title })
    .filter({ has: page.getByRole('button', { name: /modifier|[eé]diter|publier|d[eé]publier|supprimer/i }) })
    .last();
}

