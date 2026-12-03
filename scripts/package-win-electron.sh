#!/bin/bash
# Builds the Electron version of Forge for Windows x64 (dist-win-electron/Forge-win-x64.zip, portable) from macOS or Linux.
# The regular Windows package is the Tauri one: scripts/package-win.sh.
# Bundles the Unity debug adapter (DotRush monodbg) and a .NET runtime to run it, so Unity debugging needs no setup.
set -e
cd "$(dirname "$0")/.."
ELECTRON_VERSION=$(node -p 'require("./node_modules/electron/package.json").version')
MONODBG_URL="https://github.com/JaneySprings/DotRush/releases/download/2026.11/DotRush.Bundle.DebuggerMono.zip"
DOTNET_URL="https://aka.ms/dotnet/10.0/dotnet-runtime-win-x64.zip"
CACHE=.cache/win; mkdir -p "$CACHE"
fetch() { [ -s "$CACHE/$2" ] || { echo "Downloading $2"; curl -fsSL -o "$CACHE/$2.part" "$1" && mv "$CACHE/$2.part" "$CACHE/$2"; }; }
fetch "https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/electron-v$ELECTRON_VERSION-win32-x64.zip" "electron-$ELECTRON_VERSION.zip"
fetch "$MONODBG_URL" monodbg.zip
fetch "$DOTNET_URL" dotnet-runtime.zip

npm run build
OUT=dist-win-electron/Forge
rm -rf dist-win-electron && mkdir -p "$OUT"
unzip -q "$CACHE/electron-$ELECTRON_VERSION.zip" -d "$OUT"
mv "$OUT/electron.exe" "$OUT/Forge.exe"
rm -f "$OUT/resources/default_app.asar"
R="$OUT/resources/app"
mkdir -p "$R/node_modules/node-pty" "$R/build" "$R/.tools/unity-debug" "$R/.tools/dotnet"
cp -R out "$R/out"
cp build/icon.png "$R/build/"
# Terminal support: node-pty's JavaScript plus its prebuilt Windows binaries only.
cp -R node_modules/node-pty/lib node_modules/node-pty/package.json "$R/node_modules/node-pty/"
mkdir -p "$R/node_modules/node-pty/prebuilds"
cp -R node_modules/node-pty/prebuilds/win32-x64 "$R/node_modules/node-pty/prebuilds/"
unzip -q "$CACHE/monodbg.zip" -d "$R/.tools/unity-debug"
unzip -q "$CACHE/dotnet-runtime.zip" -d "$R/.tools/dotnet"
node -e 'const p=require("./package.json");require("fs").writeFileSync(process.argv[1],JSON.stringify({name:p.name,version:p.version,main:p.main,description:p.description}))' "$R/package.json"
cp build/README-windows-electron.md "$OUT/README.md"
(cd dist-win-electron && zip -qr Forge-win-x64.zip Forge)
echo "Built dist-win-electron/Forge-win-x64.zip ($(du -sh dist-win-electron/Forge-win-x64.zip | cut -f1))"
