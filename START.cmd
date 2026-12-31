@echo off
setlocal
cd /d "%~dp0"
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo PetitMesh requires Node.js 22 or later. Install it from https://nodejs.org/
  goto failed
)
set "installDeps="
if not exist "node_modules\three\build\three.module.min.js" set "installDeps=1"
if not exist "node_modules\qrcode-generator\qrcode.js" set "installDeps=1"
if defined installDeps (
  echo Installing local dependencies from package-lock.json...
  call npm.cmd ci --ignore-scripts --no-audit --no-fund --cache .local\npm-cache
  if errorlevel 1 goto failed
)
node server\start.mjs --open
if errorlevel 1 goto failed
exit /b 0
:failed
echo Check README.md and the messages above.
pause
exit /b 1
