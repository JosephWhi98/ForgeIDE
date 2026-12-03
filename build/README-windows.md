# Forge for Windows

A portable build: there is no installer. Everything needed to debug Unity and .NET apps is inside this folder.

Needs Windows 10 (version 1809 or later) or Windows 11, 64-bit, and the Microsoft Edge WebView2 Runtime. Windows 11 has it built in and most Windows 10 PCs have it too; if Forge does not start, install the "Evergreen" runtime from https://developer.microsoft.com/microsoft-edge/webview2/.

## Start
1. Unzip the whole folder somewhere you can write to, for example `C:\Tools\Forge`. Do not run it from inside the zip.
2. Run `Forge.exe`.
3. The first time, Windows SmartScreen may say "Windows protected your PC" because the app is not signed. Choose **More info > Run anyway**.

To open a project: **Open Folder** on the start screen, or drag a folder, `.sln` or `.slnx` file onto `Forge.exe`.

## Unity debugging (nothing to install)
The Unity debugger and the .NET runtime it needs are bundled in the `.tools` folder next to `Forge.exe`. Keep that folder beside the program.

1. Open your Unity project in Unity.
2. Open the same project folder (the one containing `Assets` and `ProjectSettings`) in Forge.
3. Click in the gutter next to a line to set a breakpoint.
4. Press **F5** (or the bug button). The run box at the top shows **Attach to Unity Editor**.
5. The first time, Unity asks about Debug Mode. Choose **Enable debugging for this session**.
6. Enter Play mode. Forge stops at the breakpoint: F10 step over, F11 step into, Shift+F11 step out, F5 continue.
7. The red **Stop** button (or Shift+F5) disconnects and leaves Unity running.

Limits: this attaches to the Unity editor only. Players on devices and IL2CPP builds are not supported.

## Optional setup
None of these are needed for debugging.

| For | Install | Then |
| --- | --- | --- |
| C# code completion, go to definition, errors | [.NET SDK](https://dotnet.microsoft.com/download) | Run `dotnet tool install --global csharp-ls`, then restart Forge |
| Up-to-date completion in Unity projects | Visual Studio or Rider package in Unity (Window > Package Manager) | In Unity: Edit > Preferences > External Tools > Regenerate project files |
| Git window | [Git for Windows](https://git-scm.com/download/win) | Restart Forge |
| Claude button | [Claude Code](https://claude.com/claude-code) | Make sure `claude` runs in a new terminal |
| C++ completion and debugging | [LLVM](https://github.com/llvm/llvm-project/releases) (clangd, lldb-dap) | Add LLVM's `bin` folder to PATH |
| Building and debugging ordinary .NET apps (not Unity) | [.NET SDK](https://dotnet.microsoft.com/download) | The debugger itself (netcoredbg) is bundled in `.tools\netcoredbg` |

## Good to know
- Settings: the gear button, or Ctrl+, .
- Updates: when a newer version is out, **Update x.y.z** appears in the status bar. Settings > Updates > **Update now** downloads it, replaces the files in this folder and restarts Forge. The folder must be one Forge can write to (not `Program Files`).
- The **Scripts** button above the file tree shows only your `.cs` files under `Assets`. The box next to it searches files by name.
- Your settings and recent projects are stored in `%APPDATA%\custom-ide`. Deleting the Forge folder does not remove them.
- A terminal, Claude window or file can be moved into its own window: the pop-out button in a terminal's header, or right-click a file tab > **Open in New Window**. Closing that window puts it back.
- Paste into a terminal or Claude window with Ctrl+V (also Ctrl+Shift+V or Shift+Insert). Copied files are pasted as their paths. A copied picture, such as a screenshot, is saved as a PNG in your temp folder (`forge-paste`) and pasted as that file's path, which Claude reads as an image.
- To make Forge the editor Unity opens scripts in: Edit > Preferences > External Tools > External Script Editor > Browse, and pick `Forge.exe`. Unity will then open the file in Forge, but not at a specific line.

## If attaching fails
- "Could not find a running Unity editor": Unity must have this exact project open. Forge looks for `Library\EditorInstance.json` in the project folder.
- It attaches but never stops: check Unity is in Debug Mode (the bug icon in the bottom-right corner of the Unity window).
- The Output panel in Forge shows what the debugger reported. The debugger also writes logs to `.tools\unity-debug\logs`.
