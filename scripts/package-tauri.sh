#!/bin/bash
# Builds the Tauri version of Forge into dist-tauri/Forge.app (macOS).
set -e
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
npx tauri build
rm -rf dist-tauri && mkdir -p dist-tauri
cp -R src-tauri/target/release/bundle/macos/Forge.app dist-tauri/Forge.app
# The bundle adds resources after the linker's ad-hoc signature, so sign again for local use.
codesign --force --deep --sign - dist-tauri/Forge.app >/dev/null 2>&1
echo "Built dist-tauri/Forge.app ($(du -sh dist-tauri/Forge.app | cut -f1))"
