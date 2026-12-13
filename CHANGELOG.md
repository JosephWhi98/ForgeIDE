# Changelog

## 0.2.0 (pre-release)
- More languages: Rust, TypeScript/JavaScript (incl. TypeScript 7's own language server), Python, Swift, Objective-C, shell, TOML and CMake get language servers when installed; the status bar says how to install a missing one
- Syntax highlighting for TOML, GLSL, HLSL, Metal, CMake and Makefiles, and many more file types mapped to Monaco's languages (.tsx, .mm, .zsh, .ps1, .plist, .vcxproj…), with file badges and status-bar names
- Build tasks for Cargo, npm/pnpm/yarn/bun scripts, Swift packages and Makefiles
- Pull diagnostics, for servers that only report errors when asked
- Fix: after opening another folder in the same window, completion, hover and other language features kept asking the stopped server

## 0.1.1 (pre-release)
- New Aurora theme: blue-green blacks, an aurora-green accent, violet keywords and ice-cyan types (Settings > Appearance)

## 0.1.0 (pre-release)
- First release: Forge for macOS (Apple silicon) and Windows x64, the Tauri build
- Update check against GitHub releases: the status bar shows the new version and the Settings button gets a dot (switch off in Settings > Updates)
- Update now: one-click in-app update on Mac and Windows. Downloads the release, checks its SHA-256, swaps the app and relaunches (with rollback). The release page is still there for a manual download
