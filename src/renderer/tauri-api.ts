// Bridge for the Tauri shell: provides the same `window.api` the Electron preload does, backed by Rust commands.
// Imported first by main.ts; does nothing when running under Electron.
import type { Api } from '../preload/index'

type Tauri = {
  core: { invoke: <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T> }
  event: { listen: (name: string, cb: (e: { payload: any }) => void) => Promise<() => void> }
  webview: { getCurrentWebview: () => { setZoom: (f: number) => Promise<void> } }
  webviewWindow: { getCurrentWebviewWindow: () => { listen: (name: string, cb: (e: { payload: any }) => void) => Promise<() => void> } }
}
const T = (window as any).__TAURI__ as Tauri | undefined

if (T && !(window as any).api) {
  const inv = T.core.invoke
  const fire = (cmd: string, args?: Record<string, unknown>) => void inv(cmd, args).catch(() => {})
  // Listening on this window: it gets events sent to it and events sent to everyone, not another window's.
  const here = T.webviewWindow.getCurrentWebviewWindow()
  const on = (name: string, cb: (...a: any[]) => void) => void here.listen(name, (e) => cb(...(Array.isArray(e.payload) ? e.payload : [e.payload])))

  // ----- LSP / DAP: Rust does process + framing; requests are matched to responses here -----
  type Pending = { resolve: (v: any) => void; reject: (e: Error) => void }
  type Conn = { kind: 'lsp' | 'dap'; seq: number; pending: Map<number, Pending> }
  const conns = new Map<number, Conn>()
  const lspNote: ((id: number, method: string, params: any) => void)[] = []
  const dapEvent: ((id: number, event: string, body: any) => void)[] = []
  const dapExit: ((id: number) => void)[] = []
  const send = (id: number, msg: object) => inv<boolean>('rpc_send', { id, body: JSON.stringify(msg) })
  async function start(kind: 'lsp' | 'dap', key: string, cwd: string, from = 0): Promise<{ id?: number; error?: string; next?: number }> {
    const r = await inv<{ id?: number; error?: string; next?: number }>('rpc_start', { kind, key, cwd, from })
    if (r.id !== undefined) conns.set(r.id, { kind, seq: 1, pending: new Map() })
    return r
  }
  on('rpc:msg', (id: number, body: string) => {
    const c = conns.get(id)
    if (!c) return
    let msg: any
    try { msg = JSON.parse(body) } catch { return }
    if (c.kind === 'lsp') {
      if (msg.method && msg.id !== undefined) {
        // server -> client request: answer minimally so servers don't stall
        // Passed on to the page: edits from a quick fix command, and "diagnostics changed, ask again" (pull diagnostics).
        const apply = msg.method === 'workspace/applyEdit', refresh = msg.method === 'workspace/diagnostic/refresh'
        void send(id, { jsonrpc: '2.0', id: msg.id, result: msg.method === 'workspace/configuration' ? (msg.params?.items ?? []).map(() => null) : apply ? { applied: true } : null })
        if (apply || refresh) lspNote.forEach((cb) => cb(id, msg.method, msg.params))
      } else if (msg.method) lspNote.forEach((cb) => cb(id, msg.method, msg.params))
      else if (msg.id !== undefined) {
        const p = c.pending.get(msg.id); if (!p) return
        c.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result)
      }
    } else if (msg.type === 'response') {
      const p = c.pending.get(msg.request_seq); if (!p) return
      c.pending.delete(msg.request_seq)
      if (msg.success) p.resolve(msg.body ?? {}); else p.reject(new Error(msg.message || `${msg.command} failed`))
    } else if (msg.type === 'event') dapEvent.forEach((cb) => cb(id, msg.event, msg.body ?? {}))
    else if (msg.type === 'request') {
      // Reverse requests (e.g. runInTerminal) are not supported: answer so the adapter doesn't stall.
      void send(id, { seq: c.seq++, type: 'response', request_seq: msg.seq, success: false, command: msg.command, message: 'not supported by this client' })
    }
  })
  on('rpc:exit', (id: number) => {
    const c = conns.get(id)
    if (!c) return
    conns.delete(id)
    for (const p of c.pending.values()) p.reject(new Error(c.kind === 'lsp' ? 'server exited' : 'debug adapter exited'))
    if (c.kind === 'dap') dapExit.forEach((cb) => cb(id))
  })
  function request(id: number, build: (c: Conn, seq: number) => object): Promise<any> {
    const c = conns.get(id)
    if (!c) return Promise.reject(new Error('no such session'))
    const seq = c.seq++
    return new Promise((resolve, reject) => {
      c.pending.set(seq, { resolve, reject })
      void send(id, build(c, seq)).then((ok) => { if (!ok && c.pending.delete(seq)) reject(new Error('not running')) })
    })
  }

  // ----- page zoom (the webview has no built-in zoom shortcuts here) -----
  let zoom = 1
  try { zoom = Math.min(3, Math.max(0.5, Number(localStorage.getItem('forge.zoom')) || 1)) } catch { /* default */ }
  const applyZoom = (z: number) => {
    zoom = Math.round(Math.min(3, Math.max(0.5, z)) * 100) / 100
    try { localStorage.setItem('forge.zoom', String(zoom)) } catch { /* ignore */ }
    void T.webview.getCurrentWebview().setZoom(zoom).then(() => window.dispatchEvent(new Event('resize')))
  }
  if (zoom !== 1) applyZoom(zoom)
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return
    if (e.key === '=' || e.key === '+') { e.preventDefault(); applyZoom(zoom + 0.1) }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); applyZoom(zoom - 0.1) }
    else if (e.key === '0') { e.preventDefault(); applyZoom(1) }
  }, true)

  const api: Api = {
    openFolder: () => inv('dialog_open_folder'),
    readDir: (dir) => inv('fs_read_dir', { dir }),
    readFile: (path) => inv('fs_read_file', { path }),
    writeFile: (path, content) => inv('fs_write_file', { path, content }),
    createFile: (path) => inv('fs_create_file', { path }),
    mkdir: (path) => inv('fs_mkdir', { path }),
    rename: (from, to) => inv('fs_rename', { from, to }),
    trash: (path) => inv('fs_trash', { path }),
    reveal: (path) => fire('fs_reveal', { path }),
    gitStatus: (root) => inv('git_status', { root }),
    gitDiffLines: (file) => inv('git_diff_lines', { file }),
    gitShow: (top, path) => inv('git_show', { top, path }),
    gitDiffStaged: (top) => inv('git_diff_staged', { top }),
    gitStage: (top, paths) => inv('git_stage', { top, paths }),
    gitUnstage: (top, paths) => inv('git_unstage', { top, paths }),
    gitDiscard: (top, items) => inv('git_discard', { top, items }),
    gitCommit: (top, message, amend) => inv('git_commit', { top, message, amend }),
    gitBranches: (top) => inv('git_branches', { top }),
    gitCheckout: (top, name, create) => inv('git_checkout', { top, name, create }),
    gitFetch: (top) => inv('git_fetch', { top }),
    gitPull: (top) => inv('git_pull', { top }),
    gitPush: (top) => inv('git_push', { top }),
    gitLog: (top) => inv('git_log', { top }),
    gitInit: (dir) => inv('git_init', { dir }),
    gitClone: (url, parent) => inv('git_clone', { url, parent }),
    pathExists: (path) => inv('fs_exists', { path }),
    getZoom: () => zoom,
    launchPaths: () => inv('launch_paths'),
    onOpenPath: (cb) => on('open:path', (p: string) => cb(p)) as any,
    setProject: (root) => fire('instance_set_project', { root }),
    openElsewhere: (path, focus) => inv('instance_open_elsewhere', { path, focus }),
    newWindow: (path) => fire('instance_new_window', { path: path ?? null }),
    isFullscreen: () => inv('win_is_fullscreen'),
    onFullscreen: (cb) => on('win:fs', (v: boolean) => cb(!!v)) as any,
    setTitle: (title) => fire('win_set_title', { title }),
    setWindowLook: (look) => fire('win_set_look', look),
    getState: () => inv('state_get'),
    setState: (patch) => fire('state_set', { patch }),
    search: (root, query, opts) => inv('search_run', { root, query, caseSensitive: opts.caseSensitive, regex: opts.regex }),
    taskDetect: (root) => inv('task_detect', { root }),
    taskRun: (command, cwd) => inv('task_run', { command, cwd }),
    taskKill: (id) => fire('task_kill', { id }),
    onTaskData: (cb) => on('task:data', cb) as any,
    onTaskExit: (cb) => on('task:exit', cb) as any,
    solutionLoad: (root) => inv('solution_load', { root }),
    solutionProject: (path) => inv('solution_project', { path }),
    usageGet: (root) => inv('usage_get', { root }),
    onUsageChanged: (cb) => on('usage:changed', () => cb()) as any,
    headroomFind: (custom) => inv('headroom_find', { custom }),
    headroomDashboard: (custom) => inv('headroom_dashboard', { custom }),
    testProjects: (root) => inv('tests_projects', { root }),
    testList: (project) => inv('tests_list', { project }),
    testRun: (project, filter) => inv('tests_run', { project, filter }),
    dapCheck: (key) => inv('dap_check', { key }),
    dapStart: (key, cwd) => start('dap', key, cwd),
    dapRequest: (id, command, args) => request(id, (_c, seq) => ({ seq, type: 'request', command, arguments: args })),
    dapStop: (id) => fire('rpc_stop', { id }),
    debugFindExe: (cmakeLists, buildDir) => inv('debug_find_exe', { cmakeLists, buildDir: buildDir ?? null }),
    debugFindDll: (csproj) => inv('debug_find_dll', { csproj }),
    debugUnityInfo: (root) => inv('debug_unity_info', { root }),
    onDapEvent: (cb) => { dapEvent.push(cb); return undefined as any },
    onDapExit: (cb) => { dapExit.push(cb); return undefined as any },
    watch: (path) => fire('fs_watch', { path }),
    unwatch: (path) => fire('fs_unwatch', { path }),
    onFileChanged: (cb) => on('fs:changed', cb) as any,
    watchTree: (root) => fire('fs_watch_tree', { root }),
    onTreeChanged: (cb) => on('fs:treeChanged', cb) as any,
    lspStart: (key, cwd, from) => start('lsp', key, cwd, from),
    lspRequest: (id, method, params) => request(id, (_c, seq) => ({ jsonrpc: '2.0', id: seq, method, params })),
    lspNotify: (id, method, params) => void send(id, { jsonrpc: '2.0', method, params }),
    lspStopAll: () => fire('rpc_stop_kind', { kind: 'lsp' }),
    onLspNotification: (cb) => { lspNote.push(cb); return undefined as any },
    termCreate: (cwd, command, headroom) => inv('term_create', { cwd, command, headroom }),
    termWrite: (id, data) => fire('term_write', { id, data }),
    termResize: (id, cols, rows) => fire('term_resize', { id, cols, rows }),
    termKill: (id) => fire('term_kill', { id }),
    onTermData: (cb) => on('term:data', cb) as any,
    onTermExit: (cb) => on('term:exit', cb) as any,
    termAttach: (id) => inv('term_attach', { id }),
    clipPaths: (haveText) => inv('clip_paths', { haveText }),
    popoutOpen: (init, title, width, height, dark) => inv('popout_open', { init, title, width, height, dark }),
    popoutInit: () => inv('popout_init'),
    popoutSend: (to, msg) => inv('popout_send', { to, msg }),
    onPopoutMsg: (cb) => on('popout:msg', cb),
    onPopoutClosed: (cb) => on('popout:closed', cb),
    onPopoutFlush: (cb) => on('popout:flush', () => cb()),
    popoutClose: () => fire('popout_close'),
    popoutFocus: (label) => fire('popout_focus', { label }),
    popoutCloseOwned: () => fire('popout_close_owned'),
    updateCheck: (force) => inv('update_check', { force }),
    updateInstall: () => inv('update_install'),
    updateStatus: () => inv('update_status'),
    updateApply: () => inv('update_apply'),
    updateOpenPage: () => fire('update_open_page')
  }
  ;(window as any).api = api

  // Window chrome: Tauri drags by attribute rather than the -webkit-app-region CSS Electron uses.
  document.body.classList.add('tauri')
  // Windows: the web view (WebView2) is a browser underneath, with a browser's right-click menu (Back, Refresh, Print) and
  // reload keys, and a reload would drop the session. Text boxes keep the menu, for cut/copy/paste.
  if (!navigator.platform.toLowerCase().includes('mac')) {
    window.addEventListener('contextmenu', (e) => { if (!(e.target as Element | null)?.closest?.('input, textarea, [contenteditable]')) e.preventDefault() })
    window.addEventListener('keydown', (e) => { if (e.key === 'F5' || (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'r')) e.preventDefault() })
  }
  const bar = document.getElementById('toolbar')
  if (bar) { bar.setAttribute('data-tauri-drag-region', ''); bar.querySelectorAll('.spacer').forEach((s) => s.setAttribute('data-tauri-drag-region', '')) }
}
export {}
