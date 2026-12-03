# Custom IDE: Plan

A Visual Studio / Rider-style IDE for C#, C++ and general development, with .txt/.md support and an integrated terminal running Claude Code in the project.

## 1. Feasibility

Yes. Language intelligence, debugging and terminal emulation are all available as open-source components. The work is integration and UX, not building a compiler or editor core. Building an IDE with full Rider-level refactoring depth from scratch is not realistic for a small team; the plan below targets "VS Code+ / light Rider" quality.

## 2. Approach options

| Option | Effort | Pros | Cons |
|---|---|---|---|
| **A. Electron + Monaco + LSP/DAP (recommended)** | Medium | Fast to build; Monaco is VS Code's editor; xterm.js + node-pty is the proven terminal stack; huge ecosystem | Electron memory use; you build the workbench (file tree, tabs, panels) yourself |
| B. Fork VS Code (Code-OSS) | Low to start, high to maintain | Everything exists already; extensions work | Merge burden every release; the Microsoft C# Dev Kit and C/C++ extensions are licensed for Microsoft builds only, so use open alternatives (clangd, csharp-ls/Roslyn LS, netcoredbg) |
| C. Tauri + Monaco | Medium | Smaller footprint | Rust backend; PTY and LSP plumbing is more work |
| D. Native (Avalonia/AvaloniaEdit or Qt) | Very high | Best performance and native feel | Terminal, LSP client and docking all built or glued by hand |

**Recommendation: Option A.** If the goal is mostly "VS Code that is mine, with Claude baked in", Option B gets there fastest. Decide before Phase 1.

## 3. Component map

| Feature | Component |
|---|---|
| Editor (syntax, folding, minimap, multi-cursor) | Monaco Editor |
| C# intelligence | Roslyn Language Server (`Microsoft.CodeAnalysis.LanguageServer`) or `csharp-ls`; OmniSharp as fallback |
| C++ intelligence | `clangd` (needs `compile_commands.json` from CMake/Ninja) |
| Other languages | Any LSP server, configured per language |
| Debugging C# | `netcoredbg` via DAP |
| Debugging C++ | `lldb-dap` (macOS) / `gdb` DAP |
| Build/run | `dotnet` CLI, CMake, MSBuild, user-defined tasks |
| .txt / .md | Monaco plain text + Markdown mode; live preview pane (markdown-it) |
| Terminal | xterm.js + node-pty, cwd = project root, multiple tabs |
| Claude integration | Terminal profile that launches `claude` in the project root; later, deeper hooks (section 5) |
| Project/solution model | Open folder first; parse `.sln`/`.csproj`/`CMakeLists.txt` for the tree and build targets |
| Search | ripgrep for find-in-files; LSP for symbols/references |
| Source control | libgit2 / `git` CLI: status, diff, commit, blame |
| Settings/keymaps | JSON settings; selectable VS / Rider / VS Code keymaps |
| Packaging | electron-builder (macOS dmg, Windows, Linux) |

## 4. Phases

**Phase 0: Decisions & spike (1 week)**
- Confirm approach (A vs B), target OS (macOS first?), name.
- Spike: Electron window with Monaco, an xterm.js terminal running `claude`, one LSP (clangd).

**Phase 1: Core shell (2–3 weeks)**
- Workbench layout: file explorer, tabbed editors, bottom panel, status bar, command palette.
- Open folder, open/save files, .txt and .md (with preview).
- Integrated terminal(s) in project root; "Open Claude" button/shortcut.
- Settings, themes (dark/light), session restore.

**Phase 2: Language support (3–4 weeks)**
- Generic LSP client: diagnostics, completion, hover, go-to-definition, references, rename, formatting.
- C# via Roslyn LS; C++ via clangd; auto-detect/install of servers.
- Problems panel, symbol outline, go-to-symbol, find-in-files.

**Phase 3: Build & debug (3–4 weeks)**
- Task runner for dotnet/CMake; build output panel with clickable errors.
- DAP client: breakpoints, step, call stack, variables, watch, debug console.
- Launch configurations; test discovery/run for `dotnet test` and CTest.

**Phase 4: IDE-grade polish (ongoing)**
- Solution explorer for `.sln`/`.csproj`/CMake targets, NuGet panel.
- Git UI (diff, staging, blame), code lens, inline hints.
- Refactorings exposed by LSP code actions; keymap presets (VS, Rider).
- Extension API (optional, later).

**Phase 5: Packaging (1–2 weeks)**
- Signed/notarized builds, auto-update, crash reporting, docs.

Rough total for a usable v1 (Phases 0–3): 2.5–3 months for one full-time developer.

## 5. Claude integration

1. **MVP:** terminal tab pre-configured to run `claude` in the project root; keyboard shortcut to open it.
2. **Context bridge:** right-click "Send selection/file to Claude" which pastes a path or `@file` reference into the terminal.
3. **Diff awareness:** watch the file system so files Claude edits reload in the editor, with a diff view of changes.
4. **IDE hooks:** expose the current file, selection and diagnostics to Claude Code through an MCP server the IDE hosts. This is how the official VS Code/JetBrains integrations work.
5. **Optional:** Claude Agent SDK panel for a chat UI alongside the terminal.

## 6. Risks

- **Licensing:** Microsoft's C# Dev Kit, Pylance and the C/C++ extension can't be redistributed in a custom IDE. Stick to Roslyn LS (MIT), clangd (Apache 2) and netcoredbg (MIT). Check each license before shipping.
- **Debugger quality:** C++ debugging on macOS via lldb-dap is workable but less polished than Visual Studio's.
- **Refactoring depth:** Rider-level refactors are proprietary; LSP code actions cover maybe 70%.
- **C++ build systems:** clangd needs a compilation database; CMake is straightforward, arbitrary Makefiles less so.
- **Maintenance:** language servers and Electron need ongoing updates.

## 7. Suggested next steps

1. Pick approach (A vs B) and target platforms.
2. Create the repo and scaffold (Electron + Vite + TypeScript + Monaco).
3. Build the Phase 0 spike to validate the terminal + clangd + Monaco stack.
4. Revisit the schedule once the spike shows how much integration friction there is.

## 8. Open questions

- Primary OS (macOS, Windows, or both)?
- Is the aim a product to distribute, or a personal tool? This changes the licensing and polish bar.
- Must it open `.sln` solutions with full MSBuild semantics from day one, or is folder-based enough for v1?
- Is Unreal/Unity/game-engine support a goal? That affects C++/C# tooling needs.

## 9. Progress
Decision: Option A (Electron + Monaco), macOS + Windows. Scaffold and Phase 0 complete; see README.md for current status.
