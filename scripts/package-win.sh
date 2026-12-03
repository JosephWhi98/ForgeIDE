#!/bin/bash
# Builds the Tauri version of Forge for Windows x64 (dist-win/Forge-win-x64.zip, portable) from macOS.
# Same app as dist-tauri/Forge.app; the Electron version is scripts/package-win-electron.sh.
# Bundles netcoredbg (C# debugging), the Unity debug adapter (DotRush monodbg) and a .NET runtime to run that adapter.
#
# One-time setup:
#   rustup target add x86_64-pc-windows-msvc && rustup component add llvm-tools
#   cargo install --locked cargo-xwin
# cargo-xwin downloads Microsoft's C runtime and Windows SDK libraries on first use (into ~/Library/Caches/cargo-xwin),
# which means accepting their license: https://go.microsoft.com/fwlink/?LinkId=2086102
set -e
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
TARGET=x86_64-pc-windows-msvc
command -v cargo-xwin >/dev/null || { echo "cargo-xwin is missing; see the setup lines at the top of $0"; exit 1; }
rustup target list --installed | grep -qx "$TARGET" || { echo "Rust target $TARGET is missing; see the setup lines at the top of $0"; exit 1; }

NETCOREDBG_URL="https://github.com/Samsung/netcoredbg/releases/download/3.2.0-1092/netcoredbg-win64.zip"
MONODBG_URL="https://github.com/JaneySprings/DotRush/releases/download/2026.11/DotRush.Bundle.DebuggerMono.zip"
DOTNET_URL="https://aka.ms/dotnet/10.0/dotnet-runtime-win-x64.zip"
CACHE=.cache/win; mkdir -p "$CACHE"
fetch() { [ -s "$CACHE/$2" ] || { echo "Downloading $2"; curl -fsSL -o "$CACHE/$2.part" "$1" && mv "$CACHE/$2.part" "$CACHE/$2"; }; }
fetch "$NETCOREDBG_URL" netcoredbg-3.2.0-1092.zip
fetch "$MONODBG_URL" monodbg.zip
fetch "$DOTNET_URL" dotnet-runtime.zip

# Only the program is built here (no installer); the portable folder is put together below.
npx tauri build --runner cargo-xwin --target "$TARGET" --no-bundle

OUT=dist-win/Forge
rm -rf dist-win && mkdir -p "$OUT"
cp "src-tauri/target/$TARGET/release/forge.exe" "$OUT/Forge.exe"
# Tools are looked up in .tools beside the program (util.rs: tools_dirs).
T="$OUT/.tools"
mkdir -p "$T/unity-debug" "$T/dotnet"
unzip -q "$CACHE/netcoredbg-3.2.0-1092.zip" -d "$T"   # the zip holds a netcoredbg folder
unzip -q "$CACHE/monodbg.zip" -d "$T/unity-debug"
unzip -q "$CACHE/dotnet-runtime.zip" -d "$T/dotnet"
for f in netcoredbg/netcoredbg.exe unity-debug/monodbg.dll dotnet/dotnet.exe; do [ -f "$T/$f" ] || { echo "Missing $T/$f"; exit 1; }; done
cp build/README-windows.md "$OUT/README.md"
(cd dist-win && zip -qr Forge-win-x64.zip Forge)
echo "Built dist-win/Forge-win-x64.zip ($(du -sh dist-win/Forge-win-x64.zip | cut -f1))"
