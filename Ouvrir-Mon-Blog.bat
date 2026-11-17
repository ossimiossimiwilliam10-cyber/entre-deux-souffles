@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "BLOG_HOST=%HOST%"
if "%BLOG_HOST%"=="" set "BLOG_HOST=127.0.0.1"
set "BLOG_PORT=%PORT%"
if "%BLOG_PORT%"=="" set "BLOG_PORT=3000"

node -v >nul 2>&1
if errorlevel 1 (
  echo.
  echo ============================================================
  echo   Entre deux souffles — Premier démarrage
  echo ============================================================
  echo.
  echo Pour ouvrir votre blog sur cet ordinateur, un petit programme
  echo gratuit ^(Node.js^) doit être installé une seule fois.
  echo.
  echo 1. Ouvrez cette adresse dans votre navigateur :
  echo    https://nodejs.org
  echo 2. Cliquez sur le bouton vert ^(version recommandée / LTS^).
  echo 3. Lancez le fichier téléchargé pour l'installer.
  echo 4. Rouvrez ensuite « Ouvrir-Mon-Blog ».
  echo.
  pause
  exit /b 1
)

node -e "fetch('http://' + process.env.BLOG_HOST + ':' + process.env.BLOG_PORT + '/api/health', { signal: AbortSignal.timeout(1000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1));" >nul 2>&1
if not errorlevel 1 (
  start "" "http://%BLOG_HOST%:%BLOG_PORT%"
  exit /b 0
)

echo.
echo Ouverture de votre blog « Entre deux souffles »...
start "Entre deux souffles - Mon Blog" /min node server.js

node -e "(async () => { const url = 'http://' + process.env.BLOG_HOST + ':' + process.env.BLOG_PORT + '/api/health'; const deadline = Date.now() + 15000; while (Date.now() < deadline) { try { const res = await fetch(url, { signal: AbortSignal.timeout(1000) }); if (res.ok) process.exit(0); } catch {} await new Promise((r) => setTimeout(r, 250)); } process.exit(1); })();" >nul 2>&1
if errorlevel 1 (
  echo.
  echo Votre blog met plus de temps que prévu à s'ouvrir.
  echo Fermez cette fenêtre et essayez de rouvrir « Ouvrir-Mon-Blog ».
  echo.
  pause
  exit /b 1
)

start "" "http://%BLOG_HOST%:%BLOG_PORT%"
exit /b 0
