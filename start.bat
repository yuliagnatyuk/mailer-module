@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Mailer-module

::перевірка .env
if not exist .env (
  echo [X] Nemaye fajlu .env. Skopiyujte .env.example u .env i vpyshit ADMIN_PASSWORD.
  pause
  exit /b 1
)

::якщо Docker вимкнений, запускаємо Docker Desktop і чекаємо до 3 хвилин
echo [1/4] Perevirka Docker...
set DOCKER_APP=%ProgramFiles%\Docker\Docker\Docker Desktop.exe
if exist "%LOCALAPPDATA%\Programs\DockerDesktop\Docker Desktop.exe" set DOCKER_APP=%LOCALAPPDATA%\Programs\DockerDesktop\Docker Desktop.exe
docker info >nul 2>&1 || start "" "%DOCKER_APP%"
for /l %%i in (1,1,60) do (
  docker info >nul 2>&1 && goto docker_ok
  timeout /t 3 /nobreak >nul
)
echo [X] Docker ne zapustyvsya za 3 hvylyny. Vidkryjte Docker Desktop vruchnu i povtorit.
pause
exit /b 1

:docker_ok
echo [2/4] Zbirka i zapusk kontejneriv (mailer i mailpit)...
docker compose up -d --build || (
  echo [X] Pomylka docker compose, dyv. povidomlennya vyshche.
  pause
  exit /b 1
)

::чекаємо, поки сервіс відповість на /health, до 30 секунд
echo [3/4] Ochikuvannya gotovnosti...
set PORT=3000
for /f "tokens=2 delims==" %%p in ('findstr /b "HOST_PORT=" .env') do set PORT=%%p
set MAILPIT=8025
for /f "tokens=2 delims==" %%p in ('findstr /b "MAILPIT_PORT=" .env') do set MAILPIT=%%p
for /l %%i in (1,1,30) do (
  curl -fs http://127.0.0.1:%PORT%/health >nul 2>&1 && goto ready
  timeout /t 1 /nobreak >nul
)
echo [X] Servis ne vidpovidaye. Ostanni logy:
docker compose logs --tail 40 mailer
pause
exit /b 1

:ready
echo [4/4] Gotovo! Vidkryvayu http://localhost:%PORT%
start "" http://localhost:%PORT%
echo.
echo Forma:    http://localhost:%PORT%
echo Zhurnal:  http://localhost:%PORT%/journal
echo Mailpit:  http://localhost:%MAILPIT%
for /f "tokens=2 delims==" %%u in ('findstr /b "ADMIN_USER=" .env') do echo Login:    %%u
for /f "tokens=2 delims==" %%t in ('findstr /b "ADMIN_PASSWORD=" .env') do echo Parol:    %%t
echo.
echo Zupynyty: stop.bat
pause