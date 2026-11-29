/**
 * « À voix haute » dans l'Espace d'écriture : raconter un article de vive voix.
 *
 * - Le micro est écouté dans la page ; admin-voix-capteur.js ramène le son à 16 000 points par
 *   seconde, sur une seule voie.
 * - Toutes les cinq secondes, un morceau part vers le blog, dans l'ordre. S'il ne passe pas, il
 *   reste dans la page et repart dès que la connexion revient : rien ne se perd tant que la page
 *   reste ouverte.
 * - Quand l'autrice a fini, la page suit l'écriture du texte, puis la mise en forme, jusqu'au
 *   brouillon ; « Mes enregistrements » garde chaque enregistrement (réécouter, effacer…).
 * - Dans l'atelier d'écriture, un brouillon venu d'un enregistrement montre au-dessus du texte ce
 *   qu'elle a dit mot pour mot et les passages à vérifier.
 */
(function initVoiceWorkspace() {
  const panel = document.getElementById('panel-voix');
  if (!panel) return;

  // Comme dans admin.js : si la session est terminée, la page de connexion revient.
  const nativeFetch = window.fetch.bind(window);
  async function fetch(input, init) {
    const res = await nativeFetch(input, { credentials: 'same-origin', ...(init || {}) });
    if (res.status === 401) {
      window.location.assign('/admin');
    }
    return res;
  }

  const RATE = 16000;
  const CHUNK_SAMPLES = RATE * 5;
  const MAX_SECONDS = 90 * 60;
  const RETRY_MS = [1000, 2000, 5000, 10000, 15000];
  const EN_COURS = ['ecriture', 'mise-en-forme'];
  const $ = (id) => document.getElementById(id);
  const els = {
    recorder: $('voix-enregistreur'),
    ring: $('voix-anneau'),
    timer: $('voix-minuteur'),
    start: $('voix-commencer'),
    pause: $('voix-pause'),
    finish: $('voix-finir'),
    state: $('voix-etat'),
    result: $('voix-resultat'),
    service: $('voix-service'),
    list: $('voix-liste'),
    empty: $('voix-liste-vide'),
    source: $('voix-origine'),
  };
  const READY_TEXT = els.state ? els.state.textContent : '';
  const LISTENING_TEXT = 'Enregistrement en cours : parlez librement, prenez votre temps.';

  let rec = null;
  let follow = null;
  let items = [];

  // ===== Petits outils =====

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function toast(message, isError = false) {
    const box = document.getElementById('admin-toast');
    if (!box) return;
    box.textContent = message;
    box.classList.toggle('is-error', Boolean(isError));
    box.hidden = false;
  }

  function setState(text, kind = '') {
    if (!els.state) return;
    els.state.textContent = text;
    els.state.dataset.kind = kind;
  }

  function clock(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }

  function durationWords(seconds) {
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
  }

  // « Dimanche 29 novembre, 22 h 11 » en tête de ligne ; « dimanche 29 novembre à 22 h 11 » dans une phrase.
  function dateWords(iso, { inSentence = false } = {}) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const day = date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    const time = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ');
    return inSentence ? `${day} à ${time}` : `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${time}`;
  }

  function paragraphsHtml(text) {
    return String(text || '')
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => `<p>${escapeHtml(part)}</p>`)
      .join('');
  }

  // ===== Enregistrer =====

  function elapsedSeconds() {
    if (!rec) return 0;
    const running = rec.paused ? 0 : performance.now() - rec.startedAt;
    return (rec.elapsedBefore + running) / 1000;
  }

  function showLevel(level) {
    if (!els.ring) return;
    els.ring.style.setProperty('--niveau', Math.min(1, level * 6).toFixed(3));
  }

  function setRecorderUi(mode) {
    if (els.recorder) els.recorder.dataset.etat = mode;
    const active = mode === 'enregistrement' || mode === 'pause';
    if (els.start) {
      els.start.hidden = active;
      els.start.disabled = mode === 'ouverture' || mode === 'envoi';
    }
    if (els.pause) {
      els.pause.hidden = !active;
      els.pause.disabled = false;
      els.pause.textContent = mode === 'pause' ? 'Reprendre' : 'Faire une pause';
    }
    if (els.finish) {
      els.finish.hidden = !active;
      els.finish.disabled = false;
    }
    if (!active) showLevel(0);
  }

  async function keepAwake(current) {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        current.wake = await navigator.wakeLock.request('screen');
      }
    } catch {
      current.wake = null;
    }
  }

  function stopCapture(current) {
    try { current.source.disconnect(); } catch { /* déjà débranché */ }
    try { current.node.disconnect(); } catch { /* déjà débranché */ }
    current.stream.getTracks().forEach((track) => track.stop());
    current.ctx.close().catch(() => {});
    if (current.ticker) clearInterval(current.ticker);
    if (current.wake) current.wake.release().catch(() => {});
    current.wake = null;
  }

  function onAudio(current, data) {
    if (data && data.pcm) {
      append(current, new Int16Array(data.pcm));
    }
    if (data && typeof data.niveau === 'number' && !data.fin) {
      showLevel(current.paused ? 0 : data.niveau);
    }
    if (data && data.fin && current.flushed) {
      const done = current.flushed;
      current.flushed = null;
      done();
    }
  }

  function append(current, samples) {
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(CHUNK_SAMPLES - current.filled, samples.length - offset);
      current.buffer.set(samples.subarray(offset, offset + take), current.filled);
      current.filled += take;
      offset += take;
      if (current.filled === CHUNK_SAMPLES) {
        pushChunk(current);
      }
    }
  }

  function pushChunk(current) {
    if (current.filled === 0) return;
    current.queue.push({ n: current.next, data: current.buffer.slice(0, current.filled).buffer });
    current.next += 1;
    current.filled = 0;
    pump(current);
  }

  function setOffline(current, offline) {
    if (offline && !current.offline) {
      current.offline = true;
      setState('La connexion avec le blog est coupée : gardez cette page ouverte, l’envoi reprendra tout seul.', 'attention');
    } else if (!offline && current.offline) {
      current.offline = false;
      setState(current.finishing ? 'La connexion est revenue : envoi de la fin de l’enregistrement…' : LISTENING_TEXT);
    }
  }

  // Envoie les morceaux dans l'ordre, un à la fois ; ce qui ne passe pas est renvoyé plus tard.
  async function pump(current) {
    if (current.sending) return;
    current.sending = true;
    try {
      while (current.queue.length > 0 && !current.lost) {
        const item = current.queue[0];
        let res = null;
        try {
          res = await fetch(`/api/admin/voix/${encodeURIComponent(current.id)}/morceaux/${item.n}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: item.data,
          });
        } catch {
          res = null;
        }
        if (res && res.ok) {
          current.queue.shift();
          current.failures = 0;
          setOffline(current, false);
          continue;
        }
        if (res && res.status === 409) {
          const info = await res.json().catch(() => ({}));
          if (typeof info.attendu === 'number') {
            current.queue = current.queue.filter((q) => q.n >= info.attendu);
            if (current.queue.length > 0 && current.queue[0].n > info.attendu) {
              current.lost = true;
              setState('Une partie de l’enregistrement n’a pas pu être envoyée. Ce qui est arrivé est gardé : appuyez sur « C’est fini » pour le garder.', 'erreur');
            }
            continue;
          }
          // Enregistrement déjà terminé (depuis une autre fenêtre) : inutile de renvoyer.
          current.lost = true;
          setState(info.error || 'Cet enregistrement est déjà terminé.', 'erreur');
          break;
        }
        if (res && (res.status === 413 || res.status === 404)) {
          const info = await res.json().catch(() => ({}));
          current.lost = true;
          setState(info.error || 'Cet enregistrement ne peut plus recevoir de son.', 'erreur');
          break;
        }
        setOffline(current, true);
        await sleep(RETRY_MS[Math.min(current.failures, RETRY_MS.length - 1)]);
        current.failures += 1;
      }
    } finally {
      current.sending = false;
      if (current.drained && (current.queue.length === 0 || current.lost)) {
        const done = current.drained;
        current.drained = null;
        done();
      }
    }
  }

  async function startRecording() {
    if (rec) return;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.AudioWorkletNode) {
      setState('Ce navigateur ne permet pas d’enregistrer ici. Ouvrez l’Espace d’écriture par le lien de partage, dans un navigateur récent (Chrome, Edge, Firefox ou Safari).', 'erreur');
      return;
    }
    stopFollowing();
    if (els.result) {
      els.result.hidden = true;
      els.result.innerHTML = '';
    }
    setRecorderUi('ouverture');
    setState('Ouverture du micro…');

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      setRecorderUi('pret');
      const name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setState('Le micro n’est pas autorisé pour cette page. Autorisez-le (souvent par l’icône à gauche de l’adresse), puis réessayez.', 'erreur');
      } else if (name === 'NotFoundError') {
        setState('Aucun micro n’a été trouvé sur cet appareil.', 'erreur');
      } else {
        setState('Le micro n’a pas pu s’ouvrir. Fermez les autres applications qui l’utilisent, puis réessayez.', 'erreur');
      }
      return;
    }

    let ctx = null;
    let node = null;
    let source = null;
    try {
      ctx = new AudioContext();
      await ctx.audioWorklet.addModule('/scripts/admin-voix-capteur.js');
      source = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, 'capteur-voix');
      // Le capteur ne joue aucun son : il est relié à la sortie par un volume nul, pour être écouté.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(node);
      node.connect(mute);
      mute.connect(ctx.destination);
      if (ctx.state === 'suspended') await ctx.resume();
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      if (ctx) ctx.close().catch(() => {});
      setRecorderUi('pret');
      setState('L’enregistrement n’a pas pu démarrer sur ce navigateur.', 'erreur');
      return;
    }

    let created = null;
    try {
      const res = await fetch('/api/admin/voix', { method: 'POST' });
      if (res.ok) created = (await res.json()).enregistrement;
    } catch {
      created = null;
    }
    if (!created) {
      stream.getTracks().forEach((track) => track.stop());
      ctx.close().catch(() => {});
      setRecorderUi('pret');
      setState('Le blog ne répond pas : vérifiez la connexion, puis réessayez.', 'erreur');
      return;
    }

    const current = {
      id: created.id,
      ctx,
      node,
      source,
      stream,
      wake: null,
      buffer: new Int16Array(CHUNK_SAMPLES),
      filled: 0,
      next: 0,
      queue: [],
      sending: false,
      failures: 0,
      offline: false,
      lost: false,
      paused: false,
      finishing: false,
      hidden: false,
      warned: false,
      flushed: null,
      drained: null,
      startedAt: performance.now(),
      elapsedBefore: 0,
      ticker: null,
    };
    rec = current;
    node.port.onmessage = (event) => onAudio(current, event.data);
    current.ticker = setInterval(() => tick(current), 250);
    keepAwake(current);
    setRecorderUi('enregistrement');
    setState(LISTENING_TEXT);
    refreshList();
  }

  function tick(current) {
    const seconds = elapsedSeconds();
    if (els.timer) els.timer.textContent = clock(seconds);
    if (!current.warned && seconds >= MAX_SECONDS - 5 * 60) {
      current.warned = true;
      setState('Encore cinq minutes avant la durée la plus longue (1 h 30) : pensez à conclure.', 'attention');
    }
    if (seconds >= MAX_SECONDS && !current.finishing) {
      finishRecording();
    }
  }

  async function togglePause() {
    const current = rec;
    if (!current || current.finishing) return;
    if (!current.paused) {
      current.elapsedBefore += performance.now() - current.startedAt;
      current.paused = true;
      await current.ctx.suspend().catch(() => {});
      setRecorderUi('pause');
      setState('En pause. Reprenez quand vous voulez.');
    } else {
      await current.ctx.resume().catch(() => {});
      current.paused = false;
      current.startedAt = performance.now();
      setRecorderUi('enregistrement');
      setState(LISTENING_TEXT);
    }
  }

  async function finishRecording() {
    const current = rec;
    if (!current || current.finishing) return;
    current.finishing = true;
    if (!current.paused) {
      current.elapsedBefore += performance.now() - current.startedAt;
      current.paused = true;
    }
    if (els.finish) els.finish.disabled = true;
    if (els.pause) els.pause.disabled = true;
    setState('Envoi de la fin de l’enregistrement…');

    // Le dernier quart de seconde commencé dans le capteur.
    await new Promise((resolve) => {
      current.flushed = resolve;
      try {
        current.node.port.postMessage('vider');
      } catch {
        resolve();
      }
      setTimeout(resolve, 1500);
    });
    current.flushed = null;
    pushChunk(current);
    stopCapture(current);
    setRecorderUi('envoi');

    await new Promise((resolve) => {
      if (!current.sending && (current.queue.length === 0 || current.lost)) {
        resolve();
        return;
      }
      current.drained = resolve;
      pump(current);
    });

    let res = null;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        res = await fetch(`/api/admin/voix/${encodeURIComponent(current.id)}/fin`, { method: 'POST' });
        if (res.ok || res.status === 404) break;
      } catch {
        res = null;
      }
      setOffline(current, true);
      await sleep(3000);
    }
    rec = null;
    setRecorderUi('pret');
    if (els.timer) els.timer.textContent = '0:00';
    if (res && res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.enregistrement) followRecording(data.enregistrement);
    } else {
      setState('La fin de l’enregistrement n’a pas pu être envoyée. Ce qui est arrivé est gardé : vous pourrez le terminer dans « Mes enregistrements ».', 'erreur');
    }
    refreshList();
  }

  // ===== Suivre l'écriture et la mise en forme =====

  function progressText(item) {
    if (item.etape === 'ecriture') {
      const { total, ecrits } = item.passages;
      const count = total > 0 ? ` (passage ${Math.min(ecrits + 1, total)} sur ${total})` : '';
      return `Le blog écrit ce que vous avez dit${count}…`;
    }
    if (item.etape === 'mise-en-forme') return 'Mise en forme de votre article, avec vos mots… Cela peut prendre une ou deux minutes.';
    if (item.etape === 'pret') return 'Votre brouillon est prêt : relisez-le, corrigez ce qui doit l’être, puis publiez quand vous le souhaitez.';
    if (item.etape === 'texte-seul') return 'Vos paroles sont écrites, mais la mise en forme n’a pas pu se faire.';
    if (item.etape === 'vide') return 'Aucune parole n’a été entendue dans cet enregistrement.';
    return 'Enregistrement interrompu : ce qui a été reçu est gardé.';
  }

  function actionsHtml(item, { inList = false } = {}) {
    const buttons = [];
    const id = escapeHtml(item.id);
    if (item.articleId) {
      buttons.push(`<button type="button" class="btn btn-primary btn-sm" data-voix-action="ouvrir" data-article="${escapeHtml(item.articleId)}">Ouvrir mon brouillon</button>`);
    }
    if (!item.termine && inList && !(rec && rec.id === item.id)) {
      buttons.push(`<button type="button" class="btn btn-secondary btn-sm" data-voix-action="terminer" data-id="${id}">Terminer avec ce qui a été reçu</button>`);
    }
    if (item.etape === 'texte-seul' || item.passages.echecs > 0) {
      buttons.push(`<button type="button" class="btn btn-secondary btn-sm" data-voix-action="reprendre" data-id="${id}">Réessayer</button>`);
    }
    if (item.etape === 'texte-seul' && !item.articleId) {
      buttons.push(`<button type="button" class="btn btn-soft btn-sm" data-voix-action="brouillon" data-id="${id}">En faire un brouillon tel quel</button>`);
    }
    if (inList && item.dureeSecondes > 0) {
      buttons.push(`<button type="button" class="btn btn-soft btn-sm" data-voix-action="ecouter" data-id="${id}">Réécouter</button>`);
    }
    if (inList && !(rec && rec.id === item.id)) {
      buttons.push(`<button type="button" class="btn btn-soft btn-sm" data-voix-action="effacer" data-id="${id}">Effacer</button>`);
    }
    return buttons.join('');
  }

  function showResult(item) {
    const kind = item.etape === 'texte-seul' || item.passages.echecs > 0 ? 'attention' : '';
    setState(item.message ? `${progressText(item)} ${item.message}` : progressText(item), kind);
    if (els.result) {
      const html = actionsHtml(item);
      els.result.innerHTML = html;
      els.result.hidden = !html;
    }
  }

  function stopFollowing() {
    if (follow && follow.timer) clearTimeout(follow.timer);
    follow = null;
  }

  function followRecording(item) {
    stopFollowing();
    showResult(item);
    if (EN_COURS.includes(item.etape)) {
      follow = { id: item.id, timer: setTimeout(poll, 2500) };
    } else if (item.articleId) {
      document.dispatchEvent(new CustomEvent('eds:articles-changes'));
    }
  }

  async function poll() {
    if (!follow) return;
    const id = follow.id;
    let item = null;
    try {
      const res = await fetch(`/api/admin/voix/${encodeURIComponent(id)}`);
      if (res.ok) item = (await res.json()).enregistrement;
      if (res.status === 404) {
        stopFollowing();
        return;
      }
    } catch {
      item = null;
    }
    if (!follow || follow.id !== id) return;
    if (!item) {
      follow.timer = setTimeout(poll, 5000);
      return;
    }
    showResult(item);
    updateItem(item);
    if (EN_COURS.includes(item.etape)) {
      follow.timer = setTimeout(poll, 2500);
      return;
    }
    follow = null;
    if (item.articleId) {
      document.dispatchEvent(new CustomEvent('eds:articles-changes'));
    }
  }

  // ===== Mes enregistrements =====

  function stateLabel(item) {
    if (!item.termine) {
      if (rec && rec.id === item.id) return 'En cours';
      const quiet = Date.now() - Date.parse(item.misAJourLe || item.creeLe || '') > 2 * 60 * 1000;
      return quiet ? 'Interrompu' : 'En cours';
    }
    if (item.etape === 'ecriture') return `Écriture du texte : ${item.passages.ecrits} passage${item.passages.ecrits > 1 ? 's' : ''} sur ${item.passages.total}`;
    if (item.etape === 'mise-en-forme') return 'Mise en forme';
    if (item.etape === 'pret') return 'Brouillon prêt';
    if (item.etape === 'texte-seul') return 'Texte écrit, mise en forme à refaire';
    if (item.etape === 'vide') return 'Rien entendu';
    return '';
  }

  function itemHtml(item) {
    return `<li class="voice-item" data-voix-item="${escapeHtml(item.id)}">
  <div class="voice-item__head">
    <span class="voice-item__date">${escapeHtml(dateWords(item.creeLe))}</span>
    <span class="voice-item__state">${escapeHtml(durationWords(item.dureeSecondes))} · ${escapeHtml(stateLabel(item))}</span>
  </div>
  ${item.message ? `<p class="voice-item__message">${escapeHtml(item.message)}</p>` : ''}
  <div class="voice-item__actions">${actionsHtml(item, { inList: true })}</div>
  <div class="voice-item__player" data-voix-lecteur></div>
</li>`;
  }

  function renderList() {
    if (!els.list) return;
    els.list.innerHTML = items.map(itemHtml).join('');
    if (els.empty) els.empty.hidden = items.length > 0;
  }

  function updateItem(item) {
    const index = items.findIndex((it) => it.id === item.id);
    if (index === -1) return;
    items[index] = item;
    const li = els.list && els.list.querySelector(`[data-voix-item="${CSS.escape(item.id)}"]`);
    if (li && !li.querySelector('audio')) {
      li.outerHTML = itemHtml(item);
    }
  }

  function showService(service) {
    if (!els.service || !service) return;
    const notes = [];
    if (!service.transcription) {
      notes.push('Le service qui écrit vos paroles n’est pas encore réglé (« Mon blog & Paramètres ») : vous pouvez déjà enregistrer, le texte s’écrira dès qu’il le sera.');
    }
    if (!service.redaction) {
      notes.push('Sans clé de rédaction, vos paroles seront écrites mais pas mises en forme : vous pourrez en faire un brouillon tel quel.');
    }
    els.service.textContent = notes.join(' ');
    els.service.hidden = notes.length === 0;
  }

  async function refreshList() {
    try {
      const res = await fetch('/api/admin/voix');
      if (!res.ok) return;
      const data = await res.json();
      items = Array.isArray(data.enregistrements) ? data.enregistrements : [];
      renderList();
      showService(data.service);
      // Une écriture ou une mise en forme lancée plus tôt se suit encore, même après un retour sur la page.
      if (!follow && !rec) {
        const busy = items.find((item) => item.termine && EN_COURS.includes(item.etape));
        if (busy) followRecording(busy);
      }
    } catch {
      // hors ligne : la liste reste telle quelle
    }
  }

  async function act(action, button) {
    const id = button.getAttribute('data-id');
    if (action === 'ouvrir') {
      const articleId = button.getAttribute('data-article');
      if (articleId) document.dispatchEvent(new CustomEvent('eds:ouvrir-article', { detail: { id: articleId } }));
      return;
    }
    if (!id) return;
    if (action === 'ecouter') {
      // Dans « Mes enregistrements » ou au-dessus du brouillon, le lecteur se place près du bouton.
      const scope = button.closest('[data-voix-item], .voice-source__listen');
      const holder = scope && scope.querySelector('[data-voix-lecteur]');
      if (!holder) return;
      if (holder.querySelector('audio')) {
        holder.innerHTML = '';
        return;
      }
      holder.innerHTML = `<audio controls preload="metadata" src="/api/admin/voix/${encodeURIComponent(id)}/ecoute"></audio>`;
      holder.querySelector('audio').play().catch(() => {});
      return;
    }
    if (action === 'effacer') {
      const ok = window.confirm('Effacer cet enregistrement ? Le son et le texte mot pour mot disparaîtront pour de bon. Le brouillon d’article, s’il existe, reste dans « Mes articles ».');
      if (!ok) return;
      const res = await fetch(`/api/admin/voix/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        if (follow && follow.id === id) stopFollowing();
        toast('L’enregistrement est effacé.');
        refreshList();
      } else {
        toast('L’enregistrement n’a pas pu être effacé.', true);
      }
      return;
    }
    const paths = { terminer: 'fin', reprendre: 'reprendre', brouillon: 'brouillon' };
    if (!paths[action]) return;
    button.disabled = true;
    const res = await fetch(`/api/admin/voix/${encodeURIComponent(id)}/${paths[action]}`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    button.disabled = false;
    if (!res.ok) {
      toast(data.error || 'Cela n’a pas fonctionné : réessayez dans un instant.', true);
      return;
    }
    if (data.enregistrement) {
      followRecording(data.enregistrement);
      if (action === 'brouillon' && data.enregistrement.articleId) {
        toast('Le brouillon est prêt dans « Mes articles ».');
      }
    }
    refreshList();
  }

  function onActionClick(event) {
    const button = event.target.closest('[data-voix-action]');
    if (!button) return;
    act(button.getAttribute('data-voix-action'), button);
  }

  // ===== Dans l'atelier : ce qu'elle a dit, mot pour mot =====

  async function showSource(articleId) {
    if (!els.source) return;
    els.source.hidden = true;
    els.source.innerHTML = '';
    if (!articleId) return;
    let item = null;
    try {
      const res = await fetch(`/api/admin/voix?article=${encodeURIComponent(articleId)}`);
      if (res.ok) item = (await res.json()).enregistrement;
    } catch {
      item = null;
    }
    const currentId = document.getElementById('article-id-input');
    if (!item || item.articleId !== articleId || (currentId && currentId.value !== articleId)) return;
    const checks = item.aVerifier.length > 0
      ? `<div class="voice-source__check"><p><strong>À vérifier :</strong> le blog n’est pas sûr d’avoir bien entendu ces passages.</p><ul>${item.aVerifier.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul></div>`
      : '';
    els.source.innerHTML = `<p class="voice-source__lead">Ce brouillon vient de votre enregistrement du <strong>${escapeHtml(dateWords(item.creeLe, { inSentence: true }))}</strong> (${escapeHtml(durationWords(item.dureeSecondes))}). Relisez-le avec votre voix : ajoutez, retirez, reformulez librement.</p>
${checks}
<details class="admin-details"><summary>Ce que vous avez dit, mot pour mot</summary><div class="voice-source__text">${paragraphsHtml(item.texte)}</div></details>
<div class="voice-source__listen"><button type="button" class="btn btn-soft btn-sm" data-voix-action="ecouter" data-id="${escapeHtml(item.id)}">Réécouter l’enregistrement</button><div data-voix-lecteur></div></div>`;
    els.source.hidden = false;
  }

  // ===== Réglage : le service qui écrit les paroles =====

  async function refreshKeyStatus() {
    const status = document.getElementById('key-transcription-status');
    if (!status) return;
    try {
      const res = await fetch('/api/admin/cles');
      if (!res.ok) return;
      const data = await res.json();
      const key = data.cles && data.cles.transcription;
      status.textContent = key && key.presente
        ? `Réglé sur cet ordinateur (${dateWords(key.ajouteLe, { inSentence: true })}) : vos enregistrements s’écrivent tout seuls.`
        : 'Pas encore réglé : les enregistrements sont gardés, mais leur texte attend ce réglage.';
    } catch {
      // hors ligne : l'affichage reste
    }
  }

  const keyForm = document.getElementById('admin-key-transcription');
  if (keyForm) {
    keyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const compte = document.getElementById('key-transcription-compte');
      const jeton = document.getElementById('key-transcription-jeton');
      const button = keyForm.querySelector('button[type="submit"]');
      if (button) button.disabled = true;
      const res = await fetch('/api/admin/cles/transcription', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ compte: compte ? compte.value.trim() : '', jeton: jeton ? jeton.value.trim() : '' }),
      }).catch(() => null);
      if (button) button.disabled = false;
      const data = res ? await res.json().catch(() => ({})) : {};
      if (!res || !res.ok) {
        toast(data.error || 'L’enregistrement de la clé a échoué.', true);
        return;
      }
      if (jeton) jeton.value = '';
      toast(data.avertissement || 'Le service qui écrit vos enregistrements est réglé : il a répondu tout de suite.');
      refreshKeyStatus();
      refreshList();
    });
  }
  document.getElementById('btn-key-transcription-delete')?.addEventListener('click', async () => {
    const res = await fetch('/api/admin/cles/transcription', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (res.ok) {
      toast('La clé du service qui écrit vos enregistrements est effacée.');
      refreshKeyStatus();
      refreshList();
    }
  });

  // ===== Branchements =====

  els.start?.addEventListener('click', startRecording);
  els.pause?.addEventListener('click', togglePause);
  els.finish?.addEventListener('click', finishRecording);
  els.list?.addEventListener('click', onActionClick);
  els.result?.addEventListener('click', onActionClick);
  els.source?.addEventListener('click', onActionClick);

  document.querySelectorAll('[data-admin-tab="voix"]').forEach((tab) => {
    tab.addEventListener('click', () => refreshList());
  });
  document.addEventListener('eds:article-ouvert', (event) => {
    showSource(event.detail && event.detail.id);
  });
  document.addEventListener('visibilitychange', () => {
    const current = rec;
    if (!current || current.finishing) return;
    if (document.visibilityState === 'visible') {
      keepAwake(current);
      if (!current.paused && current.ctx.state !== 'running') {
        current.ctx.resume().catch(() => {});
      }
      if (current.hidden) {
        current.hidden = false;
        setState('De retour sur la page : l’enregistrement continue. Si le son a été coupé entre-temps, reprenez simplement votre phrase.', 'attention');
      }
    } else {
      current.hidden = true;
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (rec) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  if (els.state && READY_TEXT) els.state.dataset.kind = '';
  refreshList();
  refreshKeyStatus();
})();
