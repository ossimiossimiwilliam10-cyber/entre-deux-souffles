/**
 * Point d'entrée principal du serveur HTTP — Blog « Entre deux souffles ».
 *
 * Responsabilités :
 * - Initialisation de la configuration et du magasin de données persistantes.
 * - Écoute réseau locale (par défaut 127.0.0.1:3000) et exposition de la sonde /api/health.
 * - Délégation du routage public et de l'administration au contrôleur src/routes.js.
 * - Arrêt gracieux sur signaux SIGINT / SIGTERM pour préserver l'intégrité des écritures.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './src/auth.js';
import { loadConfig } from './src/config.js';
import { handleRequest } from './src/routes.js';
import { escapeHtml } from './src/sanitize.js';
import * as store from './src/store.js';
import { initStore } from './src/store.js';
import { runInstagramDiffusion } from './src/diffusion.js';
import { createLocalPublisher, readPublishingMode } from './src/publication-locale.js';
import { createContentSync } from './src/synchro.js';
import { createVoiceService } from './src/voix.js';

function isDirectExecution() {
  if (!process.argv[1]) {
    return false;
  }
  const current = path.resolve(fileURLToPath(import.meta.url));
  const invoked = path.resolve(process.argv[1]);
  return process.platform === 'win32'
    ? current.toLowerCase() === invoked.toLowerCase()
    : current === invoked;
}

function sendErrorResponse(req, res, statusCode, isApi, message) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (isApi) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    if (req.method !== 'HEAD') {
      res.end(JSON.stringify({ error: message }));
    } else {
      res.end();
    }
    return;
  }

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <title>Entre deux souffles</title>
</head>
<body style="font-family: Georgia, serif; background: #F9F5EE; color: #26211E; padding: 2rem;">
  <main style="max-width: 36rem; margin: 2rem auto;">
    <h1>Un imprévu est survenu</h1>
    <p>${escapeHtml(message)}</p>
    <p><a href="/">Revenir à l'accueil</a></p>
  </main>
</body>
</html>
`;
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  if (req.method !== 'HEAD') {
    res.end(html);
  } else {
    res.end();
  }
}

export async function createServer(options = {}) {
  const config = loadConfig(options);
  await initStore(config);
  const auth = createAuth({ accessFile: config.accessFile });
  // L'envoi du contenu en ligne ne tourne que pour le vrai blog (lancement direct), jamais
  // pendant les essais. La publication de secours (depuis cet ordinateur) ne s'active que si
  // .local/publication.json le demande : voir src/publication-locale.js.
  let localPublisher = null;
  let diffusionRunning = null;
  // Annonces Instagram : un passage à la fois, jamais pendant les essais (contentSync absent).
  const runDiffusion = async () => {
    if (!options.contentSync || diffusionRunning) {
      return diffusionRunning;
    }
    diffusionRunning = runInstagramDiffusion({ store, localDir: config.localDir })
      .catch((err) => console.error('Diffusion des annonces :', err && err.message))
      .finally(() => {
        diffusionRunning = null;
      });
    return diffusionRunning;
  };
  const publishLocallyIfChosen = async () => {
    if (localPublisher && (await readPublishingMode(config.localDir)) === 'ordinateur') {
      await localPublisher.publishIfChanged();
    }
    await runDiffusion();
  };
  const contentSync = options.contentSync
    ? createContentSync({
        projectRoot: config.projectRoot,
        dataDir: config.dataDir,
        onSynced: publishLocallyIfChosen,
      })
    : null;
  if (contentSync) {
    localPublisher = createLocalPublisher({
      projectRoot: config.projectRoot,
      contentDir: contentSync.worktreeDir,
      localDir: config.localDir,
    });
  }

  // « À voix haute » : ce qui était en cours reprend au lancement (src/voix.js).
  const voice = createVoiceService({
    dataDir: config.dataDir,
    localDir: config.localDir,
    store,
    fetchImpl: options.fetchImpl || fetch,
  });
  await voice.start();

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      const baseHost = req.headers.host || `${config.host}:${config.port}`;
      url = new URL(req.url || '/', `http://${baseHost}`);
    } catch {
      sendErrorResponse(req, res, 400, false, "La demande envoyée n'a pas pu être comprise.");
      return;
    }

    const isApi = url.pathname.startsWith('/api/');

    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/api/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        if (req.method !== 'HEAD') {
          res.end('{"ok":true}');
        } else {
          res.end();
        }
        return;
      }

      await handleRequest(req, res, { config, url, auth, contentSync, localPublisher, fetchImpl: options.fetchImpl, voice });
    } catch (err) {
      console.error('Erreur lors du traitement de la requête:', err);
      sendErrorResponse(
        req,
        res,
        500,
        isApi,
        'Un imprévu est survenu. Merci de réessayer dans un instant.'
      );
    }
  });

  server.on('close', () => voice.stop());
  server.config = config;
  server.voice = voice;
  server.auth = auth;
  server.contentSync = contentSync;
  server.localPublisher = localPublisher;
  server.publishLocallyIfChosen = publishLocallyIfChosen;
  return server;
}

export async function startServer(options = {}) {
  const server = await createServer(options);
  const { host, port } = server.config;

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    config: server.config,
    port: actualPort,
    url,
  };
}

if (isDirectExecution()) {
  startServer({ contentSync: true })
    .then(({ server, url }) => {
      console.log(`Entre deux souffles est ouvert sur ${url}`);
      // Au démarrage, ce qui aurait été écrit hors ligne part en ligne.
      server.contentSync?.schedule();
      // Publication de secours : toutes les cinq minutes, un article programmé arrivé à son
      // heure est mis en ligne (rien ne se passe si le site n'a pas changé).
      const checkEvery = setInterval(() => {
        server.publishLocallyIfChosen().catch(() => {});
      }, 5 * 60 * 1000);
      checkEvery.unref();

      const shutdown = () => {
        server.close(() => {
          process.exit(0);
        });
        setTimeout(() => process.exit(0), 3000).unref();
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Impossible de démarrer le blog :', err.message);
      process.exit(1);
    });
}
