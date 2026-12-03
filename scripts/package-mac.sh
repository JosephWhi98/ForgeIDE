#!/bin/bash
# Builds dist/Forge.app from the Electron runtime in node_modules plus the built app.
set -e
cd "$(dirname "$0")/.."
npm run build
APP=dist/Forge.app
rm -rf dist && mkdir -p dist
cp -R node_modules/electron/dist/Electron.app "$APP"
C="$APP/Contents"
mv "$C/MacOS/Electron" "$C/MacOS/Forge"
cp build/icon.icns "$C/Resources/Forge.icns"
rm -f "$C/Resources/electron.icns"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable Forge" -c "Set :CFBundleName Forge" -c "Set :CFBundleDisplayName Forge" \
  -c "Set :CFBundleIdentifier dev.forge.ide" -c "Set :CFBundleIconFile Forge.icns" "$C/Info.plist"
# Let Finder offer Forge under "Open With" for solutions, source files and folders.
plutil -replace CFBundleDocumentTypes -json '[{"CFBundleTypeName": "Solution or project", "CFBundleTypeRole": "Editor", "LSHandlerRank": "Alternate", "CFBundleTypeExtensions": ["sln", "slnx", "csproj"]}, {"CFBundleTypeName": "Source file", "CFBundleTypeRole": "Editor", "LSHandlerRank": "Alternate", "CFBundleTypeExtensions": ["cs", "cpp", "cc", "c", "h", "hpp", "txt", "md", "json", "xml", "yml", "yaml", "shader", "cmake"]}, {"CFBundleTypeName": "Folder", "CFBundleTypeRole": "Editor", "LSHandlerRank": "Alternate", "LSItemContentTypes": ["public.folder"]}]' "$C/Info.plist"
# Drop Electron's own usage strings/dev keys that mention "Electron".
/usr/libexec/PlistBuddy -c "Delete :ElectronAsarIntegrity" "$C/Info.plist" 2>/dev/null || true
R="$C/Resources/app"
mkdir -p "$R/node_modules" "$R/build"
cp -R out "$R/out"
cp build/icon.png "$R/build/"
[ -d .tools ] && cp -R .tools "$R/.tools"
cp -R node_modules/node-pty "$R/node_modules/node-pty"
rm -rf "$R/node_modules/node-pty/deps" "$R/node_modules/node-pty/build/node-addon-api" "$R/node_modules/node-pty/build/obj.target" 2>/dev/null || true
node -e 'const p=require("./package.json");require("fs").writeFileSync(process.argv[1],JSON.stringify({name:p.name,version:p.version,main:p.main,description:p.description}))' "$R/package.json"
# Apple Silicon refuses unsigned binaries; an ad-hoc signature is enough for local use.
codesign --force --deep --sign - "$APP" >/dev/null 2>&1
echo "Built $APP"
