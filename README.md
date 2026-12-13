# Forge

Electron + Monaco + xterm.js/node-pty. See PLAN.md for the roadmap.

## Setup (macOS / Windows)
Requires Node 22+ (`fnm use` reads .nvmrc). Windows also needs VS Build Tools (C++ workload) for node-pty.

    npm install
    node node_modules/electron/install.js   # only if Electron binary is missing
    npm run dev        # hot-reload dev
    npm run build && npm start   # production preview

## Status
- [x] Phase 0: Electron window, Monaco editor, terminal, folder explorer
- [x] Phase 1 (partial): tabs, save (Ctrl/Cmd+S), .txt/.md with sanitized live preview, multiple terminals, "Claude" button (runs `claude` in project root)
- [x] File watching: open files reload when changed on disk (e.g. by Claude); explorer Refresh button
- [x] Phase 2 (partial): LSP client with clangd (C/C++/Objective-C), csharp-ls (C#), rust-analyzer, TypeScript, Python, Swift, shell, TOML and CMake servers (see Language servers): diagnostics, completion, hover, go-to-definition (cross-file), references, signature help, format, rename; Problems panel
- [x] Window position/size/maximized restored (off-screen positions fall back safely); session restore (folder, open files, active tab, expanded folders, panel sizes); draggable splitters
- [x] Find in Files (Cmd/Ctrl+Shift+F; case + regex options; skips .git/node_modules/bin/obj)
- [x] Phase 3 (partial): auto-detected tasks (dotnet build/test/run/clean for .sln/.csproj; CMake configure/build/ctest; Cargo, npm scripts, SwiftPM, Make: see Build and run tasks) + custom tasks in `<project>/.ide/tasks.json` (`[{"label":"..","command":"..","cwd":"optional","group":"build"}]`); Output panel with clickable MSBuild/clang/gcc errors; Cmd/Ctrl+Shift+B runs the first build task; Stop button
- [x] Rider-style UI: unified title bar, rounded tool-window "islands", tool-window rails, pill tabs with close buttons, breadcrumbs + info in status bar
- [x] Dockable tool windows: drag a rail icon or dock tab to the left / right / bottom drop zones (layout, sizes and visibility persist); drag editor tabs to reorder
- [x] Solution Explorer: reads .sln / .slnx (solution folders, project counts) or loose .csproj files; each project shows Dependencies (framework, NuGet packages, project references) + its files (bin/obj hidden). Toggle Solution/Project (file) view with the swap button.
- [x] Settings (⌘/Ctrl+, or the gear): dark/light theme, editor font size, tab size, word wrap, minimap, line numbers, auto-save on focus loss
- [x] Outline window + Go to Symbol (⌘/Ctrl+Shift+O) from LSP document symbols
- [ ] Phase 2 remaining: Roslyn LS option, ripgrep-backed search for huge repos

## Language servers
Each language's server starts when the first file of that language opens, if it is installed (Electron: `src/main/lsp.ts`, Tauri: `src-tauri/src/rpc.rs`; the renderer maps languages to servers in `src/renderer/lsp.ts`). When one is missing, the status bar says how to install it. Servers are looked up on the login shell's PATH plus `~/.dotnet/tools` and `~/.cargo/bin`; never in the project folder, so opening a folder does not run programs from it.

| Language | Server (first one found is used) | Install |
|---|---|---|
| C, C++, Objective-C (.m/.mm) | `clangd` | macOS: Xcode CLT. Needs `compile_commands.json` in the project or build/ (CMake: -DCMAKE_EXPORT_COMPILE_COMMANDS=ON) |
| C# | `csharp-ls` | `dotnet tool install --global csharp-ls`. Open the folder containing the .sln/.csproj |
| Rust | `rust-analyzer` | `rustup component add rust-analyzer` (rustup's proxy is in ~/.cargo/bin even without the component; then it stops at once and the IDE says so) |
| TypeScript, JavaScript (.ts/.tsx/.js/.jsx/.mjs/.cjs) | `typescript-language-server --stdio`, then TypeScript 7's `tsc --lsp --stdio`, then `tsgo --lsp --stdio` | `npm install -g typescript`. TypeScript 7 has no tsserver.js, so typescript-language-server only works with TypeScript 5/6; when it fails to start, the next one is tried |
| Python | `pyright-langserver`, `basedpyright-langserver`, `pylsp`, `jedi-language-server` | `npm install -g pyright` |
| Swift | `sourcekit-lsp` | Xcode / Swift toolchain. Full cross-file results need a SwiftPM package; Xcode projects get single-file help |
| Shell (.sh/.bash/.zsh) | `bash-language-server start` | `npm install -g bash-language-server` |
| TOML | `taplo lsp stdio` | `brew install taplo` |
| CMake | `cmake-language-server` | `pip install cmake-language-server` |

- If a server is found but stops during `initialize`, the next installed one for that language is tried (`lspStart(key, cwd, from)` returns `next`).
- Pull diagnostics (LSP 3.17 `textDocument/diagnostic`) are supported as well as pushed ones; TypeScript 7 only does pull. The client asks again after edits and saves, and for every open file when the server reports cross-file dependencies or sends `workspace/diagnostic/refresh`. Pushed and pulled sets for a file are kept apart and shown together: rust-analyzer pulls its own analysis and pushes `cargo check` results.
- Until a TypeScript server is running, Monaco's built-in TypeScript service handles .ts/.js (open files only, JSX allowed, "cannot find module" errors hidden because it cannot see node_modules). It is switched off once the server is ready, so the two don't both answer.
- Syntax highlighting without a server: everything Monaco ships (Go, Java, Kotlin, Lua, Ruby, PHP, SQL, PowerShell, Dockerfile, YAML, INI, WGSL, …) plus grammars in `src/renderer/languages.ts` for TOML, GLSL, HLSL (incl. Unity .shader/.cginc), Metal, CMake and Makefiles. File types are mapped in `src/renderer/lang.ts`. Makefiles always indent with real tabs, whatever the "insert spaces" setting says.
- Verified by script against the Electron backend code: rust-analyzer (pushed and pulled diagnostics), pyright, bash-language-server, sourcekit-lsp, clangd on Objective-C, and TypeScript 7 (`tsc --lsp`, after typescript-language-server failed to start), each with diagnostics, hover and completion; the "installed but stops" path (rustup's proxy without the component) and "not installed" (taplo); the grammars by tokenizing samples in Electron. Not verified: the UI end to end with these servers, taplo, cmake-language-server, Windows (.cmd servers are started through a shell there).

## Build and run tasks
Detected from the project (plus `.ide/tasks.json`): dotnet (.sln/.csproj), CMake, and, at the top level or one folder down, Cargo (build/run/test/check/clippy; a workspace member is covered by its workspace), `package.json` scripts (run with pnpm, yarn or bun when their lock file is there, otherwise npm; npm's own lifecycle scripts and pre/post hooks are left out), Swift packages (`Package.swift`) and a top-level Makefile.
- [x] C# debugging via netcoredbg (DAP): gutter breakpoints (click or F9, saved per project), Debug button / F5 builds then launches, Debug tool window with call stack + expandable variables, resume/step over/into/out/pause/stop (F5, F10, F11, ⇧F11, ⇧F5), program output goes to the Output panel. Tested with real netcoredbg 3.2.0 on a console app (breakpoint, step, variables); output path is resolved via MSBuild so `Directory.Build.props` ArtifactsPath layouts work. Conditional breakpoints (right-click the gutter or editor), Watch panel (+ button / right-click → Add to Watch) and hover evaluation work while paused.
- [x] Test explorer: finds test projects (Microsoft.NET.Test.Sdk), discovers tests, runs all / class / single test via `dotnet test` (TRX results, failure messages)
- [x] Explorer right-click: new file/folder, rename, delete (to Trash), reveal, terminal here, copy path; project nodes: build/debug
- [x] C++ run: **CMake: Run** builds `build/` (configuring it first if it does not exist, keeping its build type otherwise) and starts the executable from its own folder, with its output in the Output panel; Stop ends it. With several `add_executable` targets it picks the one named like `project()`, then targets built by default, then `EXCLUDE_FROM_ALL` ones (Debug uses the same choice). Checked by script that this picks the game binary in a project with a server and dev tools; the button itself has not been clicked in a packaged build.
- [x] C++ debugging via lldb-dap (CMake projects: "CMake: Debug" configuration builds with `-DCMAKE_BUILD_TYPE=Debug` into its own `build-debug/` folder so `build/` keeps its build type, finds the `add_executable` binary there, same breakpoints/watch/step UI). macOS: `brew install lldb`. Source paths must match the DWARF paths (symlinked dirs like /tmp vs /private/tmp can prevent breakpoints from binding).
- [x] Claude window usage panel (wraps when narrow): real **Current session (5h)** and **Current week** percentages with reset times, the same numbers as `/usage`. Claude sessions started from the IDE run with `--settings` pointing the status line at a small hook that saves Claude Code's `rate_limits` to the app data folder (it forwards to your own status line command if you have one; no credentials are read). Values update after each Claude response and persist between launches. Also shows local token counts (today / this project / 7 days) from `~/.claude/projects`. Per-model weekly limits (e.g. the Fable bar in /usage) aren't included in what Claude Code reports to status lines.
- [ ] Not verified: Windows build/run (developed and tested on macOS only)

## Dev aids (env vars)
- `IDE_USER_DATA=<dir>` use a separate profile (so tests never touch your real saved state / a running instance)
- `IDE_SCREENSHOT=<png>` capture the window ~6s after load, then quit
- `IDE_EVAL=<js>` run JS in the page before the capture (result is printed as `IDE_EVAL_RESULT`)
- `FORGE_UPDATE_API=<url>` (debug builds of the Tauri shell only) the updater reads the list of releases from this address instead of GitHub; `file://` works, also for the package

## Installing the C# debugger (netcoredbg)
Download the build for your platform from https://github.com/Samsung/netcoredbg/releases (macOS arm64: `netcoredbg-osx-arm64.zip`)
and unzip it so the executable is at `custom-ide/.tools/netcoredbg/netcoredbg` (Windows: `netcoredbg.exe`).
It is also found on your PATH or in `~/.dotnet/tools`. Override with `IDE_DAP_NETCOREDBG=<path>`.

## Forge additions
- **Name and logo**: Forge; artwork in `build/icon.svg`, with `icon.png` / `icon.icns` generated from it (window and dock icon).
- **Start screen** with recent projects (filter, remove, missing-folder detection), Open Folder, Clone Repository. The project chip menu has recents and Close Project. Setting "On startup" chooses start screen or reopening the last project. Open tabs are remembered per project.
- **Back / Forward** toolbar buttons (also ⌘⌥← / ⌘⌥→, Ctrl+Alt+←/→, mouse back/forward buttons).
- **Git**: Git tool window (stage/unstage/discard, commit with amend, pull/push/fetch, history), status-bar branch menu (switch/create), gutter change marks, coloured files in the explorer, HEAD-vs-working diff viewer. Uses the `git` CLI; never prompts for credentials, so HTTPS/SSH auth must already work from a terminal.
- **Settings page** (⌘,): categories plus search; editor, files (auto save, format/trim/final newline on save), terminal, git, Claude, startup. Eight themes (Forge Dark/Light, Midnight, Dracula, Nord, Monokai, Solarized Dark/Light) and accent colour.
- **Window opacity** (Settings > Appearance, 30–100%) and **Blur behind window**: panel and window backgrounds become see-through; text, menus and dialogs stay solid. Panels sit on the window background, so each layer gets `1 - sqrt(1 - opacity)` and panels end up at exactly the chosen opacity (gaps a little clearer). macOS: the window is always created transparent (Tauri needs `macOSPrivateApi`); blur is the under-window material. Windows (Electron): see-through only with blur on (acrylic, Windows 11 22H2+), untested.
- Not verified: Windows.

## Several windows
Forge can have several projects open at once, one window each (**New Window** in the project menu, ⌥⌘N / Ctrl+Alt+N).
- Opening something from outside (command line, Finder "Open With", Unity opening a script) goes to the window whose project contains it. If no window has it, it opens in a new window, or in the current one when that is still on the start screen. A project is never open in two windows: choosing it again brings its window forward.
- A new window starts on the start screen when the last project is already open in another window.
- Windows share one profile. Recent projects, per-project tabs, settings and breakpoints are merged on save, and a window picks up settings changed in another when it gets focus. Layout and "last project" are whichever window saved last.
- **Tauri build**: all windows live in one process, so macOS shows one Dock icon with the windows stacked under it (`src-tauri/src/windows.rs`). Everything a window starts (terminals, language servers, debug adapters, tasks, watchers, searches) is tagged with the window's label, sends its events only to that window, and ends when the window closes. Only the first window's size and position are remembered; others open beside the window that made them. The Dock icon's menu has **New Window** too (`src-tauri/src/dock.rs` adds it to the app delegate, since Tauri has no Dock menu API; checked by scripting the Dock: the item is listed and opens a second window).
- **Electron build**: each window is its own process (`src/main/instances.ts`), so macOS shows one Dock icon per window (it also has New Window in the Dock menu). Windows register in `<profile>/instances/<pid>.json` and receive requests through `<pid>.inbox`, polled every 300 ms.
- Verified by script on macOS: two windows on two projects, a file routed to the window that owns it, saved state keeping both projects (both builds); in the Tauri build also that both windows are in one process and one window's terminal does not show up in the other. Not verified: how it looks in the Dock, a second launch handing its path to the running app in the Tauri build, that the other window comes to the front, settings sync on focus, Windows.

## Tauri build (lighter alternative to Electron)
The same UI runs in a Tauri shell with a Rust backend (`src-tauri/`). Both builds share `src/renderer`; the Electron main process (`src/main`) and the Rust backend implement the same API.
- `npm run package:tauri` builds `dist-tauri/Forge.app` (about 18 MB vs 348 MB for Electron). Needs Rust (`~/.cargo/bin`).
- `npm run tauri:dev` runs it with hot reload.
- `src/renderer/tauri-api.ts` is the bridge: it provides `window.api` on top of Rust commands, and matches LSP/DAP requests to responses (Rust only does process + framing in `rpc.rs`).
- Differences from Electron: uses the system web view (WebKit on macOS), Find in Files uses Rust regex syntax (no look-around or back-references), page zoom is ⌘+/⌘-/⌘0 handled by the app, window size/position is saved by a plugin (separate from the Electron build's), and the Claude usage hook calls the app binary itself instead of Node.
- Verified by script on macOS: start screen, open project, tree, editor, terminal, git status/gutter, task run (CMake build), clangd outline, lldb-dap handshake, search, bundled netcoredbg found, usage hook. Not verified: how the window chrome looks (no screenshot possible), C# debugging end to end, Windows.

## Unity debugging (attach to the editor)
Opening a Unity project (a folder with `ProjectSettings/ProjectVersion.txt`) replaces the dotnet build/run tasks with **Attach to Unity Editor**. F5 attaches to the editor that has the project open; Stop detaches and leaves Unity running.
- Adapter: DotRush's Mono debugger (`monodbg`, MIT). Download `DotRush.Bundle.DebuggerMono.zip` from https://github.com/JaneySprings/DotRush/releases and unzip it so `monodbg.dll` is at `~/Library/Application Support/custom-ide/tools/unity-debug/monodbg.dll` (or `custom-ide/.tools/unity-debug/`). It runs as `dotnet monodbg.dll`, so it needs the .NET 10 runtime. Override with `IDE_DAP_UNITY=<command>`.
- The editor is found through `Library/EditorInstance.json` (debugger port = 56000 + pid % 1000). Unity must be in Debug Mode; it prompts on first attach.
- Mono only: editor and Mono players. Attaching to players on devices and IL2CPP builds is not implemented.
- Verified: the Forge side against a stand-in adapter (attach, breakpoint sync, stop, stack, variables, detach). Not verified: the real adapter against Unity. `walcht/unity-dap` was tried against Unity 6000.6 and connects but cannot pause or stop at breakpoints.
- **Explorer search and Scripts filter**: the search box at the top of the Project window lists matching files by name (Enter opens the first, Esc clears). The **Scripts** toggle shows only source files and the folders that contain them; in a Unity project that means `.cs` files under `Assets`. Generated folders (`Library`, `Temp`, `obj`, `bin`, `node_modules`…) are never indexed.
- The toolbar **Stop** button also ends a debug session; for Unity it detaches and leaves the editor running.

## Windows package
`npm run package:win` builds `dist-win/Forge-win-x64.zip` (portable, x64) from macOS. It is the **Tauri build**, the same app as `dist-tauri/Forge.app`, cross-compiled with `cargo-xwin` (`scripts/package-win.sh`; the one-time setup is at the top of that script). The zip is about 52 MB (215 MB for the Electron one); `Forge.exe` itself is 12 MB.
- The zip holds `Forge.exe` (the web UI is inside it), `.tools` beside it, and `build/README-windows.md` as `README.md`. `.tools` has netcoredbg (C# debugging), the Unity debug adapter and a .NET 10 runtime for that adapter, so debugging needs no installs. Downloads are cached in `.cache/win`.
- Only the program is compiled (`tauri build --no-bundle`); the folder is put together by the script. Not signed, no installer, so no file associations. It uses the WebView2 runtime that Windows 11 ships with.
- Differences from macOS: the window keeps the normal Windows title bar with the toolbar under it, the terminal is PowerShell, and blur behind the window is acrylic.
- Windows-only code in `src-tauri/src`: terminals close when their shell exits (`term.rs`; the pseudo console has to be closed first), task and status-line commands reach `cmd` unquoted (`util.rs: shell`), and paths opened from outside lose the `\\?\` prefix (`util.rs: canon`).
- **Paste in terminals** (`src/renderer/term-paste.ts`, both builds, also pop-out terminals): on Windows Ctrl+V, Ctrl+Shift+V and Shift+Insert paste (xterm on its own sends Ctrl+V to the shell as a control character, so nothing was pasted). On every platform, copied files are pasted as their paths, and a copied picture is saved as a PNG in the temp folder (`forge-paste`, cleared of files older than a day) and pasted as that path, which is how Claude takes an image in a terminal. The clipboard is read natively (`src-tauri/src/clip.rs`; `clip:paths` in `src/main/index.ts`). Checked by script on macOS in both builds (text, a picture, a copied file); not run on Windows.
- `npm run package:win:electron` still builds the Electron version into `dist-win-electron/` (`build/README-windows-electron.md` ships with it).
- Never run on Windows: the build compiles and links, and the zip's contents were checked, but nothing in it has been started.

## Updates and releases (Tauri build)
Forge updates itself from the releases at https://github.com/JosephWhi98/ForgeIDE/releases, the same way CC-1 does.
- **Check**: a few seconds after launch Forge asks GitHub for the newest release (pre-releases count) and compares it with its own version. When there is a newer one the status bar shows **Update x.y.z** and the gear gets a dot; both lead to **Settings > Updates**. The answer is kept for an hour. **Check for updates** on that page switches the automatic check off; **Check now** still works.
- **Update now** downloads the package for this system, checks it against the SHA-256 GitHub publishes for the file and unpacks it into `update` in the profile folder. Forge then quits, and a script waits for it to exit, swaps the app (macOS: the `.app` bundle; Windows: the files in the Forge folder) and starts it again. If the swap fails the old copy is put back. With unsaved edits in the window it asks before restarting; other windows are not checked, and terminals and Claude sessions end.
- **Release page** opens the release in the browser for a manual download. It is the only choice when Forge is in a folder it cannot change, is a development build, or the release has no package for the system (Intel Macs, for now).
- Code: `src-tauri/src/update.rs` (check, download, verify, unpack; HTTP is the system `curl`, unpacking is `ditto` / `tar`), `update.sh` and `update.cmd` beside it (the swap), `src/renderer/update.ts` (state and the install flow) and the Updates page in `settings-ui.ts`. The Electron build has no updater and no Updates page.
- **Publishing**: the version lives in `package.json` (the Tauri config reads it from there). Raise it, add a `## <version>` section to `CHANGELOG.md`, commit, then run `npm run release`. That builds both packages, tags `v<version>`, pushes, and creates the GitHub release with `Forge-<version>-mac-arm64.zip`, `Forge-<version>-win-x64.zip` and the changelog section as its notes (a pre-release while the version is 0.x). It needs the `gh` CLI. The updater picks the package by the end of its file name, so those names have to stay.
- Verified by script on macOS against a made-up release (`FORGE_UPDATE_API`): the check, the Updates page, download and swap, a wrong checksum being refused, the unsaved-edits prompt, and the answer from GitHub while the repository has no release. Not verified: a download from a real GitHub release (none is published yet), and anything on Windows; `update.cmd` is CC-1's with the names changed, and the Windows code compiles.

## Omarchy interface style
Settings > Appearance > Interface style: **Omarchy** (default) or **Forge**. Omarchy mode is a CSS layer at the end of `style.css` keyed on `:root[data-ui="omarchy"]`: monospace UI text, square corners, 2px tile borders with the accent colour on the focused panel, underlined tabs. Themes added from Omarchy's set: Tokyo Night (default), Catppuccin, Catppuccin Latte, Gruvbox, Everforest, Kanagawa, Rosé Pine, Matte Black (approximate palette). Profiles saved before this existed are switched to Omarchy + Tokyo Night once on load.

## Split docks
Each dock group (left, right, bottom) has two panes (`left`/`left2`, …), so two tool windows can be visible in one group: left and right split top/bottom, bottom splits left/right. Drag a tab onto one of the six drop zones to move that one window (e.g. two terminals side by side); drag a rail icon to move every window of that kind. The divider between the panes is draggable; pane shares are saved in `layout.ratio`. A second pane only appears while it holds a window. Per-window placement of multi-instance windows (terminals, Claude) is not saved across restarts.

## Floating tool windows
Any tool window can float above the editor in its own frame (`src/renderer/dock.ts`, frames are `.float-win`).
- **Float it**: the float button in a dock's header floats the active window, or drag a tab (one window) or rail icon (every window of that kind) onto the **Float** zone in the middle of the screen; the frame appears under the cursor.
- **Move / resize**: drag the frame's title bar; drag any edge or corner. Frames stay below the title bar and keep at least part of their header on screen; clicking a frame brings it to the front.
- **Dock it again**: the dock button or double-clicking the title bar returns it to the dock it came from. While moving a frame, small targets appear at the left, right and bottom edges; letting go on one docks it there.
- **Hide / show**: the minus button hides the frame; its rail icon (which stays on the side it was docked on) shows it again, or hides it when it is already the frontmost frame.
- Saved in `layout`: which kinds float (`dockOfKind: "float"`), the dock each returns to (`home`), and each kind's last frame position, size and visibility (`float`). A second floating window of the same kind (e.g. a second terminal) opens offset from the first.
- Frames use the solid card colour even with window opacity turned down, so code underneath doesn't show through. They are hidden on the start screen.
- Verified by script on macOS in the Electron build: floating via the header button and the Float zone, moving, resizing, docking targets, hide/show from the rail, Dock button, restore after restart, a floating terminal sized to its frame and on top of the editor. Not verified: how it looks (the window capture returned a stale frame), the Tauri build, Windows.


## Pop-out windows (Tauri build)
A terminal, Claude window or file can move out of the project window into its own OS window, e.g. on another monitor.
- **Terminal / Claude**: the pop-out button in its header (also in a floating frame). The shell keeps running; the pop-out shows the recent output (the last 256 KB, kept by `src-tauri/src/term.rs`) and takes the output over (`term_attach`). Closing the window (or ⌘W / Ctrl+W) puts the terminal back where it was in the project window, with what happened meanwhile. If the shell exits, the pop-out closes.
- **File**: right-click its tab > **Open in New Window**. The tab leaves the project window, including unsaved edits. The pop-out edits and saves the file itself (⌘S, auto save, trim whitespace and final newline settings), reloads it when it changes on disk, and sends its text to the project window as you type. Closing it brings the tab back as it was (unsaved edits, cursor and scroll position). Opening that file from the project window (tree, search, Problems…) brings its pop-out forward instead.
- Not in pop-outs yet: language-server features (completion, errors, hover, go to definition, format on save), breakpoints, git change marks, local AI suggestions, and the Claude usage bar.
- A pop-out belongs to its project window: it closes when that window closes or switches project (unsaved edits are dropped, as for tabs), and a popped-out file is kept in the project's saved tabs. Theme and editor settings are read when the pop-out opens and again whenever it gets focus.
- How: `src-tauri/src/popout.rs` opens `popout.html` (`src/renderer/popout.ts`) and relays messages between it and its project window. Closing a pop-out first asks the page to send its final state (it is closed anyway after 1.5 s). Pop-outs are never treated as project windows (paths opened from outside, New Window placement).
- Electron build: not available (the menu item and button are not shown).
- Verified by script on macOS in the Tauri build: terminal output going to the pop-out and not the project window, earlier output replayed, the terminal coming back with output from while it was away and still live, shell exit closing the pop-out; a file with unsaved edits moving out and back with edits from both windows, opening it from the tree while popped out, saving from the pop-out, a project switch closing the pop-out and keeping the file in the session. Not verified: how the window looks, closing the project window with pop-outs open, two monitors, Windows.

## IntelliSense additions
`src/renderer/lsp.ts` now uses much more of what the language servers (csharp-ls, clangd) already offer:
- **Quick fixes and refactorings** (lightbulb, Cmd/Ctrl+.): add `using`, generate type/method, etc. Edits to files that are not open are written to disk directly. csharp-ls returns actions without edits and needs `codeAction/resolve` even though it does not advertise it.
- **Completion**: documentation and overload count for the highlighted item (`completionItem/resolve`), commit characters, deprecated strike-through, recently used items first.
- **Semantic colouring** (types, methods, parameters, constants): theme rules in `themes.ts`. Setting: Code > Colour code by meaning.
- **Inline hints** and **reference counts** (code lens): off by default, Settings > Code.
- Go to implementation / type definition, highlight all uses of the symbol under the cursor, server-driven folding, format selection, format while typing.
- **C# snippets** (`prop`, `ctor`, `foreach`, `try`, …) and, in files that use UnityEngine, **Unity message methods** (`Update`, `OnTriggerEnter`, …) and Unity snippets (`log`, `sf`, `coroutine`, `mono`): `src/renderer/snippets.ts`.
- Verified against csharp-ls 0.28 in the Electron build: quick fix list, add-using applied, completion docs, snippets, inlay hints, semantic colours. Not verified: clangd quick fixes (they go through `workspace/applyEdit`), code lens display, the Tauri build, a Unity project.

## Missing references and the editor menu
- `checkCSharpRefs` in `src/renderer/lsp.ts` reads the root `.csproj` files and checks that their `HintPath` folders exist. If not (typically a Unity project whose editor version is not installed), C# diagnostics are dropped and one warning in Problems explains why. Re-checked when a `.csproj` changes.
- `#editor-card` no longer clips its contents, so Monaco's right-click menu can overlap neighbouring panels.
- App icon: drawn by `scripts/make-icon.swift`; `scripts/make-icon.sh` regenerates `build/icon.{png,icns}` and `src-tauri/icons`. In-app logo: `build/icon.svg` / `src/renderer/logo.ts`.

## Headroom (optional)
Settings > Claude > **Run Claude through Headroom** (off by default) starts Claude windows with `headroom wrap claude` instead of `claude`, so requests go through [Headroom](https://github.com/chopratejas/headroom)'s local proxy. The tab is then titled "Claude · Headroom" and the usage hook still applies (`--settings` is passed through).
- The executable is looked up on PATH, then in `~/headroom-env/bin`, `~/.headroom/bin` and `~/.local/bin`; **Headroom executable** in the same settings group overrides this. If it is not found, Claude starts normally and the status bar says so.
- With the setting on, a gauge button next to the Claude button opens the Headroom dashboard in the browser. It asks `headroom dashboard --no-open` for the address, so it follows whichever port the running proxy uses, and reports in the status bar when no proxy is running.
- Code: `src/main/headroom.ts` (Electron) and `src-tauri/src/headroom.rs` (Tauri).
- Verified on macOS in the Electron build: detection, Claude starting through the wrapper, the dashboard button. Not verified: the Tauri build beyond compiling, Windows.

## New Project
**New Project…** on the start screen, in the project chip menu, or ⌘⇧N / Ctrl+Shift+N. The dialog asks for a name, a location and a template, creates the folder, optionally runs `git init` (with a `.gitignore`), then opens the project and its main file.
- Templates: Empty (README), C# console app and C# class library (`dotnet new`, so the target framework matches the installed SDK), C++ app (CMake, C++20, `compile_commands.json` exported for clangd).
- The location defaults to where the last project was created, otherwise the folder containing the most recent project. Location, template and the Git choice are remembered.
- Code: `src/renderer/new-project.ts` (templates are the `TEMPLATES` list). It only uses the existing bridge (`mkdir`, `writeFile`, `taskRun`, `gitInit`), so there is no backend code for it in either shell.
- Verified on macOS in the Electron build: all four templates, validation, the already-exists check, remembered location. Not verified: the Tauri build, Windows.

## Local AI code completion (Ollama)
Grey inline suggestions as you type, from a model running on this machine. Tab accepts, Esc dismisses. Settings > **Local AI**: on/off, model (default `qwen2.5-coder:1.5b`), Ollama address (default `http://localhost:11434`).
- Setup: install [Ollama](https://ollama.com), then `ollama pull qwen2.5-coder:1.5b`. The model must list the `insert` capability in `ollama show <model>` (fill-in-the-middle); general chat models such as `qwen3` do not.
- At the end of a line it suggests the rest of that line; on a blank line it suggests up to a few lines. It does not suggest in the middle of a line or in plain-text files.
- Code: `src/renderer/ai-complete.ts`, a Monaco inline-completions provider that calls Ollama's `/api/generate` with `prompt` + `suffix` straight from the page, so a request is cancelled as soon as you type again. The Content-Security-Policy in `index.html` allows connections to localhost only, and the address setting is limited to localhost / 127.0.0.1.
- **Comments**: after `//` or `#` it writes the rest of that comment line, and is sent more of the code below (2,400 characters instead of 800) since that is what the comment describes. After `///`, `/**` or a ` * ` line it writes the whole documentation comment (summary, parameters, return value) and stops where the comment ends.
- **Write Documentation Comment (Local AI)**: right-click menu or ⌘⌥D / Ctrl+Alt+D with the cursor on a declaration. Starts a doc comment above it in the language's style (`///` for C#/C++/Rust, a `/** … */` block for TypeScript/JavaScript/Java, `#` for Python) and shows the suggestion; Tab accepts.
- If Ollama is not running or the model is missing, the status bar says so once and requests pause for 30 seconds.
- Speed on an M1 with 16 GB: about 22 tokens/s, so roughly 1 s for a line and 4–5 s for a block.
- Verified on macOS with qwen2.5-coder:1.5b: line, block and comment suggestions and the documentation action (C#, TypeScript) in the Electron build; line and block suggestions in the Tauri build. Not verified: Windows.

## Local AI actions (commit messages, explanations, edits)
Three actions that ask a second, instruction-following Ollama model. Settings > **Local AI**: "Commit messages, explanations and edits" (on/off) and "Model for these actions" (default `qwen2.5-coder:3b`; `ollama pull qwen2.5-coder:3b`). Completion keeps its own, smaller model.
- **Write commit message**: the sparkle button beside Commit in the Git window writes the message from what is staged, streaming into the box (the same button stops it). It asks before replacing a message you typed. The summary of changed files is sent in full; the patch is cut to 6,000 characters shared between the files, and lock files, `.meta`, `.map` and minified files are named but not shown.
- **Explain with Local AI**: right-click an entry in Problems, a line in Output (or a selection there, for linker errors and stack traces), or a failed test in the test explorer; in the editor, right-click a line that has an error or warning > "Explain Problem with Local AI" (the item is not offered on other lines). A selection in Output only counts if it was made before the right-click, since the click itself selects the word under the pointer. In new profiles the Local AI window opens in the second bottom pane, beside Output and Problems; drag its tab to move it. The answer (cause, then fix) appears in the **Local AI** tool window; its heading jumps to the line. For an error with a file and line, 14 lines before and 8 after are sent along; for a failed test, the code at the first stack frame inside the project.
- **Edit Selection with Local AI…**: ⌘⌥K / Ctrl+Alt+K or the editor's right-click menu. Type what should change; the rewrite streams into a diff beside the original. The right-hand side can be edited; Accept (⌘Enter / Ctrl+Enter) replaces the selection as one undo step, Esc discards. Works on whole lines (the cursor's line when nothing is selected) and stops at 4,000 characters, about 100 lines.
- Code: `src/renderer/ai-chat.ts` (one streamed `/api/chat` request, 8,192-token context; completion asks for the same size so that Ollama does not reload the model when both use the same one) and `src/renderer/ai-assist.ts` (prompts, the tool window, the edit dialog). The only backend addition is `gitDiffStaged` (`src/main/git.ts`, `src-tauri/src/git.rs`).
- Speed on an M1 with 16 GB, model already loaded: commit message 2–3 s for a small change and about 12 s at the size limit, explanation 3–9 s, a ten-line edit 6–7 s. The first request after a while adds a few seconds to load the model.
- **Models that reason first** (those Ollama lists with the `thinking` capability, such as `qwen3:4b`): the reasoning is requested separately from the answer and given 1,500 extra tokens, and the window, dialog and status bar say "Thinking…" meanwhile. Without this such a model spends the whole reply limit reasoning and returns nothing. Measured with `qwen3:4b` on the same M1: explanations 18–55 s and correct on the cases tried, a four-line edit 42 s, and the commit message ran out of budget after 91 s (reported as an error, not silence). Its reasoning could not be switched off (`think: false` and `/no_think` were both tried).
- The 3b model is often right about compiler errors but not reliable: in testing it misread "skip items whose qty is 0" as "throw when qty is 0", and for a failing test it pointed at the right area without spotting the faulty line. Read the diff before accepting. A larger model can be set in Settings; none was tried.
- Verified on macOS with qwen2.5-coder:3b: commit message (small and large diff, stop, replace prompt), Explain from Output, the editor, a clangd entry in Problems and a failed xunit test, edit with accept and undo, and the off switch, in the Electron build; commit message, Explain from Output and edit in the Tauri build, where the right-click menus (Output, Problems, editor) were also checked with real mouse events, including Control-click. Not verified: Windows, C# entries in Problems (csharp-ls was not installed on the test machine).
