export async function handleRequest(req, res, { url }) {
  const pathname = url?.pathname || '/';

  if (pathname.startsWith('/api/')) {
    const body = JSON.stringify({ error: "Cette fonctionnalité n'est pas encore active." });
    res.writeHead(404, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    if (req.method !== 'HEAD') {
      res.end(body);
    } else {
      res.end();
    }
    return;
  }

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Page introuvable — Entre deux souffles</title>
  <style>
    body {
      margin: 0;
      font-family: Georgia, "Times New Roman", serif;
      background: #F9F5EE;
      color: #26211E;
      display: grid;
      place-items: center;
      min-height: 100vh;
      padding: 2rem;
    }
    main {
      max-width: 36rem;
      background: #FFFDF9;
      border: 1px solid #E5DCCF;
      border-radius: 16px;
      padding: 2rem 2.25rem;
      line-height: 1.6;
    }
    h1 {
      margin-top: 0;
      color: #6D3B47;
      font-size: 1.75rem;
    }
    a {
      color: #B5543E;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <main>
    <h1>Cette page n'a pas été trouvée</h1>
    <p>Le contenu demandé n'est pas disponible pour le moment.</p>
    <p><a href="/">Revenir à l'accueil</a></p>
  </main>
</body>
</html>
`;

  res.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
  });
  if (req.method !== 'HEAD') {
    res.end(html);
  } else {
    res.end();
  }
}
