@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion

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

set "PORT=3000"
set "HEALTH_URL=http://127.0.0.1:%PORT%/api/health"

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
echo   ENTRE DEUX SOUFFLES - CREATION DU LIEN WEB PUBLIC POUR ANN-PRINCESSE
echo ======================================================================
echo.
echo Un lien securise (https://....lhr.life) va s'afficher ci-dessous.
echo Copiez ce lien et envoyez-le sur WhatsApp a Ann-Princesse : elle pourra
echo ouvrir directement le blog et son Espace d'ecriture depuis Strasbourg !
echo (Gardez cette fenetre ouverte pendant qu'elle consulte le site).
echo.

:tunnel_loop
ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=20 -o ExitOnForwardFailure=yes -R 80:127.0.0.1:%PORT% nokey@localhost.run
echo.
echo Reconnexion automatique du lien public dans 2 secondes...
timeout /t 2 /nobreak >nul
goto :tunnel_loop
