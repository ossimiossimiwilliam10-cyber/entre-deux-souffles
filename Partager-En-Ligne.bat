@echo off
chcp 65001 >nul
setlocal EnableExtensions

cd /d "%~dp0"

title Partager Entre deux souffles en ligne (Lien direct)

where node >nul 2>nul
if errorlevel 1 (
    echo [!] Node.js n'est pas detecte sur cet ordinateur.
    pause
    exit /b 1
)

where ssh >nul 2>nul
if errorlevel 1 (
    echo [!] L'outil OpenSSH n'est pas disponible sur cet ordinateur.
    pause
    exit /b 1
)

rem Le lien de partage ouvre l'Espace d'ecriture a distance : il exige un mot de passe.
if not exist "%~dp0.local\acces.json" (
    echo.
    echo [!] L'Espace d'ecriture n'est pas encore protege par un mot de passe.
    echo     Ouvrez d'abord "Ouvrir-Mon-Blog" sur cet ordinateur, entrez dans
    echo     l'Espace d'ecriture et choisissez le mot de passe. Relancez ensuite ce fichier.
    echo.
    pause
    exit /b 1
)

set "PORT=3000"
set "HEALTH_URL=http://127.0.0.1:%PORT%/api/health"
rem La cle du service de lien est retenue a la premiere connexion, puis verifiee a chaque fois.
set "KNOWN_HOSTS=%~dp0.local\localhost-run.known_hosts"

curl -s -f "%HEALTH_URL%" >nul 2>nul
if errorlevel 1 (
    echo Demarrage du blog local en arriere-plan...
    start "Serveur Entre deux souffles" /min cmd /c "node server.js"
    for /L %%i in (1,1,20) do (
        curl -s -f "%HEALTH_URL%" >nul 2>nul
        if not errorlevel 1 goto :server_ready
        timeout /t 1 /nobreak >nul
    )
)

:server_ready
echo.
echo ======================================================================
echo   ENTRE DEUX SOUFFLES - CREATION DU LIEN WEB PUBLIC POUR ANNE PRINCESSE
echo ======================================================================
echo.
echo Un lien securise (https://....lhr.life) va s'afficher ci-dessous.
echo Copiez ce lien et envoyez-le sur WhatsApp a Anne Princesse : elle pourra
echo ouvrir directement le blog et son Espace d'ecriture depuis Strasbourg.
echo L'Espace d'ecriture lui demandera son mot de passe.
echo (Gardez cette fenetre ouverte pendant qu'elle consulte le site).
echo.

:tunnel_loop
ssh -o StrictHostKeyChecking=accept-new -o "UserKnownHostsFile=%KNOWN_HOSTS%" -o ServerAliveInterval=20 -o ExitOnForwardFailure=yes -R 80:127.0.0.1:%PORT% nokey@localhost.run
echo.
echo Reconnexion automatique du lien public dans 2 secondes...
timeout /t 2 /nobreak >nul
goto :tunnel_loop
