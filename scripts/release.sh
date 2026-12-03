#!/bin/bash
# Builds the Mac and Windows packages (Tauri build) and publishes a GitHub release for the version in package.json.
# Forge's updater (src-tauri/src/update.rs) finds the release and picks its package by the end of the file name.
set -e
cd "$(dirname "$0")/.."
VER=$(node -p "require('./package.json').version")
TAG="v$VER"
[ -z "$(git status --porcelain)" ] || { echo "Commit your changes first (working tree is dirty)."; exit 1; }
grep -q "^## $VER" CHANGELOG.md || { echo "CHANGELOG.md has no '## $VER' section."; exit 1; }
case "$(uname -m)" in arm64) ARCH=arm64 ;; x86_64) ARCH=x64 ;; *) echo "Unknown Mac type: $(uname -m)"; exit 1 ;; esac

bash scripts/package-tauri.sh
bash scripts/package-win.sh
OUT=dist-release
rm -rf "$OUT" && mkdir -p "$OUT"
MAC="$OUT/Forge-$VER-mac-$ARCH.zip"
WIN="$OUT/Forge-$VER-win-x64.zip"
ditto -c -k --keepParent dist-tauri/Forge.app "$MAC"
cp dist-win/Forge-win-x64.zip "$WIN"

NOTES=$(awk -v v="## $VER" '$0 ~ "^"v {f=1; next} /^## /{f=0} f' CHANGELOG.md)
if command -v gh >/dev/null; then
  git tag -a "$TAG" -m "Forge $VER" 2>/dev/null || true
  git push origin HEAD "$TAG"
  gh release create "$TAG" "$MAC" "$WIN" --title "Forge $VER" --notes "$NOTES" $([[ $VER == 0.* ]] && echo --prerelease)
else
  echo; echo "gh CLI not installed. Do it by hand:"
  echo "  git tag -a $TAG -m 'Forge $VER' && git push origin HEAD $TAG"
  echo "  then create a release for $TAG on GitHub and upload:"; printf '    %s\n' "$MAC" "$WIN"
fi
