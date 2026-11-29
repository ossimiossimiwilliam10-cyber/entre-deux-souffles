/**
 * « À voix haute » : de la voix de l'autrice jusqu'au brouillon, avec de faux services en ligne et
 * une fausse voix (des sons et des silences). Jamais sur les vraies données ni sur le blog qui tourne.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { API_URL, MODEL, proposeArticleFromSpeech, readMessageStream, transcriptionUrl } from '../src/redaction.js';
import { writeSecret } from '../src/secrets-locaux.js';
import * as store from '../src/store.js';
import { cleanTranscript, frameLevels, quietestFrame, RATE, wavHeader } from '../src/voix.js';

const tempDirs = [];
const COMPTE = 'abcdef0123456789abcdef0123456789';
const JETON = `cf-essai-${'x'.repeat(40)}`;
const CLE_REDACTION = `cle-de-redaction-essai-${'r'.repeat(30)}`;
const FALLBACK = 'server-side-fallback-2026-07-01';

async function makeTempDir(prefix = 'eds-voix-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

function tone(seconds, amplitude = 6000, freq = 220) {
  const n = Math.round(seconds * RATE);
  const buffer = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) {
    buffer.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * freq * i) / RATE)), i * 2);
  }
  return buffer;
}

function silence(seconds) {
  return Buffer.alloc(Math.round(seconds * RATE) * 2);
}

function sse(events) {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function streamResponse(json, { stop = 'end_turn' } = {}) {
  const text = JSON.stringify(json);
  const half = Math.floor(text.length / 2);
  return new Response(sse([
    { type: 'message_start', message: { id: 'msg_essai', model: MODEL, usage: { input_tokens: 1200, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(0, half) } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(half) } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 2500 } },
    { type: 'message_stop' },
  ]), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const PROPOSAL = {
  titre: 'Ce que je voulais dire',
  sous_titre: '',
  resume: 'Un récit raconté à voix haute.',
  theme: '',
  ton: 'temoignage',
  mots_cles: ['endométriose', 'fatigue', 'parole'],
  blocs: [
    { type: 'intertitre', texte: 'Le début', elements: [] },
    { type: 'paragraphe', texte: 'Passage numéro 1. Passage numéro 2.', elements: [] },
    { type: 'citation', texte: 'Une phrase forte.', elements: [] },
    { type: 'liste', texte: '', elements: ['un', 'deux'] },
  ],
  a_verifier: ['« Visanne » : nom du médicament à vérifier.'],
};

/** Faux services : la transcription (Cloudflare) et la rédaction, qui notent ce qu'on leur demande. */
function fakeServices() {
  const calls = { transcription: [], essais: [], redaction: [] };
  let n = 0;
  const fetchImpl = async (address, init = {}) => {
    const url = String(address);
    if (url.startsWith('https://api.cloudflare.com/client/v4/accounts/')) {
      const body = JSON.parse(init.body);
      if (init.headers.authorization !== `Bearer ${JETON}` || !url.includes(COMPTE)) {
        return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 401 });
      }
      if (!('vad_filter' in body)) {
        calls.essais.push({ url, body });
        return Response.json({ success: true, errors: [], result: { text: '' } });
      }
      calls.transcription.push({ url, auth: init.headers.authorization, body });
      n += 1;
      const text = n === 2 ? 'Passage numéro 2. Sous-titres réalisés par la communauté d’Amara.org' : `Passage numéro ${n}.`;
      return Response.json({ success: true, errors: [], result: { text, word_count: 3 } });
    }
    if (url === API_URL) {
      calls.redaction.push({ headers: init.headers, body: JSON.parse(init.body) });
      return streamResponse(PROPOSAL);
    }
    return Response.json({ error: 'inattendu' }, { status: 400 });
  };
  return { fetchImpl, calls };
}

async function withBlog(fetchImpl, fn) {
  const { startServer } = await import('../server.js');
  const root = await makeTempDir();
  const dataDir = path.join(root, 'data');
  const localDir = path.join(root, 'local');
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    exportDir: path.join(root, 'export'),
    localDir,
    fetchImpl,
  });
  try {
    const { token } = await server.auth.setInitialPassword('phrase de passe d essai', 'phrase de passe d essai');
    const headers = { Cookie: `eds_session=${token}`, Origin: url };
    await fn({ server, url, headers, dataDir, localDir });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function record(url, headers, audio) {
  const created = await (await fetch(`${url}/api/admin/voix`, { method: 'POST', headers })).json();
  const id = created.enregistrement.id;
  const size = RATE * 5 * 2;
  for (let offset = 0, n = 0; offset < audio.length; offset += size, n += 1) {
    const res = await fetch(`${url}/api/admin/voix/${id}/morceaux/${n}`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/octet-stream' },
      body: audio.subarray(offset, offset + size),
    });
    assert.equal(res.status, 200);
  }
  return id;
}

async function detailOf(url, headers, id) {
  return (await (await fetch(`${url}/api/admin/voix/${id}`, { headers })).json()).enregistrement;
}

describe('À voix haute : le son', () => {
  it('écrit un en-tête de son juste et coupe dans un silence, jamais dans un mot', () => {
    const header = wavHeader(32000);
    assert.equal(header.length, 44);
    assert.equal(header.toString('ascii', 0, 4), 'RIFF');
    assert.equal(header.toString('ascii', 8, 12), 'WAVE');
    assert.equal(header.readUInt32LE(4), 36 + 32000);
    assert.equal(header.readUInt32LE(24), RATE);
    assert.equal(header.readUInt16LE(34), 16);
    assert.equal(header.readUInt32LE(40), 32000);

    const levels = frameLevels(Buffer.concat([tone(10), silence(0.5), tone(10)]));
    const center = quietestFrame(levels);
    assert.ok(center >= 500 && center < 525, `coupe au milieu du silence (tranche ${center})`);
    assert.equal(quietestFrame(new Float64Array(5)), -1);
  });

  it('retire les phrases que la transcription ajoute toute seule sur un silence', () => {
    assert.equal(cleanTranscript('Je voulais dire ça.  Sous-titres réalisés par la communauté d’Amara.org'), 'Je voulais dire ça.');
    assert.equal(cleanTranscript('Merci d’avoir regardé cette vidéo !'), '');
    assert.equal(cleanTranscript('  Et   puis voilà.  '), 'Et puis voilà.');
  });
});

describe('À voix haute : la mise en forme', () => {
  it('lit une réponse en flux, coupée n’importe où, même quand un autre modèle prend le relais', async () => {
    const json = JSON.stringify({ titre: 'Écrit à voix haute', blocs: [] });
    const raw = sse([
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: json.slice(0, 7) } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: json.slice(7) } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 42 } },
    ]).replace(/\n/g, '\r\n');
    const bytes = new TextEncoder().encode(raw);
    const pieces = [];
    for (let i = 0; i < bytes.length; i += 7) {
      pieces.push(bytes.subarray(i, i + 7));
    }
    const result = await readMessageStream(pieces);
    assert.equal(result.text, json);
    assert.equal(result.textAfterFallback, json.slice(7));
    assert.equal(result.stopReason, 'end_turn');
    assert.equal(result.inputTokens, 10);
    assert.equal(result.outputTokens, 42);
  });

  it('demande une mise en forme fidèle, en flux, et rend les champs de l’article', async () => {
    const usageFile = path.join(await makeTempDir(), 'usage.json');
    const site = {
      blogTitle: 'Entre deux souffles',
      authorName: 'Anne Princesse',
      categories: [{ slug: 'vivre-avec', label: 'Vivre avec' }, { slug: 'impact', label: 'Impact sur la vie' }],
    };
    let asked = null;
    const result = await proposeArticleFromSpeech({
      transcript: 'Bon alors je voulais dire que les journées sont longues.',
      minutes: 12,
      site,
      apiKey: CLE_REDACTION,
      usageFile,
      fetchImpl: async (address, init) => {
        asked = { address: String(address), headers: init.headers, body: JSON.parse(init.body) };
        return streamResponse({ ...PROPOSAL, theme: 'impact' });
      },
    });
    assert.equal(asked.address, API_URL);
    assert.equal(asked.body.model, MODEL);
    assert.equal(asked.body.stream, true);
    assert.equal(asked.body.output_config.effort, 'medium');
    assert.equal(asked.body.output_config.format.type, 'json_schema');
    assert.deepEqual(asked.body.output_config.format.schema.properties.theme.enum, ['vivre-avec', 'impact']);
    assert.equal(asked.body.fallbacks, 'default');
    assert.ok(Object.values(asked.headers).includes(FALLBACK));
    assert.match(asked.body.system, /Fidélité/);
    assert.match(asked.body.system, /aucun fait, chiffre, conseil médical/);
    assert.match(asked.body.system, /Anne Princesse/);
    assert.match(asked.body.messages[0].content, /environ 12 minutes/);
    assert.equal(result.titre, PROPOSAL.titre);
    assert.equal(result.theme, 'impact');
    assert.equal(result.blocs.length, 4);
    assert.deepEqual(result.aVerifier, PROPOSAL.a_verifier);
    assert.ok(result.coutDollars > 0);
    assert.equal(JSON.parse(await fs.readFile(usageFile, 'utf8')).appels, 1);
  });

  it('refuse sans clé, redemande sans relais si le service ne le connaît pas, et dit un refus', async () => {
    const usageFile = path.join(await makeTempDir(), 'usage.json');
    const site = { authorName: 'Anne Princesse' };
    await assert.rejects(
      proposeArticleFromSpeech({ transcript: 'Bonjour.', site, apiKey: '', usageFile }),
      /Aucune clé de rédaction/
    );

    let tries = 0;
    let second = null;
    await proposeArticleFromSpeech({
      transcript: 'Bonjour.',
      site,
      apiKey: CLE_REDACTION,
      usageFile,
      fetchImpl: async (address, init) => {
        tries += 1;
        const body = JSON.parse(init.body);
        if (body.fallbacks) {
          return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks: Extra inputs are not permitted' } }, { status: 400 });
        }
        second = { body, headers: init.headers };
        return streamResponse(PROPOSAL);
      },
    });
    assert.equal(tries, 2);
    assert.equal(second.body.fallbacks, undefined);
    assert.equal(Object.values(second.headers).includes(FALLBACK), false);

    await assert.rejects(
      proposeArticleFromSpeech({ transcript: 'Bonjour.', site, apiKey: CLE_REDACTION, usageFile, fetchImpl: async () => streamResponse({}, { stop: 'refusal' }) }),
      /pas voulu traiter/
    );
  });
});

describe('À voix haute : de la voix au brouillon', () => {
  it('reçoit les morceaux dans l’ordre, écrit chaque passage pendant qu’elle parle et fait un brouillon', async () => {
    const services = fakeServices();
    await withBlog(services.fetchImpl, async ({ server, url, headers, dataDir, localDir }) => {
      await writeSecret(localDir, 'transcription', { compte: COMPTE, jeton: JETON });
      await writeSecret(localDir, 'redaction', { cle: CLE_REDACTION });
      const created = await (await fetch(`${url}/api/admin/voix`, { method: 'POST', headers })).json();
      const id = created.enregistrement.id;
      // 69,2 secondes : un premier passage se coupe dans le silence de la 30e seconde pendant
      // l'enregistrement ; le reste (39 secondes) attend la fin.
      const audio = Buffer.concat([tone(30), silence(0.6), tone(25, 5000, 330), silence(0.6), tone(13)]);
      const size = RATE * 5 * 2;
      const chunks = [];
      for (let offset = 0; offset < audio.length; offset += size) {
        chunks.push(audio.subarray(offset, offset + size));
      }
      const put = (n, body) => fetch(`${url}/api/admin/voix/${id}/morceaux/${n}`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body,
      });

      const ahead = await put(1, chunks[1]);
      assert.equal(ahead.status, 409, 'un morceau en avance attend les précédents');
      assert.equal((await ahead.json()).attendu, 0);
      for (let n = 0; n < chunks.length; n += 1) {
        assert.equal((await put(n, chunks[n])).status, 200);
      }
      const again = await put(3, chunks[3]);
      assert.equal(again.status, 200, 'un morceau renvoyé après une coupure est accepté sans être doublé');
      assert.equal((await again.json()).recus, chunks.length);
      assert.equal((await put(chunks.length, Buffer.alloc(3))).status, 400, 'un morceau abîmé est refusé');

      await server.voice.whenIdle();
      assert.equal(services.calls.transcription.length, 1, 'le premier passage s’écrit pendant l’enregistrement');
      assert.equal((await detailOf(url, headers, id)).etape, 'enregistrement');

      assert.equal((await fetch(`${url}/api/admin/voix/${id}/fin`, { method: 'POST', headers })).status, 200);
      await server.voice.whenIdle();
      const detail = await detailOf(url, headers, id);
      assert.equal(detail.etape, 'pret');
      assert.equal(detail.texte, 'Passage numéro 1.\n\nPassage numéro 2.', 'la phrase parasite a disparu');
      assert.deepEqual(detail.aVerifier, PROPOSAL.a_verifier);
      assert.equal(detail.dureeSecondes, 69);

      const first = services.calls.transcription[0];
      assert.equal(first.url, transcriptionUrl(COMPTE));
      assert.equal(first.auth, `Bearer ${JETON}`);
      assert.equal(first.body.language, 'fr');
      const wav = Buffer.from(first.body.audio, 'base64');
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.readUInt32LE(24), RATE);
      const seconds = (wav.length - 44) / 2 / RATE;
      assert.ok(seconds > 29.9 && seconds < 30.7, `le premier passage est coupé dans le silence (${seconds} s)`);
      assert.match(services.calls.transcription[1].body.initial_prompt, /Anne Princesse.*Passage numéro 1\./s);

      assert.equal(services.calls.redaction.length, 1);
      const ask = services.calls.redaction[0];
      assert.equal(ask.headers['x-api-key'], CLE_REDACTION);
      assert.match(ask.body.messages[0].content, /Passage numéro 1\.\n\nPassage numéro 2\./);
      assert.equal(ask.body.messages[0].content.includes('Amara'), false);

      const article = await store.getArticleById(detail.articleId);
      assert.equal(article.status, 'draft');
      assert.equal(article.title, PROPOSAL.titre);
      assert.deepEqual(article.blocks.map((block) => block.type), ['heading', 'paragraph', 'quote', 'list']);
      assert.equal(article.blocks[2].attribution, 'Anne Princesse');
      assert.deepEqual(article.blocks[3].items, ['un', 'deux']);
      assert.equal(JSON.stringify(article).includes('Visanne'), false, 'les passages à vérifier restent hors de l’article');

      const byArticle = await (await fetch(`${url}/api/admin/voix?article=${encodeURIComponent(article.id)}`, { headers })).json();
      assert.equal(byArticle.enregistrement.id, id);

      const part = await fetch(`${url}/api/admin/voix/${id}/ecoute`, { headers: { ...headers, Range: 'bytes=0-43' } });
      assert.equal(part.status, 206);
      const head = Buffer.from(await part.arrayBuffer());
      assert.equal(head.length, 44);
      assert.equal(head.toString('ascii', 8, 12), 'WAVE');
      assert.equal(head.readUInt32LE(40), audio.length);

      const list = await (await fetch(`${url}/api/admin/voix`, { headers })).json();
      assert.equal(list.enregistrements.length, 1);
      assert.equal(list.enregistrements[0].texte, undefined, 'la liste ne transporte pas le texte');
      assert.deepEqual(list.service, { transcription: true, redaction: true });

      assert.equal((await fetch(`${url}/api/admin/voix/${id}`, { method: 'DELETE', headers })).status, 200);
      await assert.rejects(fs.access(path.join(dataDir, 'voix', id)));
      assert.ok(await store.getArticleById(article.id), 'le brouillon reste quand l’enregistrement est effacé');
    });
  });

  it('garde l’enregistrement tant que le service n’est pas réglé, puis l’écrit dès que la clé arrive', async () => {
    const services = fakeServices();
    await withBlog(services.fetchImpl, async ({ server, url, headers, localDir }) => {
      await writeSecret(localDir, 'redaction', { cle: CLE_REDACTION });
      const id = await record(url, headers, Buffer.concat([tone(6), silence(0.5), tone(2)]));
      await fetch(`${url}/api/admin/voix/${id}/fin`, { method: 'POST', headers });
      await server.voice.whenIdle();
      let detail = await detailOf(url, headers, id);
      assert.equal(detail.etape, 'ecriture');
      assert.match(detail.message, /pas encore réglé/);
      assert.equal(services.calls.transcription.length, 0);

      const putKey = (body) => fetch(`${url}/api/admin/cles/transcription`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const wrongFormat = await putKey({ compte: '1234', jeton: JETON });
      assert.equal(wrongFormat.status, 400);
      assert.match((await wrongFormat.json()).error, /32 caractères/);
      const refused = await putKey({ compte: COMPTE, jeton: `mauvaise-cle-${'y'.repeat(30)}` });
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).error, /refuse/);
      await assert.rejects(fs.access(path.join(localDir, 'transcription.json')), 'une clé refusée n’est pas gardée');

      const accepted = await putKey({ compte: COMPTE.toUpperCase(), jeton: JETON });
      assert.equal(accepted.status, 200);
      const text = await accepted.text();
      assert.equal(text.includes(JETON), false, 'la clé ne revient jamais');
      assert.equal(JSON.parse(text).cles.transcription.presente, true);
      assert.equal(services.calls.essais.length, 1, 'le service a été essayé une fois, avec un instant de silence');

      await server.voice.whenIdle();
      detail = await detailOf(url, headers, id);
      assert.equal(detail.etape, 'pret');
      assert.equal(detail.message, '');
      assert.ok(detail.articleId);
    });
  });

  it('sans clé de rédaction, garde son texte prêt et en fait un brouillon tel quel', async () => {
    const services = fakeServices();
    await withBlog(services.fetchImpl, async ({ server, url, headers, localDir }) => {
      await writeSecret(localDir, 'transcription', { compte: COMPTE, jeton: JETON });
      const id = await record(url, headers, Buffer.concat([tone(8), silence(30)]));
      await fetch(`${url}/api/admin/voix/${id}/fin`, { method: 'POST', headers });
      const late = await fetch(`${url}/api/admin/voix/${id}/morceaux/8`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: tone(1),
      });
      assert.equal(late.status, 409, 'un enregistrement terminé ne reçoit plus de son');
      assert.equal((await late.json()).attendu, undefined, 'et la page sait qu’il est inutile de renvoyer');
      await server.voice.whenIdle();
      let detail = await detailOf(url, headers, id);
      assert.equal(detail.etape, 'texte-seul');
      assert.match(detail.message, /Aucune clé de rédaction/);
      assert.equal(services.calls.redaction.length, 0);

      const draft = await fetch(`${url}/api/admin/voix/${id}/brouillon`, { method: 'POST', headers });
      assert.equal(draft.status, 200);
      detail = (await draft.json()).enregistrement;
      assert.equal(detail.etape, 'pret');
      const article = await store.getArticleById(detail.articleId);
      assert.match(article.title, /^Mon récit du /);
      assert.equal(article.status, 'draft');
      assert.deepEqual(article.blocks.map((block) => block.text), ['Passage numéro 1.']);
    });
  });

  it('ne laisse rien passer : session, page du blog, et jamais servi comme un fichier du site', async () => {
    const services = fakeServices();
    await withBlog(services.fetchImpl, async ({ url, headers }) => {
      assert.equal((await fetch(`${url}/api/admin/voix`)).status, 401);
      assert.equal((await fetch(`${url}/api/admin/voix`, { method: 'POST', headers: { Cookie: headers.Cookie } })).status, 403);
      const id = await record(url, headers, tone(3));
      for (const address of [`/voix/${id}/voix.wav`, `/uploads/../voix/${id}/voix.wav`, `/uploads/%2E%2E/voix/${id}/etat.json`]) {
        assert.notEqual((await fetch(`${url}${address}`)).status, 200, address);
      }
      assert.equal((await fetch(`${url}/api/admin/voix/..%2F..%2Flocal`, { headers })).status, 404);
      assert.equal((await fetch(`${url}/api/admin/voix/${id}/ecoute`)).status, 401);

      const admin = await fetch(`${url}/admin`, { headers: { Cookie: headers.Cookie } });
      assert.match(admin.headers.get('permissions-policy'), /microphone=\(self\)/);
      const html = await admin.text();
      assert.ok(html.includes('data-admin-tab="voix"'));
      assert.ok(html.includes('/scripts/admin-voix.js'));
      const home = await fetch(`${url}/`);
      assert.match(home.headers.get('permissions-policy'), /microphone=\(\)/);
    });
  });
});
