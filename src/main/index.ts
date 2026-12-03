import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, shell } from 'electron'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { fileURLToPath } from 'url'
import { execFileSync } from 'child_process'
import { promises as fs } from 'fs'
import * as pty from 'node-pty'
import { watch, FSWatcher, readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, statSync } from 'fs'
import { registerLsp } from './lsp'
import { registerSearch } from './search'
import { registerTasks } from './tasks'
import { registerSolution } from './solution'
import { registerDap } from './dap'
import { registerTests } from './tests'
import { registerUsage, claudeCommand } from './usage'
import { registerHeadroom } from './headroom'
import { registerGit } from './git'
import { registerTreeWatch } from './treewatch'
import * as instances from './instances'

const terminals = new Map<number, pty.IPty>()
let nextTermId = 1
let win: BrowserWindow | null = null
// Safe send: the window/webContents may already be destroyed during shutdown.
const send = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args)
}

// Paths the app was asked to open: command-line arguments, or Finder "Open With" / dropping on the dock icon.
// They queue until the page asks for them; after that they are delivered as they arrive.
const launchPaths: string[] = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && a !== '.' && existsSync(a)).map((a) => resolve(a))
let pageReady = false
const focusWin = (): void => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); app.focus({ steal: true }) } }
const deliverPath = (path: string): void => {
  if (pageReady && win && !win.isDestroyed()) { send('open:path', path); focusWin() }
  else launchPaths.push(path)
}
app.on('open-file', (e, path) => { e.preventDefault(); deliverPath(path) })
ipcMain.handle('launch:paths', () => { pageReady = true; return launchPaths.splice(0) })

// Dev aid: IDE_USER_DATA=<dir> runs with a separate profile so test runs never touch the real saved state.
// The app is named Forge now, but keep the original profile folder so saved sessions and settings carry over.
app.setPath('userData', process.env.IDE_USER_DATA || join(app.getPath('appData'), 'custom-ide'))

// Several windows can run at once (one process each, see instances.ts). Something that belongs to a project another
// window has open (e.g. Unity opening a script) goes to that window; anything else opens here, in a new one.
{
  const asked = launchPaths.splice(0).map(instances.real)
  for (const p of asked) {
    const pid = instances.owner(p)
    if (pid) instances.send(pid, { open: p }); else launchPaths.push(p)
  }
  if (asked.length && !launchPaths.length) app.exit(0)
  const first = launchPaths[0]
  instances.setRoot(first && statSync(first, { throwIfNoEntry: false })?.isDirectory() ? first : null)
  instances.listen(deliverPath, focusWin)
}
ipcMain.on('instance:setProject', (_e, root: string | null) => instances.setRoot(root || null))
ipcMain.handle('instance:openElsewhere', (_e, path: string, focus: boolean) => {
  const pid = instances.owner(path)
  if (pid && focus) instances.send(pid, { open: instances.real(path) })
  return !!pid
})
ipcMain.on('instance:newWindow', (_e, path?: string | null) => instances.newWindow(path))

// A .app launched from Finder gets a minimal PATH; take the one from the user's login shell so dotnet, git, clangd, lldb and claude are found.
if (app.isPackaged && process.platform === 'darwin') {
  try {
    const p = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "__P__%s__P__" "$PATH"'], { timeout: 4000, encoding: 'utf8' })
    const m = /__P__(.*)__P__/s.exec(p)
    if (m?.[1]) process.env.PATH = m[1]
  } catch { process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].join(':') }
}

// ---------- persisted state (window bounds + renderer session) ----------
type State = { window?: { x?: number; y?: number; width: number; height: number; maximized?: boolean; fullscreen?: boolean }; session?: Record<string, unknown> }
// Other Forge windows (separate processes) write this file too, so it is read again before every use and each
// save only replaces what this window changed.
let state: State = {}
let sessionPatch: Record<string, unknown> = {}
let windowDirty = false
const stateFile = () => join(app.getPath('userData'), 'state.json')
function loadState(): void {
  try { state = JSON.parse(readFileSync(stateFile(), 'utf8')) } catch { state = {} }
}
function saveStateNow(): void {
  const mine = state.window
  loadState()
  if (windowDirty && mine) state.window = mine
  state.session = { ...(state.session ?? {}), ...sessionPatch }
  sessionPatch = {}; windowDirty = false
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const tmp = `${stateFile()}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state)); renameSync(tmp, stateFile())
  } catch { /* ignore */ }
}
let saveTimer: NodeJS.Timeout | undefined
const saveStateSoon = (): void => { clearTimeout(saveTimer); saveTimer = setTimeout(saveStateNow, 400) }
function captureWindow(): void {
  if (!win || win.isDestroyed()) return
  const b = win.getNormalBounds()
  state.window = { ...b, maximized: win.isMaximized(), fullscreen: win.isFullScreen() }
  windowDirty = true
}
// Only restore x/y if the saved position is still on a connected display.
function visibleOnSomeDisplay(w: { x: number; y: number; width: number; height: number }): boolean {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea
    return w.x + w.width > a.x + 80 && w.x < a.x + a.width - 80 && w.y >= a.y - 10 && w.y < a.y + a.height - 60
  })
}
ipcMain.handle('state:get', () => {
  const mine = state.window
  loadState()
  if (windowDirty && mine) state.window = mine
  return { ...(state.session ?? {}), ...sessionPatch }
})
ipcMain.on('state:set', (_e, patch: Record<string, unknown>) => {
  sessionPatch = { ...sessionPatch, ...patch }
  saveStateSoon()
})

function createWindow(): void {
  const sw = state.window
  const pos = sw && sw.x !== undefined && sw.y !== undefined && visibleOnSomeDisplay({ x: sw.x, y: sw.y, width: sw.width, height: sw.height })
    ? { x: sw.x, y: sw.y } : {}
  // The saved position is shared, so step a new window away from the ones already open.
  const n = instances.others().length
  if (n && pos.x !== undefined && pos.y !== undefined && !sw?.maximized && !sw?.fullscreen) { const d = 28 * ((n - 1) % 8 + 1); pos.x += d; pos.y += d }
  win = new BrowserWindow({
    width: sw?.width ?? 1400,
    height: sw?.height ?? 900,
    ...pos,
    show: false,
    title: 'Forge',
    icon: join(app.getAppPath(), 'build', 'icon.png'),
    // macOS: transparent so Settings > Appearance > Window opacity can show the desktop (the page paints the background).
    ...(process.platform === 'darwin' ? { transparent: true, backgroundColor: '#00000000', visualEffectState: 'active' as const } : { backgroundColor: '#17181b' }),
    // Unified title bar like Rider: traffic lights inline on macOS, overlay controls elsewhere.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 14 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#17181b', symbolColor: '#dfe1e5', height: 44 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  if (sw?.maximized) win.maximize()
  if (sw?.fullscreen) win.setFullScreen(true)
  win.on('enter-full-screen', () => send('win:fs', true))
  win.on('leave-full-screen', () => send('win:fs', false))
  win.once('ready-to-show', () => win?.show())
  // Dev aid: IDE_SCREENSHOT=/path.png captures the window after startup and quits.
  if (process.env.IDE_SCREENSHOT) {
    win.webContents.on('console-message', (e: any, ...rest: any[]) => console.log('[renderer]', e?.message ?? rest[1]))
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      try {
        // Dev aid: IDE_EVAL=<js> runs in the page first (e.g. to simulate clicks/drags), then we wait and capture.
        if (process.env.IDE_EVAL) { const r = await win!.webContents.executeJavaScript(process.env.IDE_EVAL); if (r !== undefined) console.log('IDE_EVAL_RESULT', r); await new Promise((r2) => setTimeout(r2, Number(process.env.IDE_WAIT_MS ?? 1500))) }
        // Force a fresh frame: a window that is occluded or on a sleeping display otherwise returns a stale one.
        win!.webContents.invalidate(); await new Promise((r2) => setTimeout(r2, 300))
        writeFileSync(process.env.IDE_SCREENSHOT!, (await win!.webContents.capturePage()).toPNG())
      } finally { app.quit() }
    }, 6000))
  }
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const)
    win.on(ev as any, () => { captureWindow(); saveStateSoon() })
  win.on('close', () => { captureWindow(); saveStateNow() })
  win.on('closed', () => { win = null; cleanup() })
}

function cleanup(): void {
  timers.forEach((t) => clearTimeout(t)); timers.clear()
  watchers.forEach((w) => w.close()); watchers.clear()
  terminals.forEach((t) => { try { t.kill() } catch { /* already gone */ } }); terminals.clear()
  stopLsp()
  stopTasks()
  stopDap()
  stopTreeWatch()
}

ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] })
  return r.canceled ? null : r.filePaths[0]
})

ipcMain.handle('fs:readDir', async (_e, dir: string) => {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  return entries
    .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
    .map((e) => ({ name: e.name, path: join(dir, e.name), isDir: e.isDirectory() }))
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
})

ipcMain.handle('fs:readFile', (_e, p: string) => fs.readFile(p, 'utf8'))
ipcMain.handle('fs:writeFile', (_e, p: string, content: string) => fs.writeFile(p, content, 'utf8'))

// Explorer operations. Each returns an error string (or null) so the UI can show it instead of throwing.
const guard = async (f: () => Promise<unknown>): Promise<string | null> => { try { await f(); return null } catch (e) { return (e as Error).message } }
const missing = (p: string) => fs.access(p).then(() => false, () => true)
ipcMain.handle('fs:createFile', (_e, p: string) => guard(async () => {
  if (!(await missing(p))) throw new Error('A file or folder with that name already exists')
  await fs.writeFile(p, '', { flag: 'wx' })
}))
ipcMain.handle('fs:mkdir', (_e, p: string) => guard(async () => {
  if (!(await missing(p))) throw new Error('A file or folder with that name already exists')
  await fs.mkdir(p, { recursive: true })
}))
ipcMain.handle('fs:rename', (_e, from: string, to: string) => guard(async () => {
  if (from !== to && !(await missing(to))) throw new Error('A file or folder with that name already exists')
  await fs.rename(from, to)
}))
ipcMain.handle('fs:trash', (_e, p: string) => guard(() => shell.trashItem(p)))
ipcMain.on('fs:reveal', (_e, p: string) => shell.showItemInFolder(p))

// Terminal: spawns the user's shell in the project root; optionally runs `claude`.
ipcMain.handle('term:create', (_e, cwd: string, command?: string, headroom?: string) => {
  const isWin = process.platform === 'win32'
  const shell = isWin ? 'powershell.exe' : process.env.SHELL || '/bin/zsh'
  const id = nextTermId++
  const p = pty.spawn(shell, isWin ? [] : ['-l'], {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd,
    env: process.env as Record<string, string>
  })
  terminals.set(id, p)
  p.onData((d) => send('term:data', id, d))
  p.onExit(() => {
    terminals.delete(id)
    send('term:exit', id)
  })
  if (command) p.write(claudeCommand(command, headroom) + (isWin ? '\r' : '\n'))
  return id
})
ipcMain.on('term:write', (_e, id: number, data: string) => terminals.get(id)?.write(data))
ipcMain.on('term:resize', (_e, id: number, cols: number, rows: number) => terminals.get(id)?.resize(cols, rows))
ipcMain.on('term:kill', (_e, id: number) => terminals.get(id)?.kill())
// Paste into a terminal (see renderer/term-paste.ts): copied files become their paths, a copied picture is saved as a
// PNG in the temp folder and becomes that path.
ipcMain.handle('clip:paths', async (_e, haveText: boolean): Promise<string[]> => {
  const items = await clipboard.read().catch(() => [])
  const get = async (type: string): Promise<Blob | null> => {
    for (const it of items) if (it.types.includes(type)) { try { return (await it.getType(type)) as Blob } catch { /* changed meanwhile */ } }
    return null
  }
  const uris = await get('text/uri-list')
  const files = uris ? (await uris.text()).split(/\r?\n/).filter((u) => u.startsWith('file:')).flatMap((u) => { try { return [fileURLToPath(u)] } catch { return [] } }) : []
  if (files.length || haveText) return files
  const png = await get('image/png')
  if (!png) return []
  const dir = join(tmpdir(), 'forge-paste')
  await fs.mkdir(dir, { recursive: true })
  for (const name of await fs.readdir(dir)) { // pictures from earlier pastes
    const old = join(dir, name)
    if (Date.now() - (await fs.stat(old)).mtimeMs > 24 * 3600 * 1000) await fs.rm(old, { force: true })
  }
  const path = join(dir, `pasted-${Date.now()}.png`)
  await fs.writeFile(path, Buffer.from(await png.arrayBuffer()))
  return [path]
})

// File watching (per open file) so edits made by Claude/others show up in the editor.
const watchers = new Map<string, FSWatcher>()
const timers = new Map<string, NodeJS.Timeout>()
ipcMain.on('fs:watch', (_e, p: string) => {
  if (watchers.has(p)) return
  try {
    watchers.set(p, watch(p, () => {
      clearTimeout(timers.get(p))
      timers.set(p, setTimeout(() => send('fs:changed', p), 150))
    }))
  } catch { /* file may not exist */ }
})
ipcMain.on('fs:unwatch', (_e, p: string) => { watchers.get(p)?.close(); watchers.delete(p) })

const stopLsp = registerLsp(send)
registerSearch()
registerSolution()
const stopTasks = registerTasks(send)
registerTests()
registerUsage(send)
registerHeadroom()
registerGit()
const stopTreeWatch = registerTreeWatch(send)
const stopDap = registerDap(send)
ipcMain.handle('fs:exists', (_e, p: string) => fs.access(p).then(() => true, () => false))
ipcMain.handle('win:isFs', () => !!win?.isFullScreen())
ipcMain.on('win:title', (_e, t: string) => win?.setTitle(t))
// Settings > Appearance > Window opacity / Blur behind window. The page makes its own backgrounds see-through; this sets the native backing.
ipcMain.on('win:look', (_e, look: { opacity: number; blur: boolean; dark: boolean }) => {
  if (!win) return
  const clear = look.opacity < 100
  nativeTheme.themeSource = look.dark ? 'dark' : 'light' // picks the dark or light blur material
  if (process.platform === 'darwin') win.setVibrancy(clear && look.blur ? 'under-window' : null)
  else if (process.platform === 'win32') {
    // Windows 11 22H2+: acrylic shows through the page's transparent areas. Without blur there is no see-through backing.
    win.setBackgroundColor(clear && look.blur ? '#00000000' : '#17181b')
    win.setBackgroundMaterial(clear && look.blur ? 'acrylic' : 'none')
  }
})
app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    try { app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png')) } catch { /* icon missing */ }
    app.dock?.setMenu(Menu.buildFromTemplate([{ label: 'New Window', click: () => instances.newWindow() }]))
  }
  loadState(); createWindow()
})
app.on('before-quit', () => { captureWindow(); saveStateNow(); cleanup() })
app.on('quit', () => instances.leave())
app.on('window-all-closed', () => {
  cleanup()
  if (process.platform !== 'darwin') app.quit()
})
app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
