/**
 * Logique interactive de l'Espace d'écriture (/admin) — Blog « Entre deux souffles ».
 *
 * Architecture :
 * - Navigation par onglets avec garde-fou anti-perte en cas de modifications non enregistrées.
 * - Éditeur visuel modulaire par blocs (Paragraphe, Sous-titre, Citation, Encadré, Liste, Image)
 *   avec réorganisation dynamique, prévisualisation fidèle et téléversement binaire d'illustrations.
 * - Synchronisation complète du cycle de vie des récits (brouillon, publication, dépublication,
 *   suppression sécurisée) ainsi que des sauvegardes et de l'export statique en un clic.
 */
(function initAdminWorkspace() {
  // Toutes les demandes de cette page passent par ici : si la session est terminée, la page de
  // connexion remplace l'Espace d'écriture au lieu d'afficher une erreur incompréhensible.
  const nativeFetch = window.fetch.bind(window);
  async function fetch(input, init) {
    const res = await nativeFetch(input, { credentials: 'same-origin', ...(init || {}) });
    if (res.status === 401) {
      window.location.assign('/admin');
    }
    return res;
  }

  let siteState = null;
  let articlesState = [];
  let currentArticleId = '';
  let currentArticleVisibility = 'draft';
  let isDirty = false;
  let pendingDeleteId = '';
  let blockCounter = 0;

  let activeStateFilter = 'all';

  function normFr(str) {
    return String(str || '')
      .replace(/[œŒ]/g, 'oe')
      .replace(/[æÆ]/g, 'ae')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, isError = false) {
    const toast = document.getElementById('admin-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.toggle('is-error', Boolean(isError));
    toast.hidden = false;
  }

  function switchTab(targetTabName, { skipGuard = false } = {}) {
    const currentActiveBtn = document.querySelector('[data-admin-tab].is-active');
    const currentTabName = currentActiveBtn ? currentActiveBtn.getAttribute('data-admin-tab') : 'articles';

    if (!skipGuard && currentTabName === 'editor' && targetTabName !== 'editor' && isDirty) {
      const proceed = window.confirm(
        "Vous avez des modifications non enregistrées dans votre récit. Souhaitez-vous quitter l'atelier d'écriture ?"
      );
      if (!proceed) {
        return false;
      }
    }

    const tabButtons = document.querySelectorAll('[data-admin-tab]');
    tabButtons.forEach((btn) => {
      const isTarget = btn.getAttribute('data-admin-tab') === targetTabName;
      btn.classList.toggle('is-active', isTarget);
      btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
    });

    const panels = document.querySelectorAll('[data-admin-panel]');
    panels.forEach((panel) => {
      const isTarget = panel.getAttribute('data-admin-panel') === targetTabName;
      panel.hidden = !isTarget;
    });

    return true;
  }

  function updateStatsCounters(articles) {
    const list = Array.isArray(articles) ? articles : [];
    const total = list.length;
    const pub = list.filter((a) => a && a.status === 'published').length;
    const scheduled = list.filter((a) => a && a.status === 'scheduled').length;
    const drafts = total - pub - scheduled;

    const elTotal = document.getElementById('stat-total-count');
    const elPub = document.getElementById('stat-published-count');
    const elScheduled = document.getElementById('stat-scheduled-count');
    const elDraft = document.getElementById('stat-draft-count');
    if (elTotal) elTotal.textContent = String(total);
    if (elPub) elPub.textContent = String(pub);
    if (elScheduled) elScheduled.textContent = String(scheduled);
    if (elDraft) elDraft.textContent = String(drafts);
  }

  // « mardi 9 décembre à 18 h 00 », heure de Paris.
  function formatSlotFr(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const day = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long',
    }).format(date);
    const time = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', hour: 'numeric', minute: '2-digit',
    }).format(date).replace(':', ' h ');
    return `${day} à ${time}`;
  }

  // Valeur d'un champ « date et heure » (heure de l'appareil) vers une date complète, et retour.
  function localInputToIso(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
  }

  function isoToLocalInput(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function findCategoryLabel(slug) {
    const categories = siteState && Array.isArray(siteState.categories) ? siteState.categories : [];
    const found = categories.find((c) => c && c.slug === slug);
    return found ? found.label : 'Carnet';
  }

  function renderArticlesTable(articles) {
    const tbody = document.getElementById('admin-articles-tbody');
    if (!tbody) return;

    const list = Array.isArray(articles) ? articles : [];
    tbody.innerHTML = list
      .map((art) => {
        const isPub = art.status === 'published';
        const isScheduled = art.status === 'scheduled';
        const catLabel = findCategoryLabel(art.category);
        let stateKey = 'brouillon';
        let stateLabel = 'Brouillon';
        let stateClass = 'admin-badge--brouillon';
        if (isPub) {
          stateKey = 'published';
          stateLabel = 'Publié en ligne';
          stateClass = 'admin-badge--published';
        } else if (isScheduled) {
          stateKey = 'programme';
          stateLabel = `Programmé · ${formatSlotFr(art.publishAt)}`;
          stateClass = 'admin-badge--programme';
        }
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
            <span class="admin-article-row__meta">${escapeHtml(catLabel)} · ${Number(art.readingTimeMinutes) || 1} min</span>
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
      .join('');

    applyArticleListFilter();
  }

  function applyArticleListFilter() {
    const searchInput = document.getElementById('admin-search-input');
    const emptyBox = document.getElementById('admin-articles-empty');

    const query = normFr(searchInput ? searchInput.value : '');
    const stateFilter = activeStateFilter || 'all';

    const rows = document.querySelectorAll('[data-article-row]');
    let visibleCount = 0;

    rows.forEach((row) => {
      const rowState = row.getAttribute('data-article-state') || '';
      const rowSearch = normFr(row.getAttribute('data-article-search') || row.textContent || '');
      const matchesState = stateFilter === 'all' || rowState === stateFilter;
      const matchesQuery = !query || rowSearch.includes(query);
      const show = matchesState && matchesQuery;
      row.hidden = !show;
      if (show) visibleCount += 1;
    });

    if (emptyBox) {
      emptyBox.hidden = visibleCount > 0;
    }
  }

  function createBlockCardElement(block = {}) {
    blockCounter += 1;
    const type = block.type || 'paragraph';
    const blockId = block.id || `bloc-${Date.now()}-${blockCounter}`;

    const wrapper = document.createElement('div');
    wrapper.className = 'admin-block-card';
    wrapper.setAttribute('data-block-card', '');
    wrapper.setAttribute('data-block-type', type);
    wrapper.setAttribute('data-block-id', blockId);

    const typeLabels = {
      paragraph: 'Paragraphe',
      heading: 'Sous-titre de section',
      quote: 'Citation mise en avant',
      callout: 'Encadré repère',
      list: 'Liste à puces (un point par ligne)',
      image: 'Illustration dans le texte',
    };

    let fieldsHtml = '';
    if (type === 'paragraph') {
      fieldsHtml = `<div class="admin-field">
        <label>Texte du paragraphe</label>
        <textarea class="admin-textarea" rows="3" data-block-field="text" placeholder="Écrivez votre paragraphe ici...">${escapeHtml(block.text || '')}</textarea>
      </div>`;
    } else if (type === 'heading') {
      fieldsHtml = `<div class="admin-field">
        <label>Intitulé du sous-titre</label>
        <input type="text" class="admin-input" data-block-field="text" value="${escapeHtml(block.text || '')}" placeholder="Ex. Comprendre ce qui se joue">
      </div>`;
    } else if (type === 'quote') {
      fieldsHtml = `<div class="admin-field">
        <label>Parole ou citation</label>
        <textarea class="admin-textarea" rows="2" data-block-field="text" placeholder="Votre phrase mise en exergue...">${escapeHtml(block.text || '')}</textarea>
      </div>
      <div class="admin-field">
        <label>Signature ou précision (facultatif)</label>
        <input type="text" class="admin-input" data-block-field="attribution" value="${escapeHtml(block.attribution || '')}" placeholder="Ex. Carnet personnel">
      </div>`;
    } else if (type === 'callout') {
      fieldsHtml = `<div class="admin-field">
        <label>Titre de l'encadré repère</label>
        <input type="text" class="admin-input" data-block-field="title" value="${escapeHtml(block.title || '')}" placeholder="Ex. À retenir">
      </div>
      <div class="admin-field">
        <label>Texte de l'encadré</label>
        <textarea class="admin-textarea" rows="3" data-block-field="text" placeholder="Explication ou repère important...">${escapeHtml(block.text || '')}</textarea>
      </div>`;
    } else if (type === 'list') {
      const itemsText = Array.isArray(block.items) ? block.items.join('\n') : (block.text || '');
      fieldsHtml = `<div class="admin-field">
        <label>Éléments de la liste (écrivez un point par ligne)</label>
        <textarea class="admin-textarea" rows="3" data-block-field="items" placeholder="Premier point&#10;Deuxième point">${escapeHtml(itemsText)}</textarea>
      </div>`;
    } else if (type === 'image') {
      fieldsHtml = `<div class="admin-field">
        <label>Adresse de l'image</label>
        <input type="text" class="admin-input" data-block-field="url" value="${escapeHtml(block.url || '/assets/covers/sauge-espoir.svg')}" placeholder="/uploads/mon-image.png">
      </div>
      <div class="admin-grid-2">
        <div class="admin-field">
          <label>Description de l'image (pour l'accessibilité)</label>
          <input type="text" class="admin-input" data-block-field="alt" value="${escapeHtml(block.alt || '')}" placeholder="Description courte de l'image">
        </div>
        <div class="admin-field">
          <label>Légende sous l'image (facultatif)</label>
          <input type="text" class="admin-input" data-block-field="caption" value="${escapeHtml(block.caption || '')}" placeholder="Légende douce">
        </div>
      </div>`;
    }

    wrapper.innerHTML = `<div class="admin-block-card__head">
      <span class="admin-block-card__type">${escapeHtml(typeLabels[type] || 'Bloc')}</span>
      <div class="admin-block-card__controls">
        <button type="button" class="btn btn-secondary btn-sm" data-block-move="up">Monter</button>
        <button type="button" class="btn btn-secondary btn-sm" data-block-move="down">Descendre</button>
        <button type="button" class="btn btn-secondary btn-sm" data-block-remove>Retirer</button>
      </div>
    </div>
    ${fieldsHtml}`;

    wrapper.addEventListener('input', () => {
      isDirty = true;
    });

    return wrapper;
  }

  function resetEditorForNewArticle() {
    currentArticleId = '';
    currentArticleVisibility = 'draft';
    isDirty = false;

    const idInput = document.getElementById('article-id-input');
    const titleInput = document.getElementById('article-title-input');
    const subtitleInput = document.getElementById('article-subtitle-input');
    const excerptInput = document.getElementById('article-excerpt-input');
    const noteInput = document.getElementById('article-author-note-input');
    const categorySelect = document.getElementById('article-category-select');
    const moodSelect = document.getElementById('article-mood-select');
    const supportCheck = document.getElementById('article-support-banner');
    const featuredCheck = document.getElementById('article-featured');
    const coverPreset = document.getElementById('article-cover-preset');
    const coverUrl = document.getElementById('article-cover-url');
    const coverAlt = document.getElementById('article-cover-alt');
    const blocksList = document.getElementById('admin-blocks-list');
    const headingTitle = document.getElementById('editor-heading-title');
    const previewWrap = document.getElementById('admin-preview-wrapper');

    if (idInput) idInput.value = '';
    if (titleInput) titleInput.value = '';
    if (subtitleInput) subtitleInput.value = '';
    if (excerptInput) excerptInput.value = '';
    if (noteInput) noteInput.value = '';
    if (categorySelect) categorySelect.value = 'vivre-avec';
    if (moodSelect) moodSelect.value = 'temoignage';
    if (supportCheck) supportCheck.checked = false;
    if (featuredCheck) featuredCheck.checked = false;
    if (coverPreset) coverPreset.value = 'aube-terracotta';
    if (coverUrl) coverUrl.value = '/assets/covers/aube-terracotta.svg';
    if (coverAlt) coverAlt.value = 'Illustration douce aux tons terracotta et papier';
    if (headingTitle) headingTitle.textContent = 'Composer un nouveau récit';
    if (previewWrap) previewWrap.hidden = true;
    const publishAtInput = document.getElementById('article-publish-at');
    if (publishAtInput) publishAtInput.value = '';
    const annonceSection = document.getElementById('admin-annonce');
    if (annonceSection) annonceSection.hidden = true;

    if (blocksList) {
      blocksList.innerHTML = '';
    }
    document.dispatchEvent(new CustomEvent('eds:article-ouvert', { detail: { id: '' } }));
  }

  function populateEditorWithArticle(article) {
    if (!article) return;
    currentArticleId = article.id || '';
    currentArticleVisibility = ['published', 'scheduled'].includes(article.status) ? article.status : 'draft';
    // Un article programmé dont l'heure est passée est publié : il se modifie comme tel.
    if (article.status === 'scheduled' && Date.parse(article.publishAt || '') <= Date.now()) {
      currentArticleVisibility = 'published';
    }
    isDirty = false;
    const publishAtInput = document.getElementById('article-publish-at');
    if (publishAtInput) {
      publishAtInput.value = article.status === 'scheduled' ? isoToLocalInput(article.publishAt) : '';
    }

    const idInput = document.getElementById('article-id-input');
    const titleInput = document.getElementById('article-title-input');
    const subtitleInput = document.getElementById('article-subtitle-input');
    const excerptInput = document.getElementById('article-excerpt-input');
    const noteInput = document.getElementById('article-author-note-input');
    const categorySelect = document.getElementById('article-category-select');
    const moodSelect = document.getElementById('article-mood-select');
    const supportCheck = document.getElementById('article-support-banner');
    const featuredCheck = document.getElementById('article-featured');
    const coverPreset = document.getElementById('article-cover-preset');
    const coverUrl = document.getElementById('article-cover-url');
    const coverAlt = document.getElementById('article-cover-alt');
    const blocksList = document.getElementById('admin-blocks-list');
    const headingTitle = document.getElementById('editor-heading-title');
    const previewWrap = document.getElementById('admin-preview-wrapper');

    if (idInput) idInput.value = article.id || '';
    if (titleInput) titleInput.value = article.title || '';
    if (subtitleInput) subtitleInput.value = article.subtitle || '';
    if (excerptInput) excerptInput.value = article.excerpt || '';
    if (noteInput) noteInput.value = article.authorNote || '';
    if (categorySelect && article.category) categorySelect.value = article.category;
    if (moodSelect && article.mood) moodSelect.value = article.mood;
    if (supportCheck) supportCheck.checked = Boolean(article.showSupportBanner);
    if (featuredCheck) featuredCheck.checked = Boolean(article.featured);

    if (article.cover) {
      if (coverUrl) coverUrl.value = article.cover.imageUrl || '/assets/covers/aube-terracotta.svg';
      if (coverAlt) coverAlt.value = article.cover.alt || '';
      if (coverPreset) {
        coverPreset.value = article.cover.type === 'upload' ? 'custom-upload' : (article.cover.presetId || 'aube-terracotta');
      }
    }

    if (headingTitle) {
      headingTitle.textContent = `Modifier : ${article.title || 'Récit'}`;
    }
    if (previewWrap) {
      previewWrap.hidden = true;
    }

    if (blocksList) {
      blocksList.innerHTML = '';
      const blocks = Array.isArray(article.blocks) ? article.blocks : [];
      blocks.forEach((b) => {
        blocksList.appendChild(createBlockCardElement(b));
      });
    }
    // L'annonce sur les réseaux de cet article (définie plus bas, appelée après le chargement).
    window.setTimeout(() => loadAnnouncement(), 0);
    // « À voix haute » (admin-voix.js) montre ce qu'elle a dit, si l'article vient d'un enregistrement.
    document.dispatchEvent(new CustomEvent('eds:article-ouvert', { detail: { id: currentArticleId } }));
  }

  // Lit les cartes de blocs d'un éditeur (articles ou pages) dans l'ordre affiché.
  function readBlockCards(cards) {
    const blocks = [];

    cards.forEach((card) => {
      const type = card.getAttribute('data-block-type') || 'paragraph';
      const id = card.getAttribute('data-block-id') || `bloc-${Date.now()}`;

      if (type === 'paragraph' || type === 'heading') {
        const textEl = card.querySelector('[data-block-field="text"]');
        const text = textEl ? textEl.value.trim() : '';
        if (text) {
          blocks.push({ id, type, text });
        }
      } else if (type === 'quote') {
        const textEl = card.querySelector('[data-block-field="text"]');
        const attrEl = card.querySelector('[data-block-field="attribution"]');
        const text = textEl ? textEl.value.trim() : '';
        const attribution = attrEl ? attrEl.value.trim() : '';
        if (text) {
          blocks.push({ id, type, text, attribution });
        }
      } else if (type === 'callout') {
        const titleEl = card.querySelector('[data-block-field="title"]');
        const textEl = card.querySelector('[data-block-field="text"]');
        const title = titleEl ? titleEl.value.trim() : '';
        const text = textEl ? textEl.value.trim() : '';
        if (title || text) {
          blocks.push({ id, type, title, text });
        }
      } else if (type === 'list') {
        const itemsEl = card.querySelector('[data-block-field="items"]');
        const rawText = itemsEl ? itemsEl.value : '';
        const items = rawText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        if (items.length > 0) {
          blocks.push({ id, type, items });
        }
      } else if (type === 'image') {
        const urlEl = card.querySelector('[data-block-field="url"]');
        const altEl = card.querySelector('[data-block-field="alt"]');
        const capEl = card.querySelector('[data-block-field="caption"]');
        const url = urlEl ? urlEl.value.trim() : '';
        if (url) {
          blocks.push({
            id,
            type,
            url,
            alt: altEl ? altEl.value.trim() : '',
            caption: capEl ? capEl.value.trim() : '',
          });
        }
      }
    });

    return blocks;
  }

  function collectEditorBlocks() {
    const blocks = readBlockCards(document.querySelectorAll('#admin-blocks-list [data-block-card]'));

    if (blocks.length === 0) {
      const excerptVal = document.getElementById('article-excerpt-input')?.value?.trim() || '';
      const subtitleVal = document.getElementById('article-subtitle-input')?.value?.trim() || '';
      const titleVal = document.getElementById('article-title-input')?.value?.trim() || 'Récit en cours d’écriture.';
      blocks.push({
        id: 'bloc-initial-1',
        type: 'paragraph',
        text: excerptVal || subtitleVal || titleVal,
      });
    }

    return blocks;
  }

  function buildEditorPayload(targetVisibility) {
    const title = document.getElementById('article-title-input')?.value?.trim() || '';
    const subtitle = document.getElementById('article-subtitle-input')?.value?.trim() || '';
    const excerpt = document.getElementById('article-excerpt-input')?.value?.trim() || '';
    const authorNote = document.getElementById('article-author-note-input')?.value?.trim() || '';
    const category = document.getElementById('article-category-select')?.value || 'vivre-avec';
    const mood = document.getElementById('article-mood-select')?.value || 'temoignage';
    const showSupportBanner = Boolean(document.getElementById('article-support-banner')?.checked);
    const featured = Boolean(document.getElementById('article-featured')?.checked);

    const presetSelect = document.getElementById('article-cover-preset');
    const coverUrlInput = document.getElementById('article-cover-url');
    const coverAltInput = document.getElementById('article-cover-alt');

    const selectedPreset = presetSelect ? presetSelect.value : 'aube-terracotta';
    const coverUrl = coverUrlInput ? coverUrlInput.value : '/assets/covers/aube-terracotta.svg';
    const coverAlt = coverAltInput ? coverAltInput.value : '';

    const cover =
      selectedPreset === 'custom-upload' || coverUrl.startsWith('/uploads/')
        ? {
            type: 'upload',
            presetId: '',
            imageUrl: coverUrl,
            alt: coverAlt || title || 'Illustration personnelle',
          }
        : {
            type: 'preset',
            presetId: selectedPreset,
            imageUrl: `/assets/covers/${selectedPreset}.svg`,
            alt: coverAlt || title || 'Illustration éditoriale',
          };

    return {
      title,
      subtitle,
      excerpt,
      category,
      mood,
      authorNote,
      showSupportBanner,
      featured,
      cover,
      status: targetVisibility,
      publishAt: targetVisibility === 'scheduled'
        ? localInputToIso(document.getElementById('article-publish-at')?.value || '')
        : undefined,
      blocks: collectEditorBlocks(),
    };
  }

  async function refreshAllData() {
    try {
      const [artRes, siteRes, backRes] = await Promise.all([
        fetch('/api/admin/articles'),
        fetch('/api/admin/site'),
        fetch('/api/admin/backups'),
      ]);

      if (siteRes.ok) {
        const sData = await siteRes.json();
        siteState = sData.site || null;
        populateSettingsFields(siteState);
      }

      if (artRes.ok) {
        const aData = await artRes.json();
        articlesState = Array.isArray(aData.articles) ? aData.articles : [];
        updateStatsCounters(articlesState);
        renderArticlesTable(articlesState);
      }

      if (backRes.ok) {
        const bData = await backRes.json();
        renderBackupsList(Array.isArray(bData.backups) ? bData.backups : []);
      }
    } catch {
      // ignorer silencieusement si hors-ligne
    }
  }

  function populateSettingsFields(site) {
    if (!site) return;
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) {
        el.value = val || '';
      }
    };
    setVal('settings-blog-title', site.blogTitle);
    setVal('settings-tagline', site.tagline);
    setVal('settings-author-name', site.authorName);
    setVal('settings-author-role', site.authorRole);
    setVal('settings-author-bio', site.authorBio);
    setVal('settings-about-title', site.aboutTitle);
    setVal('settings-public-url', site.publicUrl);
    setVal('settings-contact-email', site.contactEmail);

    const rhythm = site.publication || {};
    const days = Array.isArray(rhythm.jours) ? rhythm.jours : [];
    document.querySelectorAll('[data-rhythm-day]').forEach((box) => {
      box.checked = days.includes(Number(box.getAttribute('data-rhythm-day')));
    });
    setVal('settings-rhythm-time', rhythm.heure);

    const social = site.reseaux || {};
    setVal('settings-facebook', social.facebook && social.facebook.adresse);
    setVal('settings-instagram', social.instagram && social.instagram.adresse);
    setVal('settings-tiktok', social.tiktok && social.tiktok.adresse);
    const review = document.getElementById('settings-review');
    if (review) review.checked = social.relecture !== false;
    renderGroupRows(Array.isArray(social.groupes) ? social.groupes : []);
  }

  function renderBackupsList(backups) {
    const listEl = document.getElementById('admin-backups-list');
    if (!listEl) return;
    if (!Array.isArray(backups) || backups.length === 0) {
      listEl.innerHTML = '<li class="admin-backup-empty">Aucune copie antérieure enregistrée pour le moment.</li>';
      return;
    }
    listEl.innerHTML = backups
      .map(
        (b) => `<li class="admin-backup-item">
          <div>
            <strong>Copie automatique</strong>
            <span class="admin-backup-item__sub">${escapeHtml(String(b.filename || '').replace(/\.json$/i, ''))}</span>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-restore-backup="${escapeHtml(b.filename)}">Restaurer cette version</button>
        </li>`
      )
      .join('');
  }

  async function saveArticleFromEditor(targetVisibility) {
    const payload = buildEditorPayload(targetVisibility);
    const isUpdate = Boolean(currentArticleId);
    const endpoint = isUpdate
      ? `/api/admin/articles/${encodeURIComponent(currentArticleId)}`
      : '/api/admin/articles';
    const method = isUpdate ? 'PUT' : 'POST';

    const res = await fetch(endpoint, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || "Impossible d'enregistrer votre article.", true);
      return;
    }

    if (data.article) {
      currentArticleId = data.article.id;
      currentArticleVisibility = data.article.status;
      const idInput = document.getElementById('article-id-input');
      if (idInput) idInput.value = data.article.id;
    }

    isDirty = false;
    await refreshAllData();
    loadAnnouncement();
    let message = 'Votre article a bien été enregistré.';
    if (targetVisibility === 'published') {
      message = 'Votre article est maintenant publié et visible sur le blog.';
    } else if (data.article && data.article.status === 'scheduled') {
      message = `Votre article paraîtra ${formatSlotFr(data.article.publishAt)}.`;
    }
    showToast(message);
  }

  // Écouteurs d'onglets
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-admin-tab');
      if (tab) {
        switchTab(tab);
      }
    });
  });

  // Bouton Nouvel article
  const createBtn = document.getElementById('btn-create-article');
  if (createBtn) {
    createBtn.addEventListener('click', () => {
      resetEditorForNewArticle();
      switchTab('editor', { skipGuard: true });
    });
  }

  // Recherche & Filtre dans la liste d'articles
  const searchInput = document.getElementById('admin-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', applyArticleListFilter);
  }
  document.querySelectorAll('[data-admin-state-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeStateFilter = btn.getAttribute('data-admin-state-filter') || 'all';
      document.querySelectorAll('[data-admin-state-filter]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      applyArticleListFilter();
    });
  });

  // « À voix haute » (admin-voix.js) : ouvrir le brouillon tiré d'un enregistrement, ou rafraîchir
  // la liste quand un brouillon vient d'être créé.
  document.addEventListener('eds:ouvrir-article', async (event) => {
    const id = event.detail && event.detail.id;
    if (!id) return;
    const res = await fetch(`/api/admin/articles/${encodeURIComponent(id)}`);
    if (!res.ok) {
      showToast('Ce brouillon est introuvable : il a peut-être été supprimé.', true);
      return;
    }
    const data = await res.json();
    populateEditorWithArticle(data.article);
    switchTab('editor', { skipGuard: true });
  });
  document.addEventListener('eds:articles-changes', () => {
    refreshAllData();
  });

  // Actions sur les lignes d'articles (Modifier, Publier, Dépublier, Supprimer)
  const tbody = document.getElementById('admin-articles-tbody');
  if (tbody) {
    tbody.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-admin-action]');
      if (!btn) return;

      const action = btn.getAttribute('data-admin-action');
      const id = btn.getAttribute('data-article-id');
      if (!id) return;

      if (action === 'edit') {
        const res = await fetch(`/api/admin/articles/${encodeURIComponent(id)}`);
        if (res.ok) {
          const data = await res.json();
          populateEditorWithArticle(data.article);
          switchTab('editor', { skipGuard: true });
        }
      } else if (action === 'publish' || action === 'unpublish') {
        const nextVis = action === 'publish' ? 'published' : 'draft';
        const res = await fetch(`/api/admin/articles/${encodeURIComponent(id)}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextVis }),
        });
        if (res.ok) {
          await refreshAllData();
          showToast(
            nextVis === 'published'
              ? 'Le récit est désormais publié en ligne.'
              : 'Le récit a été replacé dans vos brouillons.'
          );
        }
      } else if (action === 'delete') {
        pendingDeleteId = id;
        const dialog = document.getElementById('admin-delete-dialog');
        if (dialog) {
          dialog.hidden = false;
        }
      }
    });
  }

  // Modale de confirmation de suppression
  const confirmDeleteBtn = document.getElementById('btn-confirm-delete');
  const cancelDeleteBtn = document.getElementById('btn-cancel-delete');
  const deleteDialog = document.getElementById('admin-delete-dialog');

  if (cancelDeleteBtn && deleteDialog) {
    cancelDeleteBtn.addEventListener('click', () => {
      pendingDeleteId = '';
      deleteDialog.hidden = true;
    });
  }

  if (confirmDeleteBtn && deleteDialog) {
    confirmDeleteBtn.addEventListener('click', async () => {
      if (!pendingDeleteId) return;
      const idToDelete = pendingDeleteId;
      pendingDeleteId = '';
      deleteDialog.hidden = true;

      const res = await fetch(`/api/admin/articles/${encodeURIComponent(idToDelete)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        await refreshAllData();
        showToast('Le récit a été supprimé.');
      }
    });
  }

  // Détection de modifications dans le formulaire d'article
  const articleForm = document.getElementById('admin-article-form');
  if (articleForm) {
    articleForm.addEventListener('input', () => {
      isDirty = true;
    });
    articleForm.addEventListener('submit', (e) => {
      e.preventDefault();
    });
  }

  // Sélecteur de couverture prédéfinie
  const coverPresetSelect = document.getElementById('article-cover-preset');
  if (coverPresetSelect) {
    coverPresetSelect.addEventListener('change', () => {
      const opt = coverPresetSelect.selectedOptions[0];
      const url = opt ? opt.getAttribute('data-url') : '';
      const alt = opt ? opt.getAttribute('data-alt') : '';
      const coverUrlInput = document.getElementById('article-cover-url');
      const coverAltInput = document.getElementById('article-cover-alt');
      if (url && coverUrlInput) coverUrlInput.value = url;
      if (alt && coverAltInput) coverAltInput.value = alt;
    });
  }

  // Téléversement d'image personnalisée
  const mediaInput = document.getElementById('admin-media-file-input');
  if (mediaInput) {
    mediaInput.addEventListener('change', async () => {
      const file = mediaInput.files && mediaInput.files[0];
      if (!file) return;

      const feedback = document.getElementById('admin-upload-feedback');
      if (feedback) feedback.textContent = 'Importation en cours...';

      try {
        const buffer = await file.arrayBuffer();
        const res = await fetch('/api/admin/media', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name || 'image.png'),
          },
          body: buffer,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (feedback) feedback.textContent = data.error || "Erreur lors de l'importation.";
          showToast(data.error || "Impossible d'importer cette image.", true);
          return;
        }

        const coverUrlInput = document.getElementById('article-cover-url');
        const presetSelect = document.getElementById('article-cover-preset');
        if (coverUrlInput) coverUrlInput.value = data.url;
        if (presetSelect) presetSelect.value = 'custom-upload';
        if (feedback) feedback.textContent = `Image prête : ${data.url}`;

        // Si un bloc image existe déjà dans l'éditeur, renseigner son adresse
        const imageBlockInput = document.querySelector(
          '#admin-blocks-list [data-block-card][data-block-type="image"] [data-block-field="url"]'
        );
        if (imageBlockInput) {
          imageBlockInput.value = data.url;
        }
      } catch {
        if (feedback) feedback.textContent = "Erreur lors de l'envoi de l'image.";
      }
    });
  }

  // Ajout et gestion des blocs dans l'éditeur
  document.querySelectorAll('[data-add-block]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.getAttribute('data-add-block') || 'paragraph';
      const blocksList = document.getElementById('admin-blocks-list');
      if (!blocksList) return;
      const card = createBlockCardElement({ type });
      blocksList.appendChild(card);
      isDirty = true;
    });
  });

  const blocksContainer = document.getElementById('admin-blocks-list');
  if (blocksContainer) {
    blocksContainer.addEventListener('click', (event) => {
      const removeBtn = event.target.closest('[data-block-remove]');
      if (removeBtn) {
        const card = removeBtn.closest('[data-block-card]');
        if (card) {
          card.remove();
          isDirty = true;
        }
        return;
      }

      const moveBtn = event.target.closest('[data-block-move]');
      if (moveBtn) {
        const dir = moveBtn.getAttribute('data-block-move');
        const card = moveBtn.closest('[data-block-card]');
        if (!card || !card.parentElement) return;
        if (dir === 'up' && card.previousElementSibling) {
          card.parentElement.insertBefore(card, card.previousElementSibling);
          isDirty = true;
        } else if (dir === 'down' && card.nextElementSibling) {
          card.parentElement.insertBefore(card.nextElementSibling, card);
          isDirty = true;
        }
      }
    });
  }

  // Aperçu en direct
  const previewBtn = document.getElementById('btn-preview-article');
  if (previewBtn) {
    previewBtn.addEventListener('click', async () => {
      const payload = buildEditorPayload(currentArticleVisibility);
      const res = await fetch('/api/admin/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        const wrap = document.getElementById('admin-preview-wrapper');
        const region = document.getElementById('admin-preview-Region');
        if (region) region.innerHTML = data.html || '';
        if (wrap) wrap.hidden = false;
      }
    });
  }

  // Boutons d'enregistrement / publication
  const saveDraftBtn = document.getElementById('btn-save-draft');
  if (saveDraftBtn) {
    saveDraftBtn.addEventListener('click', () => {
      saveArticleFromEditor('draft');
    });
  }

  const saveArticleBtn = document.getElementById('btn-save-article');
  if (saveArticleBtn) {
    saveArticleBtn.addEventListener('click', () => {
      saveArticleFromEditor(currentArticleId ? currentArticleVisibility : 'draft');
    });
  }

  const publishEditorBtn = document.getElementById('btn-publish-article');
  if (publishEditorBtn) {
    publishEditorBtn.addEventListener('click', () => {
      saveArticleFromEditor('published');
    });
  }

  // Programmation : prochain créneau libre du rythme, puis enregistrement programmé.
  const nextSlotBtn = document.getElementById('btn-next-slot');
  if (nextSlotBtn) {
    nextSlotBtn.addEventListener('click', async () => {
      const query = currentArticleId ? `?id=${encodeURIComponent(currentArticleId)}` : '';
      const res = await fetch(`/api/admin/prochain-creneau${query}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.publishAt) {
        showToast('Aucun créneau libre : choisissez au moins un jour dans « Rythme de publication ».', true);
        return;
      }
      const input = document.getElementById('article-publish-at');
      if (input) input.value = isoToLocalInput(data.publishAt);
      isDirty = true;
      showToast(`Prochain créneau libre : ${data.label}.`);
    });
  }

  const scheduleBtn = document.getElementById('btn-schedule-article');
  if (scheduleBtn) {
    scheduleBtn.addEventListener('click', () => {
      const value = document.getElementById('article-publish-at')?.value || '';
      if (!localInputToIso(value)) {
        showToast('Choisissez la date et l’heure de publication, ou cliquez sur « Prochain créneau libre ».', true);
        return;
      }
      saveArticleFromEditor('scheduled');
    });
  }

  // Formulaire des réglages du blog
  const settingsForm = document.getElementById('admin-settings-form');
  if (settingsForm) {
    settingsForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const payload = {
        ...(siteState || {}),
        blogTitle: document.getElementById('settings-blog-title')?.value?.trim() || '',
        tagline: document.getElementById('settings-tagline')?.value?.trim() || '',
        authorName: document.getElementById('settings-author-name')?.value?.trim() || '',
        authorRole: document.getElementById('settings-author-role')?.value?.trim() || '',
        authorBio: document.getElementById('settings-author-bio')?.value?.trim() || '',
        aboutTitle: document.getElementById('settings-about-title')?.value?.trim() || '',
        publicUrl: document.getElementById('settings-public-url')?.value?.trim() || '',
        contactEmail: document.getElementById('settings-contact-email')?.value?.trim() || '',
        publication: {
          jours: Array.from(document.querySelectorAll('[data-rhythm-day]'))
            .filter((box) => box.checked)
            .map((box) => Number(box.getAttribute('data-rhythm-day'))),
          heure: document.getElementById('settings-rhythm-time')?.value || '',
        },
        reseaux: {
          facebook: { adresse: document.getElementById('settings-facebook')?.value?.trim() || '' },
          instagram: { adresse: document.getElementById('settings-instagram')?.value?.trim() || '' },
          tiktok: { adresse: document.getElementById('settings-tiktok')?.value?.trim() || '' },
          relecture: Boolean(document.getElementById('settings-review')?.checked),
          groupes: collectGroups(),
        },
      };

      const res = await fetch('/api/admin/site', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Impossible d'enregistrer les paramètres.", true);
        return;
      }
      siteState = data.site;
      populateSettingsFields(siteState);
      renderGroupRows(siteState.reseaux && siteState.reseaux.groupes, { force: true });
      showToast('Les paramètres du blog ont bien été enregistrés.');
    });
  }

  // Changement du mot de passe de l'Espace d'écriture
  const passwordForm = document.getElementById('admin-password-form');
  if (passwordForm) {
    passwordForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const currentEl = document.getElementById('password-current');
      const nextEl = document.getElementById('password-new');
      const confirmEl = document.getElementById('password-confirm');
      const res = await fetch('/api/admin/mot-de-passe', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actuel: currentEl ? currentEl.value : '',
          nouveau: nextEl ? nextEl.value : '',
          confirmation: confirmEl ? confirmEl.value : '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Le mot de passe n'a pas pu être changé.", true);
        return;
      }
      passwordForm.reset();
      showToast('Le nouveau mot de passe est enregistré.');
    });
  }

  // Export du site en un clic
  const exportBtn = document.getElementById('btn-export-site');
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      const statusEl = document.getElementById('admin-export-status');
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = 'Préparation des fichiers en cours...';
      }
      const res = await fetch('/api/admin/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        if (statusEl) {
          statusEl.textContent = `Export terminé avec succès : ${data.fileCount} fichiers prêts à être mis en ligne.`;
        }
        showToast('Votre blog a été exporté avec succès.');
      } else if (statusEl) {
        statusEl.textContent = data.error || "Une erreur est survenue lors de l'export.";
      }
    });
  }

  // Restauration d'une sauvegarde
  const backupsList = document.getElementById('admin-backups-list');
  if (backupsList) {
    backupsList.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-restore-backup]');
      if (!btn) return;
      const filename = btn.getAttribute('data-restore-backup');
      if (!filename) return;

      const res = await fetch('/api/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename }),
      });
      if (res.ok) {
        await refreshAllData();
        showToast('La version sélectionnée a bien été restaurée.');
      }
    });
  }

  // Mise en ligne : l'état de l'envoi du contenu et de la dernière mise à jour du blog en ligne.
  function formatClockFr(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const sameDay = new Date().toDateString() === date.toDateString();
    const time = new Intl.DateTimeFormat('fr-FR', { hour: 'numeric', minute: '2-digit' }).format(date).replace(':', ' h ');
    if (sameDay) return `aujourd'hui à ${time}`;
    const day = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(date);
    return `${day} à ${time}`;
  }

  function describeOnline(data) {
    const envoi = (data && data.envoi) || {};
    const enLigne = (data && data.enLigne) || {};
    const locale = (data && data.publicationLocale) || {};
    let online = '';
    if (locale.mode === 'ordinateur') {
      // Publication de secours : c'est cet ordinateur qui met le blog en ligne.
      const last = locale.derniere && locale.derniere.date;
      if (locale.etat === 'erreur') {
        online = ` La mise en ligne par cet ordinateur a échoué pour l'instant ; elle réessaiera dans quelques minutes.`;
      } else if (last) {
        online = ` Cet ordinateur met le blog en ligne : dernière mise à jour ${formatClockFr(last)}.`;
      } else {
        online = ' Cet ordinateur met le blog en ligne dès qu’il y a du nouveau.';
      }
    } else {
      const lastDeploy = enLigne.dernierDeploiement && enLigne.dernierDeploiement.date;
      online = lastDeploy ? ` Dernière mise à jour du blog en ligne : ${formatClockFr(lastDeploy)}.` : '';
    }
    switch (envoi.etat) {
      case 'inactive':
        return "La mise en ligne automatique n'est pas active sur cet ordinateur. Ouvrez le blog avec « Ouvrir-Mon-Blog » pour l'activer.";
      case 'en-attente':
        return `Envoi en ligne dans quelques secondes…${online}`;
      case 'en-cours':
        return `Envoi en cours…${online}`;
      case 'a-jour':
        return `À jour : dernier envoi ${formatClockFr(envoi.derniereReussite)}. ${envoi.message || ''}${online}`;
      case 'erreur':
        return `Envoi impossible pour l'instant (la connexion à internet est-elle active ?). Un nouvel essai partira au prochain enregistrement, ou cliquez sur « Envoyer maintenant ».${online}`;
      default:
        return `État de la mise en ligne inconnu.${online}`;
    }
  }

  async function refreshOnlineStatus() {
    const el = document.getElementById('admin-online-status');
    if (!el) return;
    try {
      const res = await fetch('/api/admin/envoi');
      if (!res.ok) return;
      el.textContent = describeOnline(await res.json());
    } catch {
      // hors ligne : l'affichage précédent reste
    }
  }

  const sendOnlineBtn = document.getElementById('btn-send-online');
  if (sendOnlineBtn) {
    sendOnlineBtn.addEventListener('click', async () => {
      const el = document.getElementById('admin-online-status');
      sendOnlineBtn.disabled = true;
      if (el) el.textContent = 'Envoi en cours…';
      try {
        const res = await fetch('/api/admin/envoi', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (el) el.textContent = data.envoi ? describeOnline(data) : (data.error || 'Envoi impossible pour l’instant.');
      } finally {
        sendOnlineBtn.disabled = false;
      }
    });
  }

  refreshOnlineStatus();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshOnlineStatus();
  }, 30000);

  // ===== Copier un texte (presse-papiers, ou repli pour les navigateurs plus anciens) =====
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  }

  // ===== Groupes Facebook (réglages) =====
  function groupRowFrom(template, group = {}) {
    const row = template.content.firstElementChild.cloneNode(true);
    row.setAttribute('data-group-id', group.id || '');
    const set = (field, value) => {
      const el = row.querySelector(`[data-group-field="${field}"]`);
      if (el && value !== undefined && value !== null) el.value = String(value);
    };
    set('nom', group.nom || '');
    set('adresse', group.adresse || '');
    set('liens', group.liens || 'oui');
    set('intervalleJours', group.intervalleJours || 30);
    set('notes', group.notes || '');
    return row;
  }

  // Les lignes viennent toutes faites avec la page : on ne les réécrit qu'après un enregistrement,
  // pour ne jamais effacer une saisie en cours.
  function renderGroupRows(groups, { force = false } = {}) {
    const list = document.getElementById('settings-groups-list');
    const template = document.getElementById('group-row-template');
    if (!list || !template || !force) return;
    list.innerHTML = '';
    (Array.isArray(groups) ? groups : []).forEach((group) => list.appendChild(groupRowFrom(template, group)));
  }

  function collectGroups() {
    return Array.from(document.querySelectorAll('#settings-groups-list [data-group-row]'))
      .map((row) => {
        const get = (field) => (row.querySelector(`[data-group-field="${field}"]`)?.value || '').trim();
        return {
          id: row.getAttribute('data-group-id') || '',
          nom: get('nom'),
          adresse: get('adresse'),
          liens: get('liens') || 'oui',
          intervalleJours: Number(get('intervalleJours')) || 30,
          notes: get('notes'),
        };
      })
      .filter((group) => group.nom || group.adresse);
  }

  const addGroupBtn = document.getElementById('btn-add-group');
  if (addGroupBtn) {
    addGroupBtn.addEventListener('click', () => {
      const list = document.getElementById('settings-groups-list');
      const template = document.getElementById('group-row-template');
      if (!list || !template) return;
      const row = groupRowFrom(template, {});
      list.appendChild(row);
      row.querySelector('[data-group-field="nom"]')?.focus();
    });
  }
  const groupsList = document.getElementById('settings-groups-list');
  if (groupsList) {
    groupsList.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-remove-group]');
      if (btn) btn.closest('[data-group-row]')?.remove();
    });
  }

  // ===== Clés de cet ordinateur : rédaction automatique et compte Instagram =====
  const EUROS_PAR_DOLLAR = 0.86;

  async function refreshKeysStatus() {
    const redactionEl = document.getElementById('key-redaction-status');
    const instagramEl = document.getElementById('key-instagram-status');
    if (!redactionEl && !instagramEl) return;
    try {
      const res = await fetch('/api/admin/cles');
      if (!res.ok) return;
      const data = await res.json();
      const cles = data.cles || {};
      const usage = data.redaction || {};
      if (redactionEl) {
        const spent = ((usage.dollars || 0) * EUROS_PAR_DOLLAR).toFixed(2).replace('.', ',');
        const cap = ((usage.plafondDollars || 0) * EUROS_PAR_DOLLAR).toFixed(2).replace('.', ',');
        redactionEl.textContent = cles.redaction && cles.redaction.presente
          ? `Clé enregistrée sur cet ordinateur (${formatClockFr(cles.redaction.ajouteLe)}). Ce mois-ci : ${usage.appels || 0} proposition${(usage.appels || 0) > 1 ? 's' : ''}, environ ${spent} € sur ${cap} € au plus.`
          : 'Aucune clé : les textes des annonces s’écrivent à la main.';
      }
      if (instagramEl) {
        instagramEl.textContent = cles.instagram && cles.instagram.presente
          ? `Compte relié${cles.instagram.compte ? ` : @${cles.instagram.compte}` : ''} (${formatClockFr(cles.instagram.ajouteLe)}). Le jeton se prolonge tout seul.`
          : 'Aucun compte relié : les annonces Instagram se jouent en mode essai, rien ne part.';
      }
    } catch {
      // hors ligne : l'affichage reste
    }
  }

  async function sendKey(method, name, body) {
    const res = await fetch(`/api/admin/cles/${name}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || 'L’enregistrement a échoué.', true);
      return false;
    }
    await refreshKeysStatus();
    return true;
  }

  const redactionForm = document.getElementById('admin-key-redaction');
  if (redactionForm) {
    redactionForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = document.getElementById('key-redaction-input');
      if (await sendKey('PUT', 'redaction', { cle: input ? input.value.trim() : '' })) {
        if (input) input.value = '';
        showToast('La clé de rédaction est enregistrée sur cet ordinateur.');
      }
    });
  }
  document.getElementById('btn-key-redaction-delete')?.addEventListener('click', async () => {
    if (await sendKey('DELETE', 'redaction')) showToast('La clé de rédaction est effacée.');
  });

  const instagramForm = document.getElementById('admin-key-instagram');
  if (instagramForm) {
    instagramForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const token = document.getElementById('key-instagram-token');
      const ok = await sendKey('PUT', 'instagram', {
        jeton: token ? token.value.trim() : '',
        compteId: document.getElementById('key-instagram-id')?.value?.trim() || '',
        pseudo: document.getElementById('key-instagram-pseudo')?.value?.trim() || '',
      });
      if (ok) {
        if (token) token.value = '';
        showToast('Le compte Instagram est relié.');
      }
    });
  }
  document.getElementById('btn-key-instagram-delete')?.addEventListener('click', async () => {
    if (await sendKey('DELETE', 'instagram')) showToast('Le compte Instagram est délié.');
  });

  refreshKeysStatus();

  // ===== Annonce de l'article sur les réseaux =====
  let annonceArticle = null;
  let annonceInfo = null;

  function slideCard(slide = {}) {
    const card = document.createElement('div');
    card.className = 'admin-annonce__slide';
    card.setAttribute('data-slide', '');
    card.innerHTML = `<div class="admin-annonce__slide-head">
        <strong data-slide-label></strong>
        <button type="button" class="btn btn-soft btn-sm" data-remove-slide>Retirer</button>
      </div>
      <label class="admin-field">Titre court
        <input type="text" class="admin-input" data-slide-field="titre" maxlength="90">
      </label>
      <label class="admin-field">Texte
        <textarea rows="3" class="admin-textarea" data-slide-field="texte" maxlength="420"></textarea>
      </label>`;
    card.querySelector('[data-slide-field="titre"]').value = slide.titre || '';
    card.querySelector('[data-slide-field="texte"]').value = slide.texte || '';
    return card;
  }

  function renumberSlides() {
    document.querySelectorAll('#annonce-diapositives [data-slide]').forEach((card, index) => {
      const label = card.querySelector('[data-slide-label]');
      if (label) label.textContent = `Diapositive ${index + 2}`;
    });
  }

  function collectAnnouncement() {
    const slides = Array.from(document.querySelectorAll('#annonce-diapositives [data-slide]'))
      .map((card) => ({
        titre: (card.querySelector('[data-slide-field="titre"]')?.value || '').trim(),
        texte: (card.querySelector('[data-slide-field="texte"]')?.value || '').trim(),
      }))
      .filter((slide) => slide.titre || slide.texte);
    return {
      active: Boolean(document.getElementById('annonce-active')?.checked),
      diapositives: slides,
      textes: {
        instagram: (document.getElementById('annonce-instagram')?.value || '').trim(),
        tiktok: (document.getElementById('annonce-tiktok')?.value || '').trim(),
        groupe: (document.getElementById('annonce-groupe')?.value || '').trim(),
      },
    };
  }

  function fillAnnouncement(annonce) {
    const list = document.getElementById('annonce-diapositives');
    if (list) {
      list.innerHTML = '';
      (annonce.diapositives || []).forEach((slide) => list.appendChild(slideCard(slide)));
      renumberSlides();
    }
    const active = document.getElementById('annonce-active');
    if (active) active.checked = annonce.active !== false;
    const textes = annonce.textes || {};
    const setText = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.value = value || '';
    };
    setText('annonce-instagram', textes.instagram);
    setText('annonce-tiktok', textes.tiktok);
    setText('annonce-groupe', textes.groupe);
  }

  function slideVisuals(annonce) {
    return ((annonce && annonce.visuels) || []).filter((visual) => visual.role === 'diapositive');
  }

  function versioned(url, annonce) {
    const stamp = annonce && annonce.valideeLe ? Date.parse(annonce.valideeLe) : 0;
    return stamp ? `${url}?v=${stamp}` : url;
  }

  function showImages(items) {
    const box = document.getElementById('annonce-images');
    if (!box) return;
    box.innerHTML = items
      .map((item) => `<figure class="admin-annonce__image"><img src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}" loading="lazy"><figcaption>${escapeHtml(item.alt)}</figcaption></figure>`)
      .join('');
  }

  function describeAnnouncementState(info) {
    const annonce = info.annonce || {};
    if (info.exemple) {
      return "Texte d'exemple : il ne sera jamais annoncé sur les réseaux.";
    }
    if (annonce.active === false) {
      return 'Cet article ne sera pas annoncé sur les réseaux.';
    }
    if (!annonce.valideeLe) {
      return annonce.proposeeLe || (annonce.diapositives || []).length
        ? 'Pas encore validée : relisez les textes, regardez les images, puis cliquez sur « Valider l’annonce ».'
        : 'Pas encore d’annonce : proposez les textes automatiquement, ou écrivez-les vous-même.';
    }
    const parts = [`Validée ${formatClockFr(annonce.valideeLe)}.`];
    const instagram = annonce.envois && annonce.envois.instagram;
    if (instagram && instagram.etat === 'publie') {
      parts.push(`Publiée sur Instagram ${formatClockFr(instagram.date)}.`);
    } else if (instagram && instagram.etat === 'essai') {
      parts.push(instagram.message || 'Mode essai : rien n’est parti sur Instagram.');
    } else if (instagram && instagram.etat === 'erreur') {
      parts.push(`Instagram : ${instagram.message || 'échec'} Nouvel essai au prochain passage.`);
    } else if (info.publie) {
      parts.push(info.instagramRelie
        ? 'Elle partira sur Instagram au prochain passage (une annonce par jour au plus).'
        : 'Aucun compte Instagram relié : elle se jouera en mode essai.');
    } else {
      parts.push('Elle partira sur Instagram une fois l’article publié.');
    }
    return parts.join(' ');
  }

  function groupMessage(info, group) {
    const text = ((info.annonce && info.annonce.textes && info.annonce.textes.groupe) || '').trim();
    return group.liens === 'oui' && info.adresseArticle ? `${text}\n\n${info.adresseArticle}` : text;
  }

  function renderShares(info) {
    const box = document.getElementById('annonce-partages');
    if (!box) return;
    const annonce = info.annonce || {};
    if (info.exemple || annonce.active === false || !annonce.valideeLe) {
      box.innerHTML = '';
      return;
    }
    const shares = annonce.partages || [];
    const sharedOn = (cible) => {
      const found = shares.filter((share) => share.cible === cible).pop();
      return found ? formatClockFr(found.date) : '';
    };
    const slug = (annonceArticle && annonceArticle.slug) || 'annonce';
    const downloads = slideVisuals(annonce)
      .map((visual, index) => `<a class="btn btn-soft btn-sm" href="${escapeHtml(versioned(visual.url, annonce))}" download="${escapeHtml(`${slug}-${index + 1}.jpg`)}">Image ${index + 1}</a>`)
      .join(' ');
    const tiktokDone = sharedOn('tiktok');
    const tiktokHtml = `<div class="admin-annonce__kit">
      <h4>TikTok</h4>
      <p class="admin-form__hint">Pour l'instant, TikTok se publie à la main : enregistrez les images, créez une publication photo dans l'application et collez la légende.</p>
      <div class="admin-annonce__downloads">${downloads}</div>
      <div class="admin-editor-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-copy-text="tiktok">Copier la légende</button>
        <a class="btn btn-secondary btn-sm" href="https://www.tiktok.com/upload" target="_blank" rel="noopener noreferrer">Ouvrir TikTok</a>
        <button type="button" class="btn btn-primary btn-sm" data-shared="tiktok"${tiktokDone ? ' disabled' : ''}>${tiktokDone ? `Publié ${escapeHtml(tiktokDone)}` : 'C’est publié'}</button>
      </div>
    </div>`;

    const groups = Array.isArray(info.groupes) ? info.groupes : [];
    let groupsHtml = '';
    if (groups.length === 0) {
      groupsHtml = '<p class="admin-form__hint">Aucun groupe Facebook choisi : ajoutez-en dans « Mon blog &amp; Paramètres ».</p>';
    } else if (!info.publie) {
      groupsHtml = '<p class="admin-form__hint">Le partage dans les groupes sera possible une fois l’article publié (le lien doit fonctionner).</p>';
    } else {
      groupsHtml = groups.map((entry) => {
        const group = entry.groupe;
        let state = 'Prêt à partager.';
        if (entry.dejaPartage) {
          state = `Déjà partagé ici ${sharedOn(group.id)}.`;
        } else if (!entry.possible && entry.prochainPartage) {
          state = `Prochain partage possible dans ce groupe ${formatClockFr(entry.prochainPartage)}.`;
        }
        let linkNote = '';
        if (group.liens === 'commentaire') {
          linkNote = `<button type="button" class="btn btn-soft btn-sm" data-copy-link>Copier le lien (à mettre en commentaire)</button>`;
        } else if (group.liens === 'non') {
          linkNote = '<span class="admin-form__hint">Ce groupe n’accepte pas les liens : le message part sans.</span>';
        }
        return `<div class="admin-annonce__group">
          <div><strong>${escapeHtml(group.nom)}</strong>${group.notes ? ` <span class="admin-form__hint">— ${escapeHtml(group.notes)}</span>` : ''}</div>
          <p class="admin-form__hint">${escapeHtml(state)}</p>
          <div class="admin-editor-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-copy-group="${escapeHtml(group.id)}"${entry.possible ? '' : ' disabled'}>Copier le message</button>
            ${linkNote}
            <a class="btn btn-secondary btn-sm" href="${escapeHtml(group.adresse)}" target="_blank" rel="noopener noreferrer">Ouvrir le groupe</a>
            <button type="button" class="btn btn-primary btn-sm" data-shared="${escapeHtml(group.id)}"${entry.possible ? '' : ' disabled'}>C’est publié</button>
          </div>
        </div>`;
      }).join('');
    }
    box.innerHTML = `${tiktokHtml}<div class="admin-annonce__kit"><h4>Groupes Facebook</h4>${groupsHtml}</div>`;
  }

  function setAnnouncementEnabled(enabled) {
    document.querySelectorAll('#admin-annonce input, #admin-annonce textarea, #admin-annonce button').forEach((el) => {
      el.disabled = !enabled;
    });
  }

  function applyAnnouncementInfo(info) {
    annonceInfo = info;
    const etat = document.getElementById('annonce-etat');
    if (etat) etat.textContent = describeAnnouncementState(info);
    setAnnouncementEnabled(!info.exemple);
    renderShares(info);
    const annonce = info.annonce || {};
    showImages(slideVisuals(annonce).map((visual, index) => ({ src: versioned(visual.url, annonce), alt: `Image ${index + 1}` })));
  }

  async function loadAnnouncement() {
    const section = document.getElementById('admin-annonce');
    if (!section) return;
    if (!currentArticleId) {
      section.hidden = true;
      return;
    }
    const id = encodeURIComponent(currentArticleId);
    const [artRes, annRes] = await Promise.all([
      fetch(`/api/admin/articles/${id}`),
      fetch(`/api/admin/articles/${id}/annonce`),
    ]);
    if (!artRes.ok || !annRes.ok) {
      section.hidden = true;
      return;
    }
    annonceArticle = (await artRes.json()).article;
    const info = await annRes.json();
    section.hidden = false;
    fillAnnouncement(info.annonce || { active: !info.exemple });
    applyAnnouncementInfo(info);
  }

  async function saveAnnouncement(extra = {}) {
    const res = await fetch(`/api/admin/articles/${encodeURIComponent(currentArticleId)}/annonce`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...collectAnnouncement(), ...extra }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || "L'annonce n'a pas pu être enregistrée.", true);
      return null;
    }
    applyAnnouncementInfo(data);
    return data;
  }

  async function renderVisuals() {
    if (!window.EdsVisuels || !annonceArticle) {
      showToast('Les images ne peuvent pas être dessinées dans ce navigateur.', true);
      return null;
    }
    const { diapositives } = collectAnnouncement();
    if (diapositives.length === 0) {
      showToast('Ajoutez au moins une diapositive (une idée clé de l’article).', true);
      return null;
    }
    return window.EdsVisuels.renderAll({ article: annonceArticle, site: siteState || {}, diapositives });
  }

  document.getElementById('btn-annonce-ajouter-diapo')?.addEventListener('click', () => {
    const list = document.getElementById('annonce-diapositives');
    if (!list) return;
    if (list.querySelectorAll('[data-slide]').length >= 8) {
      showToast('Huit diapositives au plus.', true);
      return;
    }
    const card = slideCard({});
    list.appendChild(card);
    renumberSlides();
    card.querySelector('[data-slide-field="titre"]')?.focus();
  });

  document.getElementById('annonce-diapositives')?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-remove-slide]');
    if (!btn) return;
    btn.closest('[data-slide]')?.remove();
    renumberSlides();
  });

  document.getElementById('btn-annonce-proposer')?.addEventListener('click', async (event) => {
    const current = collectAnnouncement();
    const hasText = current.diapositives.length > 0 || Object.values(current.textes).some(Boolean);
    if (hasText && !window.confirm('Remplacer les textes actuels de l’annonce par une nouvelle proposition ?')) {
      return;
    }
    const btn = event.currentTarget;
    btn.disabled = true;
    const etat = document.getElementById('annonce-etat');
    if (etat) etat.textContent = 'Proposition en cours (une à deux minutes)…';
    try {
      const res = await fetch(`/api/admin/articles/${encodeURIComponent(currentArticleId)}/annonce/proposer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'La proposition automatique a échoué.', true);
        if (annonceInfo && etat) etat.textContent = describeAnnouncementState(annonceInfo);
        return;
      }
      fillAnnouncement(data.annonce || {});
      applyAnnouncementInfo(data);
      const euros = ((data.coutDollars || 0) * EUROS_PAR_DOLLAR).toFixed(2).replace('.', ',');
      showToast(`Textes proposés (environ ${euros} €). Relisez-les : ils ne partiront qu’une fois l’annonce validée.`);
      refreshKeysStatus();
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-annonce-enregistrer')?.addEventListener('click', async () => {
    if (await saveAnnouncement()) showToast('Annonce enregistrée. Elle partira une fois validée.');
  });

  document.getElementById('btn-annonce-apercu')?.addEventListener('click', async () => {
    const images = await renderVisuals();
    if (images) {
      showImages(images.map((image, index) => ({
        src: image.apercuUrl,
        alt: image.role === 'apercu' ? 'Aperçu des partages de lien' : `Image ${index + 1}`,
      })));
    }
  });

  document.getElementById('btn-annonce-valider')?.addEventListener('click', async (event) => {
    const current = collectAnnouncement();
    if (!current.textes.instagram) {
      showToast('Écrivez la légende Instagram avant de valider.', true);
      return;
    }
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const images = await renderVisuals();
      if (!images) return;
      const visuels = [];
      for (const image of images) {
        const res = await fetch(`/api/admin/articles/${encodeURIComponent(currentArticleId)}/annonce/visuel?nom=${encodeURIComponent(image.nom)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: image.blob,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(data.error || "Une image de l'annonce n'a pas pu être enregistrée.", true);
          return;
        }
        visuels.push({ role: image.role, url: data.url, largeur: image.largeur, hauteur: image.hauteur });
      }
      if (await saveAnnouncement({ visuels, valider: true })) {
        showToast('Annonce validée.');
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('annonce-partages')?.addEventListener('click', async (event) => {
    if (!annonceInfo) return;
    const textes = (annonceInfo.annonce && annonceInfo.annonce.textes) || {};
    const copyBtn = event.target.closest('[data-copy-text]');
    if (copyBtn) {
      showToast((await copyText(textes[copyBtn.getAttribute('data-copy-text')] || '')) ? 'Légende copiée.' : 'Copie impossible : sélectionnez le texte à la main.', false);
      return;
    }
    if (event.target.closest('[data-copy-link]')) {
      showToast((await copyText(annonceInfo.adresseArticle || '')) ? 'Lien copié.' : 'Copie impossible.', false);
      return;
    }
    const groupBtn = event.target.closest('[data-copy-group]');
    if (groupBtn) {
      const entry = (annonceInfo.groupes || []).find((item) => item.groupe.id === groupBtn.getAttribute('data-copy-group'));
      if (entry) {
        showToast((await copyText(groupMessage(annonceInfo, entry.groupe))) ? 'Message copié : collez-le dans le groupe.' : 'Copie impossible.', false);
      }
      return;
    }
    const sharedBtn = event.target.closest('[data-shared]');
    if (sharedBtn) {
      const res = await fetch(`/api/admin/articles/${encodeURIComponent(currentArticleId)}/annonce/partage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cible: sharedBtn.getAttribute('data-shared') }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Le partage n’a pas pu être noté.', true);
        return;
      }
      applyAnnouncementInfo(data);
      showToast('Partage noté.');
    }
  });

  // ===== Mes pages : « Mon parcours », « Comprendre », « Associations & repères » =====
  let pagesState = null;
  let pagesDirty = false;
  const PAGE_LINKS = { parcours: '/a-propos', comprendre: '/comprendre', associations: '/ressources' };
  const PAGE_BLOCK_BUTTONS = [
    ['paragraph', '+ Paragraphe'],
    ['heading', '+ Sous-titre'],
    ['quote', '+ Citation'],
    ['callout', '+ Encadré repère'],
    ['list', '+ Liste à puces'],
  ];
  const ROW_KINDS = {
    chiffres: {
      add: 'Chiffre clé',
      max: 4,
      fields: [
        { key: 'valeur', label: 'Chiffre ou formule courte', textarea: false },
        { key: 'texte', label: 'Explication', textarea: true },
      ],
    },
    gestes: {
      add: 'Geste',
      max: 12,
      fields: [
        { key: 'titre', label: 'Titre du geste', textarea: false },
        { key: 'texte', label: 'Explication', textarea: true },
      ],
    },
    reperes: {
      add: 'Repère',
      max: 12,
      fields: [
        { key: 'titre', label: 'Titre du repère', textarea: false },
        { key: 'texte', label: 'Explication', textarea: true },
      ],
    },
    associations: {
      add: 'Association',
      max: 12,
      fields: [
        { key: 'nom', label: 'Nom', textarea: false },
        { key: 'description', label: 'Présentation', textarea: true },
        { key: 'adresse', label: 'Adresse du site (https://...)', textarea: false },
      ],
    },
  };

  function pageRowHtml(kind, item = {}) {
    const fields = ROW_KINDS[kind].fields.map((field) => (field.textarea
      ? `<label class="admin-field">${escapeHtml(field.label)}
          <textarea class="admin-textarea" rows="2" data-row-field="${field.key}">${escapeHtml(item[field.key] || '')}</textarea>
        </label>`
      : `<label class="admin-field">${escapeHtml(field.label)}
          <input type="text" class="admin-input" data-row-field="${field.key}" value="${escapeHtml(item[field.key] || '')}">
        </label>`)).join('');
    return `<div class="admin-page-row" data-row="${kind}">${fields}
      <button type="button" class="btn btn-soft btn-sm" data-remove-row>Retirer</button>
    </div>`;
  }

  function pageRowsHtml(kind, items) {
    return `<div class="admin-page-rows" data-rows="${kind}">${(Array.isArray(items) ? items : []).map((item) => pageRowHtml(kind, item)).join('')}</div>
      <button type="button" class="btn btn-secondary btn-sm" data-add-row="${kind}">+ ${escapeHtml(ROW_KINDS[kind].add)}</button>`;
  }

  function pageTextField(id, label, value, { textarea = false } = {}) {
    return textarea
      ? `<label class="admin-field" for="${id}">${escapeHtml(label)}</label>
        <textarea id="${id}" class="admin-textarea" rows="3">${escapeHtml(value || '')}</textarea>`
      : `<label class="admin-field" for="${id}">${escapeHtml(label)}</label>
        <input id="${id}" type="text" class="admin-input" value="${escapeHtml(value || '')}">`;
  }

  function pageBlocksHtml() {
    return `<div id="page-blocks-list" class="admin-blocks-list"></div>
      <div class="admin-add-blocks-bar" role="group" aria-label="Ajouter un bloc à la page">
        ${PAGE_BLOCK_BUTTONS.map(([type, label]) => `<button type="button" class="btn btn-secondary btn-sm" data-page-add-block="${type}">${escapeHtml(label)}</button>`).join('')}
      </div>`;
  }

  function renderPageFields(key) {
    const box = document.getElementById('page-fields');
    if (!box || !pagesState) return;
    const page = pagesState[key] || {};
    let html = '';
    if (key === 'parcours') {
      html = `<p class="admin-form__hint">Le titre de la page et votre présentation se règlent dans « Mon blog &amp; Paramètres ». Ici, le texte de la page.</p>
        <h3>Texte de la page</h3>${pageBlocksHtml()}`;
    } else if (key === 'comprendre') {
      html = `${pageTextField('page-titre', 'Titre de la page', page.titre)}
        ${pageTextField('page-chapo', 'Phrase d’introduction', page.chapo, { textarea: true })}
        <h3>Chiffres clés (encadrés en haut de la page)</h3>${pageRowsHtml('chiffres', page.chiffres)}
        <h3>Texte de la page</h3>${pageBlocksHtml()}
        ${pageTextField('page-gestes-titre', 'Titre de la liste de gestes', page.gestesTitre)}
        <h3>Gestes (cartes numérotées)</h3>${pageRowsHtml('gestes', page.gestes)}`;
    } else {
      html = `${pageTextField('page-titre', 'Titre de la page', page.titre)}
        ${pageTextField('page-chapo', 'Phrase d’introduction', page.chapo, { textarea: true })}
        ${pageTextField('page-associations-titre', 'Titre de la partie associations', page.associationsTitre)}
        <h3>Associations (cartes)</h3>${pageRowsHtml('associations', page.associations)}
        ${pageTextField('page-reperes-titre', 'Titre de la partie repères', page.reperesTitre)}
        <h3>Repères (cartes numérotées)</h3>${pageRowsHtml('reperes', page.reperes)}`;
    }
    box.innerHTML = html;
    const blocksList = document.getElementById('page-blocks-list');
    if (blocksList) {
      (Array.isArray(page.blocs) ? page.blocs : []).forEach((block) => blocksList.appendChild(createBlockCardElement(block)));
    }
    const etat = document.getElementById('page-etat');
    if (etat) {
      etat.textContent = page.personnalise
        ? 'Votre version est enregistrée : la mention « texte d’exemple » n’apparaît plus sur cette page.'
        : 'Texte d’exemple pour l’instant : enregistrez votre version pour retirer la mention.';
    }
    const voir = document.getElementById('page-voir');
    if (voir) voir.setAttribute('href', PAGE_LINKS[key] || '/');
    pagesDirty = false;
  }

  function collectPageRows(kind) {
    return Array.from(document.querySelectorAll(`#page-fields [data-row="${kind}"]`)).map((row) => {
      const item = {};
      ROW_KINDS[kind].fields.forEach((field) => {
        item[field.key] = (row.querySelector(`[data-row-field="${field.key}"]`)?.value || '').trim();
      });
      return item;
    });
  }

  function pageValue(id) {
    return (document.getElementById(id)?.value || '').trim();
  }

  function collectPage(key) {
    const blocs = readBlockCards(document.querySelectorAll('#page-blocks-list [data-block-card]'));
    if (key === 'parcours') return { blocs };
    if (key === 'comprendre') {
      return {
        titre: pageValue('page-titre'),
        chapo: pageValue('page-chapo'),
        chiffres: collectPageRows('chiffres'),
        blocs,
        gestesTitre: pageValue('page-gestes-titre'),
        gestes: collectPageRows('gestes'),
      };
    }
    return {
      titre: pageValue('page-titre'),
      chapo: pageValue('page-chapo'),
      associationsTitre: pageValue('page-associations-titre'),
      associations: collectPageRows('associations'),
      reperesTitre: pageValue('page-reperes-titre'),
      reperes: collectPageRows('reperes'),
    };
  }

  async function loadPages() {
    const res = await fetch('/api/admin/pages');
    if (!res.ok) return;
    pagesState = (await res.json()).pages || null;
    renderPageFields(document.getElementById('page-select')?.value || 'parcours');
  }

  document.getElementById('tab-btn-pages')?.addEventListener('click', () => {
    if (!pagesState) loadPages();
  });

  const pageSelect = document.getElementById('page-select');
  let shownPage = pageSelect ? pageSelect.value : 'parcours';
  if (pageSelect) {
    pageSelect.addEventListener('change', () => {
      if (pagesDirty && !window.confirm('Vos changements sur cette page ne sont pas enregistrés. Changer de page quand même ?')) {
        pageSelect.value = shownPage;
        return;
      }
      shownPage = pageSelect.value;
      renderPageFields(shownPage);
    });
  }

  const pageFields = document.getElementById('page-fields');
  if (pageFields) {
    pageFields.addEventListener('input', () => {
      pagesDirty = true;
    });
    pageFields.addEventListener('click', (event) => {
      const addRow = event.target.closest('[data-add-row]');
      if (addRow) {
        const kind = addRow.getAttribute('data-add-row');
        const rows = pageFields.querySelector(`[data-rows="${kind}"]`);
        if (rows && rows.children.length < ROW_KINDS[kind].max) {
          rows.insertAdjacentHTML('beforeend', pageRowHtml(kind, {}));
          pagesDirty = true;
        } else {
          showToast(`Au plus ${ROW_KINDS[kind].max} éléments ici.`, true);
        }
        return;
      }
      const removeRow = event.target.closest('[data-remove-row]');
      if (removeRow) {
        removeRow.closest('[data-row]')?.remove();
        pagesDirty = true;
        return;
      }
      const addBlock = event.target.closest('[data-page-add-block]');
      if (addBlock) {
        const list = document.getElementById('page-blocks-list');
        if (list) {
          const card = createBlockCardElement({ type: addBlock.getAttribute('data-page-add-block') });
          list.appendChild(card);
          card.querySelector('input, textarea')?.focus();
          pagesDirty = true;
        }
        return;
      }
      const card = event.target.closest('#page-blocks-list [data-block-card]');
      if (!card) return;
      if (event.target.closest('[data-block-remove]')) {
        card.remove();
        pagesDirty = true;
      } else if (event.target.closest('[data-block-move="up"]') && card.previousElementSibling) {
        card.parentNode.insertBefore(card, card.previousElementSibling);
        pagesDirty = true;
      } else if (event.target.closest('[data-block-move="down"]') && card.nextElementSibling) {
        card.parentNode.insertBefore(card.nextElementSibling, card);
        pagesDirty = true;
      }
    });
  }

  const pageForm = document.getElementById('admin-page-form');
  if (pageForm) {
    pageForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const key = document.getElementById('page-select')?.value || 'parcours';
      const res = await fetch(`/api/admin/pages/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(collectPage(key)),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "La page n'a pas pu être enregistrée.", true);
        return;
      }
      pagesState = data.pages || pagesState;
      renderPageFields(key);
      isDirty = false;
      showToast('Page enregistrée : la mention « texte d’exemple » n’apparaît plus.');
    });
  }

  refreshAllData();
})();
