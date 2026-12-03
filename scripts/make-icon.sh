#!/bin/bash
# Regenerates every app icon (Electron, Tauri, Windows) from scripts/make-icon.swift. macOS only.
set -e
cd "$(dirname "$0")/.."
T=$(mktemp -d)
swift scripts/make-icon.swift "$T/icon.png"
cp "$T/icon.png" build/icon.png
mkdir "$T/Forge.iconset"
for s in 16 32 128 256 512; do
  sips -z $s $s "$T/icon.png" --out "$T/Forge.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$T/icon.png" --out "$T/Forge.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$T/Forge.iconset" -o build/icon.icns
npx tauri icon "$T/icon.png" -o src-tauri/icons >/dev/null
rm -rf "$T" src-tauri/icons/android src-tauri/icons/ios
echo "Wrote build/icon.{png,icns} and src-tauri/icons"
