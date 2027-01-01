@echo off
setlocal
cd /d "%~dp0"
title PetitMesh - Status
node server\start.mjs --status --ja
pause
