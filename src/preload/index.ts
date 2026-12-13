import { contextBridge, ipcRenderer, webFrame } from 'electron'

export type SolNode = { id: string; kind: 'solution' | 'folder' | 'project'; name: string; path?: string; children: SolNode[] }

export type GitRes = { ok: boolean; out: string; err: string }
export type GitStatus = { isRepo: boolean; top?: string; branch?: string; upstream?: string; ahead: number; behind: number; detached?: boolean; files: { path: string; abs: string; x: string; y: string; orig?: string }[] }
type Tok = { input: number; output: number; cacheCreate: number; cacheRead: number; messages: number }
const api = {
  openFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFolder'),
  readDir: (dir: string): Promise<{ name: string; path: string; isDir: boolean }[]> =>
    ipcRenderer.invoke('fs:readDir', dir),
  readFile: (p: string): Promise<string> => ipcRenderer.invoke('fs:readFile', p),
  writeFile: (p: string, c: string): Promise<void> => ipcRenderer.invoke('fs:writeFile', p, c),
  createFile: (p: string): Promise<string | null> => ipcRenderer.invoke('fs:createFile', p),
  mkdir: (p: string): Promise<string | null> => ipcRenderer.invoke('fs:mkdir', p),
  rename: (a: string, b: string): Promise<string | null> => ipcRenderer.invoke('fs:rename', a, b),
  trash: (p: string): Promise<string | null> => ipcRenderer.invoke('fs:trash', p),
  reveal: (p: string) => ipcRenderer.send('fs:reveal', p),
  gitStatus: (root: string): Promise<GitStatus> => ipcRenderer.invoke('git:status', root),
  gitDiffLines: (file: string): Promise<{ start: number; end: number; kind: 'add' | 'mod' | 'del' }[]> => ipcRenderer.invoke('git:diffLines', file),
  gitShow: (top: string, path: string): Promise<string> => ipcRenderer.invoke('git:show', top, path),
  gitDiffStaged: (top: string): Promise<{ stat: string; diff: string }> => ipcRenderer.invoke('git:diffStaged', top),
  gitStage: (top: string, paths: string[]): Promise<GitRes> => ipcRenderer.invoke('git:stage', top, paths),
  gitUnstage: (top: string, paths: string[]): Promise<GitRes> => ipcRenderer.invoke('git:unstage', top, paths),
  gitDiscard: (top: string, items: { path: string; untracked: boolean }[]): Promise<GitRes> => ipcRenderer.invoke('git:discard', top, items),
  gitCommit: (top: string, message: string, amend: boolean): Promise<GitRes> => ipcRenderer.invoke('git:commit', top, message, amend),
  gitBranches: (top: string): Promise<{ name: string; current: boolean; remote: boolean }[]> => ipcRenderer.invoke('git:branches', top),
  gitCheckout: (top: string, name: string, create: boolean): Promise<GitRes> => ipcRenderer.invoke('git:checkout', top, name, create),
  gitFetch: (top: string): Promise<GitRes> => ipcRenderer.invoke('git:fetch', top),
  gitPull: (top: string): Promise<GitRes> => ipcRenderer.invoke('git:pull', top),
  gitPush: (top: string): Promise<GitRes> => ipcRenderer.invoke('git:push', top),
  gitLog: (top: string): Promise<{ hash: string; author: string; when: string; subject: string }[]> => ipcRenderer.invoke('git:log', top),
  gitInit: (dir: string): Promise<GitRes> => ipcRenderer.invoke('git:init', dir),
  gitClone: (url: string, parent: string): Promise<GitRes> => ipcRenderer.invoke('git:clone', url, parent),
  pathExists: (p: string): Promise<boolean> => ipcRenderer.invoke('fs:exists', p),
  getZoom: (): number => webFrame.getZoomFactor(),
  launchPaths: (): Promise<string[]> => ipcRenderer.invoke('launch:paths'),
  onOpenPath: (cb: (path: string) => void) => ipcRenderer.on('open:path', (_e, p) => cb(p)),
  /** Several windows (one process each): tell the others which project this one has open (null: none). */
  setProject: (root: string | null) => ipcRenderer.send('instance:setProject', root),
  /** Is this project folder, or the project this file belongs to, open in another window? With `focus` that window shows it. */
  openElsewhere: (path: string, focus: boolean): Promise<boolean> => ipcRenderer.invoke('instance:openElsewhere', path, focus),
  /** Start another window on a folder, solution or file; without a path it shows the start screen. */
  newWindow: (path?: string | null) => ipcRenderer.send('instance:newWindow', path ?? null),
  isFullscreen: (): Promise<boolean> => ipcRenderer.invoke('win:isFs'),
  onFullscreen: (cb: (fs: boolean) => void) => ipcRenderer.on('win:fs', (_e, v) => cb(!!v)),
  setTitle: (t: string) => ipcRenderer.send('win:title', t),
  // See-through window: opacity 30–100 (%), blur behind it, and whether the theme is dark (picks the blur material).
  setWindowLook: (look: { opacity: number; blur: boolean; dark: boolean }) => ipcRenderer.send('win:look', look),
  getState: (): Promise<Record<string, any>> => ipcRenderer.invoke('state:get'),
  setState: (patch: Record<string, unknown>) => ipcRenderer.send('state:set', patch),
  search: (root: string, query: string, opts: { caseSensitive: boolean; regex: boolean }): Promise<{
    hits: { path: string; rel: string; line: number; col: number; text: string }[]
    truncated: boolean; files: number; error?: string; cancelled?: boolean
  }> => ipcRenderer.invoke('search:run', root, query, opts),
  taskDetect: (root: string): Promise<{ label: string; command: string; cwd: string; group?: string; project?: string }[]> =>
    ipcRenderer.invoke('task:detect', root),
  taskRun: (command: string, cwd: string): Promise<number> => ipcRenderer.invoke('task:run', command, cwd),
  taskKill: (id: number) => ipcRenderer.send('task:kill', id),
  onTaskData: (cb: (id: number, d: string) => void) => ipcRenderer.on('task:data', (_e, id, d) => cb(id, d)),
  onTaskExit: (cb: (id: number, code: number | null) => void) => ipcRenderer.on('task:exit', (_e, id, c) => cb(id, c)),
  solutionLoad: (root: string): Promise<{ file?: string; tree: SolNode | null }> => ipcRenderer.invoke('solution:load', root),
  solutionProject: (path: string): Promise<{ tfm?: string; outputType?: string; packages: { name: string; version?: string }[]; projects: { name: string; path: string }[] }> =>
    ipcRenderer.invoke('solution:project', path),
  usageGet: (root: string | null): Promise<{
    block: { input: number; output: number; cacheCreate: number; cacheRead: number; messages: number; start: number; end: number } | null
    today: Tok; week: Tok; project: Tok; limits: { fiveHour?: { pct: number; resetsAt: number }; sevenDay?: { pct: number; resetsAt: number }; receivedAt: number } | null; peakBlock: number; peakDay: number; now: number }> => ipcRenderer.invoke('usage:get', root),
  onUsageChanged: (cb: () => void) => ipcRenderer.on('usage:changed', () => cb()),
  headroomFind: (custom: string): Promise<string | null> => ipcRenderer.invoke('headroom:find', custom),
  headroomDashboard: (custom: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('headroom:dashboard', custom),
  testProjects: (root: string): Promise<string[]> => ipcRenderer.invoke('tests:projects', root),
  testList: (project: string): Promise<{ tests: string[]; output: string; ok: boolean }> => ipcRenderer.invoke('tests:list', project),
  testRun: (project: string, filter?: string): Promise<{ code: number; output: string; results: { name: string; outcome: string; duration: number; message?: string; stack?: string }[] }> =>
    ipcRenderer.invoke('tests:run', project, filter),
  dapCheck: (key: string): Promise<{ ok: boolean; installDir: string }> => ipcRenderer.invoke('dap:check', key),
  dapStart: (key: string, cwd: string): Promise<{ id?: number; error?: string }> => ipcRenderer.invoke('dap:start', key, cwd),
  dapRequest: (id: number, command: string, args?: unknown): Promise<any> => ipcRenderer.invoke('dap:request', id, command, args),
  dapStop: (id: number) => ipcRenderer.send('dap:stop', id),
  debugFindExe: (cmakeLists: string, buildDir?: string): Promise<string | null> => ipcRenderer.invoke('debug:findExe', cmakeLists, buildDir),
  debugFindDll: (csproj: string): Promise<string | null> => ipcRenderer.invoke('debug:findDll', csproj),
  debugUnityInfo: (root: string): Promise<{ isUnity: boolean; version?: string; pid?: number; port?: number; running: boolean }> => ipcRenderer.invoke('debug:unityInfo', root),
  onDapEvent: (cb: (id: number, event: string, body: any) => void) => ipcRenderer.on('dap:event', (_e, id, ev, b) => cb(id, ev, b)),
  onDapExit: (cb: (id: number) => void) => ipcRenderer.on('dap:exit', (_e, id) => cb(id)),
  watch: (p: string) => ipcRenderer.send('fs:watch', p),
  unwatch: (p: string) => ipcRenderer.send('fs:unwatch', p),
  onFileChanged: (cb: (p: string) => void) => ipcRenderer.on('fs:changed', (_e, p) => cb(p)),
  /** Watch a project folder for source/project file changes ('' stops). type: 1 created, 2 changed, 3 deleted. */
  watchTree: (root: string) => ipcRenderer.send('fs:watchTree', root),
  onTreeChanged: (cb: (changes: { path: string; type: 1 | 2 | 3 }[]) => void) => ipcRenderer.on('fs:treeChanged', (_e, c) => cb(c)),
  /** Starts the `from`-th installed server for `key` (0: the preferred one). `next` is set when another one is installed after it. */
  lspStart: (key: string, cwd: string, from = 0): Promise<{ id?: number; error?: string; next?: number }> =>
    ipcRenderer.invoke('lsp:start', key, cwd, from),
  lspRequest: (id: number, method: string, params: unknown): Promise<any> =>
    ipcRenderer.invoke('lsp:request', id, method, params),
  lspNotify: (id: number, method: string, params: unknown) => ipcRenderer.send('lsp:notify', id, method, params),
  lspStopAll: () => ipcRenderer.send('lsp:stopAll'),
  onLspNotification: (cb: (id: number, method: string, params: any) => void) =>
    ipcRenderer.on('lsp:notification', (_e, id, m, p) => cb(id, m, p)),
  termCreate: (cwd: string, command?: string, headroom?: string): Promise<number> =>
    ipcRenderer.invoke('term:create', cwd, command, headroom),
  termWrite: (id: number, d: string) => ipcRenderer.send('term:write', id, d),
  termResize: (id: number, c: number, r: number) => ipcRenderer.send('term:resize', id, c, r),
  termKill: (id: number) => ipcRenderer.send('term:kill', id),
  // Paste into a terminal: paths of the copied files, else (when there is no text to paste) of the copied picture, saved to a temp file.
  clipPaths: (haveText: boolean): Promise<string[]> => ipcRenderer.invoke('clip:paths', haveText),
  // `end` (Tauri only) is the terminal's total output length after this chunk; see termAttach.
  onTermData: (cb: (id: number, d: string, end?: number) => void) =>
    ipcRenderer.on('term:data', (_e, id, d) => cb(id, d)),
  onTermExit: (cb: (id: number) => void) => ipcRenderer.on('term:exit', (_e, id) => cb(id))
}

contextBridge.exposeInMainWorld('api', api)
// Pop-out windows (a terminal or file in its own OS window) exist only in the Tauri build, so these are optional.
export type PopoutInit =
  | { kind: 'term'; id: number; title: string; claude: boolean }
  | { kind: 'file'; path: string; content: string; dirty: boolean; viewState?: unknown }
export type PopoutApi = {
  popoutOpen?: (init: PopoutInit, title: string, width: number, height: number, dark: boolean) => Promise<string>
  popoutInit?: () => Promise<{ owner: string; init: PopoutInit } | null>
  popoutSend?: (to: string, msg: unknown) => Promise<boolean>
  onPopoutMsg?: (cb: (from: string, msg: any) => void) => void
  onPopoutClosed?: (cb: (label: string) => void) => void
  onPopoutFlush?: (cb: () => void) => void
  popoutClose?: () => void
  popoutFocus?: (label: string) => void
  popoutCloseOwned?: () => void
  // Takes a terminal's output over for this window; returns what is on screen and the output length it ends at.
  termAttach?: (id: number) => Promise<{ text: string; end: number } | null>
}
// Updates from GitHub releases exist only in the Tauri build (src-tauri/src/update.rs), so these are optional too.
export type UpdateInfo = { current: string; latest?: string; newer?: boolean; url?: string; notes?: string; canInstall?: boolean; why?: string | null; error?: string }
export type UpdateApi = {
  // Newest release; asked for at most once an hour unless `force`.
  updateCheck?: (force: boolean) => Promise<UpdateInfo>
  // Starts downloading, checking and unpacking the newest release; updateStatus says how far it is.
  updateInstall?: () => Promise<{ ok: boolean; error?: string }>
  updateStatus?: () => Promise<{ current: string; phase: 'idle' | 'download' | 'verify' | 'extract' | 'ready' | 'applying' | 'error'; pct: number; version: string; error: string }>
  // Swaps in the unpacked update: Forge quits and the new version starts.
  updateApply?: () => Promise<{ ok: boolean; error?: string }>
  updateOpenPage?: () => void
}
export type Api = typeof api & PopoutApi & UpdateApi
