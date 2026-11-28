/**
 * Script d'amélioration progressive côté navigateur — Blog « Entre deux souffles ».
 *
 * Fonctionnalités :
 * - Gestion et mémorisation locale du mode Confort de lecture (Papier / Sépia / Soir,
 *   taille Standard / Agrandie) pour adapter l'affichage à la fatigue visuelle.
 * - Calcul en temps réel de la barre de progression de lecture au fil du défilement.
 * - Pilotage accessible du menu de navigation mobile (tiroir repliable, touche Échap).
 * - Filtrage instantané hors-ligne des récits lors de la consultation d'un export statique.
 */
(() => {
  'use strict';

  const THEME_KEY = 'eds_reading_theme';
  const SIZE_KEY = 'eds_reading_size';
  const VALID_THEMES = new Set(['papier', 'sepia', 'soir']);
  const VALID_SIZES = new Set(['standard', 'agrandie']);

  function safeGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Stockage local indisponible : on continue sans bloquer la lecture
    }
  }

  function applyReadingPreferences(theme, size) {
    const safeTheme = VALID_THEMES.has(theme) ? theme : 'papier';
    const safeSize = VALID_SIZES.has(size) ? size : 'standard';

    document.documentElement.setAttribute('data-reading-theme', safeTheme);
    document.documentElement.setAttribute('data-comfort-theme', safeTheme);
    document.documentElement.setAttribute('data-reading-size', safeSize);

    const themeButtons = document.querySelectorAll('[data-comfort-theme]');
    themeButtons.forEach((btn) => {
      const active = btn.getAttribute('data-comfort-theme') === safeTheme;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const sizeButtons = document.querySelectorAll('[data-comfort-size]');
    sizeButtons.forEach((btn) => {
      const active = btn.getAttribute('data-comfort-size') === safeSize;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function initReadingComfort() {
    let currentTheme = safeGet(THEME_KEY);
    if (!VALID_THEMES.has(currentTheme)) {
      currentTheme = document.documentElement.getAttribute('data-reading-theme') || 'papier';
    }

    let currentSize = safeGet(SIZE_KEY);
    if (!VALID_SIZES.has(currentSize)) {
      currentSize = document.documentElement.getAttribute('data-reading-size') || 'standard';
    }

    applyReadingPreferences(currentTheme, currentSize);

    document.querySelectorAll('[data-comfort-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTheme = btn.getAttribute('data-comfort-theme');
        if (!VALID_THEMES.has(nextTheme)) {
          return;
        }
        currentTheme = nextTheme;
        safeSet(THEME_KEY, currentTheme);
        applyReadingPreferences(currentTheme, currentSize);
      });
    });

    document.querySelectorAll('[data-comfort-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSize = btn.getAttribute('data-comfort-size');
        if (!VALID_SIZES.has(nextSize)) {
          return;
        }
        currentSize = nextSize;
        safeSet(SIZE_KEY, currentSize);
        applyReadingPreferences(currentTheme, currentSize);
      });
    });
  }

  function initMobileNav() {
    const toggle = document.querySelector('[data-nav-toggle]');
    const menu = document.querySelector('[data-nav-menu]');
    if (!toggle || !menu) {
      return;
    }

    function setMenuOpen(open) {
      menu.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.setAttribute(
        'aria-label',
        open ? 'Fermer le menu de navigation' : 'Ouvrir le menu de navigation'
      );
    }

    toggle.addEventListener('click', () => {
      const isOpen = toggle.getAttribute('aria-expanded') === 'true';
      setMenuOpen(!isOpen);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
        setMenuOpen(false);
        toggle.focus();
      }
    });

    document.addEventListener('click', (event) => {
      if (toggle.getAttribute('aria-expanded') !== 'true') {
        return;
      }
      if (!menu.contains(event.target) && !toggle.contains(event.target)) {
        setMenuOpen(false);
      }
    });

    menu.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        setMenuOpen(false);
      });
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 860 && toggle.getAttribute('aria-expanded') === 'true') {
        setMenuOpen(false);
      }
    });
  }

  function initReadingProgress() {
    const fill = document.querySelector('[data-reading-progress]');
    const articleEl = document.querySelector('[data-article-content]');
    if (!fill || !articleEl) {
      return;
    }

    function updateProgress() {
      const rect = articleEl.getBoundingClientRect();
      const viewportH = window.innerHeight || document.documentElement.clientHeight || 800;
      const docScrollTop = window.scrollY || document.documentElement.scrollTop || 0;
      const docMaxScroll = Math.max(1, document.documentElement.scrollHeight - viewportH);
      const totalScrollable = Math.max(1, articleEl.offsetHeight - viewportH * 0.45);
      const passed = Math.max(0, viewportH * 0.35 - rect.top);
      const articlePct = (passed / totalScrollable) * 100;
      const docPct = (docScrollTop / docMaxScroll) * 100;
      const pct = docScrollTop <= 2 ? 0 : Math.min(100, Math.max(articlePct, docPct));
      fill.style.width = `${pct.toFixed(1)}%`;
      fill.setAttribute('data-reading-progress', pct.toFixed(1));
    }

    window.addEventListener('scroll', updateProgress, { passive: true });
    window.addEventListener('resize', updateProgress, { passive: true });
    updateProgress();
  }

  function normalizeText(value) {
    return String(value || '')
      .replace(/[œŒ]/g, 'oe')
      .replace(/[æÆ]/g, 'ae')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function initStaticCatalogSearch() {
    const form = document.querySelector('[data-articles-filter-form][data-static-export="true"]');
    if (!form) {
      return;
    }

    const input = form.querySelector('input[name="q"]');
    const cards = Array.from(document.querySelectorAll('[data-article-card]'));
    const countEl = document.querySelector('[data-articles-count]');
    const emptyState = document.querySelector('[data-static-empty-state]');
    const resetBtn = document.querySelector('[data-static-reset]');
    if (!input || cards.length === 0) {
      return;
    }

    function applyFilter() {
      const needle = normalizeText(input.value);
      let visibleCount = 0;

      cards.forEach((card) => {
        const haystack = normalizeText(card.getAttribute('data-search') || card.textContent);
        const matches = !needle || haystack.includes(needle);
        card.hidden = !matches;
        if (matches) {
          visibleCount += 1;
        }
      });

      if (countEl) {
        countEl.textContent = visibleCount === 1
          ? '1 récit affiché'
          : `${visibleCount} récits affichés`;
      }

      if (emptyState) {
        emptyState.hidden = visibleCount > 0;
      }
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      applyFilter();
    });
    input.addEventListener('input', applyFilter);
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        input.value = '';
        applyFilter();
        input.focus();
      });
    }
  }

  // « Copier le lien » n'apparaît que si le navigateur sait copier : sinon les liens de partage
  // suffisent.
  function initCopyLink() {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      return;
    }
    document.querySelectorAll('[data-copy-link]').forEach((btn) => {
      const label = btn.textContent;
      btn.hidden = false;
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.getAttribute('data-copy-link') || window.location.href);
          btn.textContent = 'Lien copié';
        } catch {
          btn.textContent = 'Copie impossible';
        }
        window.setTimeout(() => {
          btn.textContent = label;
        }, 2000);
      });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initReadingComfort();
    initMobileNav();
    initReadingProgress();
    initStaticCatalogSearch();
    initCopyLink();
  });
})();
