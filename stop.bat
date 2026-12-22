@echo off
chcp 65001 >nul
cd /d "%~dp0"
docker compose down
echo Servis zupyneno. Zhurnal lystiv i logy zberezheno v Docker-tomah.
pause