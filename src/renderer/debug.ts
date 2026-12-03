// Debugger UI + DAP session control (breakpoints in the gutter, call stack, variables, stepping).
import * as monaco from 'monaco-editor'
import { ICONS } from './icons'
import type { Api } from '../preload'
import type { WinAction } from './dock'
import { showMenu, promptText } from './ui'

const api = (): Api => (window as any).api

type Frame = { id: number; name: string; line: number; column: number; source?: { path?: string; name?: string } }
type Session = { id: number; project: string; attached?: boolean; stopped: boolean; threadId?: number; frames: Frame[]; frameId?: number; initialized: () => void }

export type DebugCtx = {
  editor: monaco.editor.IStandaloneCodeEditor
  goto(path: string, line: number, col?: number): Promise<void>
  setStatus(msg: string): void
  outLine(text: string, cls?: string): void
  showOutput(): void
  clearOutput(): void
  runBuild(project: string): Promise<number | null>
  refreshUi(): void // re-render dock tabs/actions
  reveal(): void // bring the Debug window to front
  persist(): void
}

export function initDebug(ctx: DebugCtx) {
  const { editor } = ctx
  let sess: Session | null = null

  // ---------- breakpoints (decorations are the source of truth so they follow edits) ----------
  const live = new Map<string, { model: monaco.editor.ITextModel; ids: string[] }>()
  type Saved = number | { line: number; cond: string }
  const saved: Record<string, Saved[]> = {}
  const conds = new Map<string, string>() // decoration id -> condition (live models)
  const savedLine = (x: Saved) => (typeof x === 'number' ? x : x.line)
  const savedCond = (x: Saved) => (typeof x === 'number' ? '' : x.cond)
  const condOptions = (cond: string): monaco.editor.IModelDecorationOptions => cond
    ? { ...bpOptions, glyphMarginClassName: 'bp-glyph cond', glyphMarginHoverMessage: { value: `Breakpoint when \`${cond}\`` } }
    : bpOptions
  const bpOptions: monaco.editor.IModelDecorationOptions = {
    glyphMarginClassName: 'bp-glyph',
    glyphMarginHoverMessage: { value: 'Breakpoint' },
    stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
  }
  // [line, condition] pairs, sorted by line
  const bpsOf = (path: string): { line: number; cond: string }[] => {
    const l = live.get(path)
    let out: { line: number; cond: string }[]
    if (!l) out = (saved[path] ?? []).map((x) => ({ line: savedLine(x), cond: savedCond(x) }))
    else out = l.ids.map((id) => ({ line: l.model.getDecorationRange(id)?.startLineNumber ?? 0, cond: conds.get(id) ?? '' })).filter((b) => b.line > 0)
    const seen = new Set<number>()
    return out.sort((a, b) => a.line - b.line).filter((b) => !seen.has(b.line) && !!seen.add(b.line))
  }
  const linesOf = (path: string): number[] => bpsOf(path).map((b) => b.line)

  function attachModel(path: string, model: monaco.editor.ITextModel): void {
    const ids = model.deltaDecorations([], (saved[path] ?? []).map((x) => ({ range: new monaco.Range(savedLine(x), 1, savedLine(x), 1), options: condOptions(savedCond(x)) })))
    ;(saved[path] ?? []).forEach((x, i) => { if (savedCond(x)) conds.set(ids[i], savedCond(x)) })
    live.set(path, { model, ids })
    delete saved[path]
    model.onWillDispose(() => {
      const bps = bpsOf(path).map((b) => (b.cond ? b : b.line))
      live.delete(path)
      if (bps.length) saved[path] = bps
    })
  }

  function toggleAt(path: string, line: number): void {
    const l = live.get(path)
    if (l) {
      const existing = l.model.getLineDecorations(line).filter((d) => l.ids.includes(d.id))
      if (existing.length) {
        const gone = new Set(existing.map((d) => d.id))
        gone.forEach((id) => conds.delete(id))
        l.model.deltaDecorations([...gone], [])
        l.ids = l.ids.filter((id) => !gone.has(id))
      } else {
        l.ids.push(...l.model.deltaDecorations([], [{ range: new monaco.Range(line, 1, line, 1), options: bpOptions }]))
      }
    } else {
      const arr = saved[path] ?? (saved[path] = [])
      const i = arr.findIndex((x) => savedLine(x) === line)
      if (i >= 0) arr.splice(i, 1); else arr.push(line)
    }
    if (sess) void syncFile(path)
    ctx.persist()
  }

  async function editCondition(path: string, line: number): Promise<void> {
    const l = live.get(path)
    if (!l) return
    let id = l.ids.find((i) => l.model.getDecorationRange(i)?.startLineNumber === line)
    const cur = id ? conds.get(id) ?? '' : ''
    const v = await promptText('Breakpoint condition (C# expression; empty = always break)', cur, { confirm: 'Set' })
    if (v === null && cur === '') return
    const next = v ?? ''
    if (id) { conds.delete(id); l.model.deltaDecorations([id], []); l.ids = l.ids.filter((x) => x !== id) }
    const [nid] = l.model.deltaDecorations([], [{ range: new monaco.Range(line, 1, line, 1), options: condOptions(next) }])
    l.ids.push(nid)
    if (next) conds.set(nid, next)
    if (sess) void syncFile(path)
    ctx.persist()
  }
  editor.onMouseDown((e) => {
    if (e.event.rightButton && e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) {
      const m = editor.getModel(), line = e.target.position.lineNumber
      if (!m) return
      const path = m.uri.fsPath
      const has = linesOf(path).includes(line)
      showMenu(e.event.posx, e.event.posy, [
        { label: has ? 'Remove Breakpoint' : 'Add Breakpoint', run: () => toggleAt(path, line) },
        { label: has ? 'Edit Condition…' : 'Add Conditional Breakpoint…', run: () => void (has ? editCondition(path, line) : (toggleAt(path, line), editCondition(path, line))) }
      ])
      return
    }
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.position) return
    const m = editor.getModel()
    if (m) toggleAt(m.uri.fsPath, e.target.position.lineNumber)
  })
  editor.addAction({ id: 'ide.conditionalBreakpoint', label: 'Add/Edit Conditional Breakpoint…', contextMenuGroupId: 'navigation', contextMenuOrder: 9,
    run: (ed) => { const m = ed.getModel(), p = ed.getPosition(); if (m && p) { const path = m.uri.fsPath; if (!linesOf(path).includes(p.lineNumber)) toggleAt(path, p.lineNumber); void editCondition(path, p.lineNumber) } } })
  editor.addCommand(monaco.KeyCode.F9, () => {
    const m = editor.getModel(), p = editor.getPosition()
    if (m && p) toggleAt(m.uri.fsPath, p.lineNumber)
  })

  // Persisted shape: path -> [line | {line, cond}]
  function collect(): Record<string, Saved[]> {
    const out: Record<string, Saved[]> = {}
    for (const p of new Set([...Object.keys(saved), ...live.keys()])) { const b = bpsOf(p).map((x) => (x.cond ? x : x.line)); if (b.length) out[p] = b }
    return out
  }
  function restore(rec?: Record<string, Saved[]>): void {
    if (!rec) return
    for (const [p, arr] of Object.entries(rec)) {
      if (!Array.isArray(arr)) continue
      saved[p] = arr.filter((x) => (typeof x === 'number' && Number.isInteger(x) && x > 0) || (typeof x === 'object' && x && Number.isInteger(x.line) && x.line > 0 && typeof x.cond === 'string'))
    }
  }

  // ---------- debug window UI ----------
  const el = document.createElement('div')
  el.id = 'debug'
  el.innerHTML = `<div class="dbg-empty">Not debugging.<br><span class="dim">Pick a “Debug …” configuration in the toolbar and press F5. Click the gutter (or F9) to set breakpoints.</span></div>
    <div class="dbg-cols"><div class="dbg-col dbg-frames-col"><div class="dbg-head">Call Stack</div><div class="dbg-frames"></div></div>
    <div class="dbg-col"><div class="dbg-head">Variables</div><div class="dbg-vars"></div></div>
    <div class="dbg-col"><div class="dbg-head">Watch<button class="dbg-add" title="Add watch expression">+</button></div><div class="dbg-watch"></div></div></div>`
  const framesEl = el.querySelector('.dbg-frames') as HTMLElement
  const varsEl = el.querySelector('.dbg-vars') as HTMLElement
  const watchEl = el.querySelector('.dbg-watch') as HTMLElement
  const emptyEl = el.querySelector('.dbg-empty') as HTMLElement
  const colsEl = el.querySelector('.dbg-cols') as HTMLElement

  const row = (depth: number): HTMLElement => {
    const r = document.createElement('div')
    r.className = 'node'
    r.style.paddingLeft = depth * 14 + 6 + 'px'
    return r
  }
  async function varNode(container: HTMLElement, depth: number, name: string, value: string, type: string | undefined, ref: number, open = false): Promise<void> {
    const r = row(depth)
    const chev = document.createElement('span'); chev.className = 'chev'
    const n = document.createElement('span'); n.textContent = name
    const v = document.createElement('span'); v.className = 'dim dbg-val'; v.textContent = value ? ' = ' + value : ''
    if (type) r.title = type
    r.append(chev, n, v)
    container.appendChild(r)
    if (ref <= 0) return
    const kids = document.createElement('div')
    container.appendChild(kids)
    let isOpen = false
    const set = (o: boolean) => { isOpen = o; chev.innerHTML = o ? ICONS.chevronDown : ICONS.chevronRight }
    set(false)
    const toggle = async () => {
      if (isOpen) { kids.innerHTML = ''; set(false); return }
      set(true)
      await loadVars(kids, ref, depth + 1)
    }
    r.onclick = toggle
    if (open) await toggle()
  }
  async function loadVars(container: HTMLElement, ref: number, depth: number): Promise<void> {
    if (!sess) return
    try {
      const r = await api().dapRequest(sess.id, 'variables', { variablesReference: ref })
      container.innerHTML = ''
      for (const v of r.variables ?? []) await varNode(container, depth, v.name, v.value, v.type, v.variablesReference ?? 0)
    } catch (e) { container.textContent = (e as Error).message }
  }
  async function loadFrameVars(frame: Frame): Promise<void> {
    varsEl.innerHTML = ''
    if (!sess) return
    try {
      const sc = await api().dapRequest(sess.id, 'scopes', { frameId: frame.id })
      for (const s of sc.scopes ?? []) await varNode(varsEl, 0, s.name, '', undefined, s.variablesReference, !s.expensive)
    } catch (e) { varsEl.textContent = (e as Error).message }
  }

  // ---------- watch + evaluate ----------
  const watches: string[] = []
  async function evalExpr(expression: string, context: 'watch' | 'hover' | 'repl'): Promise<{ result: string; type?: string; variablesReference: number } | { error: string }> {
    if (!sess?.stopped) return { error: 'not paused' }
    try { const r = await req('evaluate', { expression, frameId: sess.frameId, context }); return { result: r.result ?? '', type: r.type, variablesReference: r.variablesReference ?? 0 } }
    catch (e) { return { error: (e as Error).message.split(/Error: /).pop()!.replace(/^error \w+: /, '') } }
  }
  async function renderWatches(): Promise<void> {
    watchEl.innerHTML = ''
    for (let i = 0; i < watches.length; i++) {
      const expr = watches[i]
      const holder = document.createElement('div')
      watchEl.appendChild(holder)
      const r = sess?.stopped ? await evalExpr(expr, 'watch') : null
      const rowEl = row(0)
      const n = document.createElement('span'); n.textContent = expr
      const v = document.createElement('span'); v.className = 'dim dbg-val'
      v.textContent = !r ? '' : 'error' in r ? ' = ⚠ ' + r.error : ' = ' + r.result
      const x = document.createElement('span'); x.className = 'dbg-x'; x.textContent = '×'; x.title = 'Remove'
      x.onclick = (ev) => { ev.stopPropagation(); watches.splice(i, 1); ctx.persist(); void renderWatches() }
      rowEl.append(n, v, x)
      holder.appendChild(rowEl)
      if (r && !('error' in r) && r.variablesReference > 0) {
        const kids = document.createElement('div'); holder.appendChild(kids)
        let open = false
        rowEl.onclick = async () => { open = !open; if (open) await loadVars(kids, r.variablesReference, 1); else kids.innerHTML = '' }
      }
    }
  }
  ;(el.querySelector('.dbg-add') as HTMLElement).onclick = async () => {
    const e = await promptText('Add watch expression', '', { confirm: 'Add' })
    if (e) { watches.push(e); ctx.persist(); void renderWatches() }
  }
  editor.addAction({ id: 'ide.addWatch', label: 'Add to Watch', contextMenuGroupId: 'navigation', contextMenuOrder: 10, precondition: 'editorHasSelection',
    run: (ed) => { const m = ed.getModel(), sel = ed.getSelection(); if (m && sel && !sel.isEmpty()) { watches.push(m.getValueInRange(sel)); ctx.persist(); ctx.reveal(); void renderWatches() } } })
  monaco.languages.registerHoverProvider(['csharp', 'cpp', 'c'], {
    async provideHover(model, pos) {
      if (!sess?.stopped || model.uri.fsPath !== sess.frames.find((f) => f.id === sess?.frameId)?.source?.path) return null
      // Use the selection if the cursor is inside it; otherwise the member-access chain around the word (a.b.c).
      const sel = editor.getSelection()
      let range: monaco.Range, text: string
      if (sel && !sel.isEmpty() && sel.containsPosition(pos)) { range = sel; text = model.getValueInRange(sel) }
      else {
        const w = model.getWordAtPosition(pos); if (!w) return null
        const line = model.getLineContent(pos.lineNumber)
        let a = w.startColumn - 1
        while (a >= 2 && line[a - 1] === '.' && /[\w]/.test(line[a - 2] ?? '')) { a -= 1; while (a > 0 && /[\w]/.test(line[a - 1])) a-- }
        range = new monaco.Range(pos.lineNumber, a + 1, pos.lineNumber, w.endColumn); text = line.slice(a, w.endColumn - 1)
      }
      if (!text.trim()) return null
      const r = await evalExpr(text, 'hover')
      if ('error' in r) return null
      return { range, contents: [{ value: '```csharp\n' + text + ' = ' + r.result + '\n```' }, ...(r.type ? [{ value: `*${r.type}*` }] : [])] }
    }
  })

  const currentLine = editor.createDecorationsCollection()
  async function selectFrame(f: Frame): Promise<void> {
    if (!sess) return
    sess.frameId = f.id
    renderFrames()
    const path = f.source?.path
    if (path && f.line > 0) {
      await ctx.goto(path, f.line, f.column || 1)
      currentLine.set([{ range: new monaco.Range(f.line, 1, f.line, 1), options: { isWholeLine: true, className: 'dbg-line', glyphMarginClassName: 'dbg-arrow' } }])
    } else currentLine.clear()
    await loadFrameVars(f)
    void renderWatches()
  }
  function renderFrames(): void {
    framesEl.innerHTML = ''
    for (const f of sess?.frames ?? []) {
      const r = row(0)
      if (f.id === sess?.frameId) r.classList.add('sel')
      const n = document.createElement('span'); n.textContent = f.name
      const loc = document.createElement('span'); loc.className = 'dim'
      loc.textContent = f.source?.name ? `  ${f.source.name}:${f.line}` : ''
      r.append(n, loc)
      r.onclick = () => { void selectFrame(f) }
      framesEl.appendChild(r)
    }
  }
  function render(): void {
    emptyEl.hidden = !!sess
    colsEl.hidden = !sess
    if (!sess?.stopped) { framesEl.innerHTML = ''; varsEl.innerHTML = ''; void renderWatches() }
    ctx.refreshUi()
  }

  // ---------- session ----------
  const req = (command: string, args?: unknown) => {
    if (!sess) return Promise.reject(new Error('not debugging'))
    return api().dapRequest(sess.id, command, args)
  }
  async function syncFile(path: string): Promise<void> {
    if (!sess) return
    try {
      const b = bpsOf(path)
      await req('setBreakpoints', { source: { path }, breakpoints: b.map((x) => (x.cond ? { line: x.line, condition: x.cond } : { line: x.line })), lines: b.map((x) => x.line) })
    } catch { /* adapter may reject for non-source files */ }
  }

  function cleanup(): void {
    currentLine.clear()
    sess = null
    render()
  }

  async function onStopped(body: any): Promise<void> {
    if (!sess) return
    sess.stopped = true
    sess.threadId = body.threadId ?? sess.threadId
    try {
      if (sess.threadId === undefined) sess.threadId = (await req('threads')).threads?.[0]?.id
      const st = await req('stackTrace', { threadId: sess.threadId, startFrame: 0, levels: 40 })
      sess.frames = st.stackFrames ?? []
    } catch { sess.frames = [] }
    ctx.reveal()
    render()
    renderFrames()
    ctx.setStatus(`Paused (${body.reason ?? 'stopped'})`)
    const top = sess.frames.find((f) => f.source?.path) ?? sess.frames[0]
    if (top) await selectFrame(top)
  }

  api().onDapEvent((id, event, body) => {
    if (!sess || id !== sess.id) return
    switch (event) {
      case 'initialized': sess.initialized(); break
      case 'output':
        if (body.category === 'telemetry') break
        for (const l of String(body.output ?? '').replace(/\r?\n$/, '').split(/\r?\n/)) ctx.outLine(l, body.category === 'stderr' ? 'err-plain' : undefined)
        break
      case 'stopped': void onStopped(body); break
      case 'continued': sess.stopped = false; currentLine.clear(); render(); break
      case 'exited': ctx.outLine(`\nProcess exited with code ${body.exitCode}`, 'meta'); break
      case 'terminated': ctx.setStatus('Debug session ended'); api().dapStop(sess.id); cleanup(); break
    }
  })
  api().onDapExit((id) => { if (sess && id === sess.id) { ctx.setStatus('Debug adapter exited'); cleanup() } })

  // Attach to the Unity editor that has this project open (Mono soft debugger, via DotRush's monodbg adapter).
  async function attachUnity(marker: string): Promise<void> {
    const root = marker.replace(/[\\/]ProjectSettings[\\/]ProjectVersion\.txt$/i, '')
    const say = (lines: string[]) => { ctx.clearOutput(); ctx.showOutput(); for (const l of lines) ctx.outLine(l, 'meta') }
    const chk = await api().dapCheck('unity')
    if (!chk.ok) {
      const sep = chk.installDir.includes('\\') ? '\\' : '/'
      ctx.setStatus('Unity debugger is not installed')
      say(['The Unity debugger (DotRush monodbg) is not installed, so Forge cannot attach.', '',
        '1. Download DotRush.Bundle.DebuggerMono.zip from https://github.com/JaneySprings/DotRush/releases',
        `2. Unzip it so that this file exists: ${chk.installDir}${sep}monodbg.dll`,
        '3. Make sure the .NET 10 runtime (or newer) is installed: https://dotnet.microsoft.com/download',
        '4. Press F5 again.'])
      return
    }
    const info = await api().debugUnityInfo(root)
    if (!info.running) {
      ctx.setStatus('Unity is not running for this project')
      say(['Could not find a running Unity editor for this project.', `Open ${root} in Unity, then press F5 again.`])
      return
    }
    const r = await api().dapStart('unity', root)
    if (r.error || r.id === undefined) { ctx.setStatus('Debugger not available'); say([`Debugger could not start: ${r.error}`]); return }
    let initialized!: () => void
    const initP = new Promise<void>((res) => (initialized = res))
    sess = { id: r.id, project: marker, attached: true, stopped: false, frames: [], initialized }
    render(); ctx.reveal(); ctx.showOutput()
    ctx.setStatus('Attaching to Unity…')
    ctx.outLine(`Attaching to Unity ${info.version ?? ''} (process ${info.pid}, port ${info.port})…`, 'meta')
    ctx.outLine('If Unity asks about Debug Mode, choose "Enable debugging for this session".', 'meta')
    try {
      const caps = await req('initialize', {
        clientID: 'forge', clientName: 'Forge', adapterID: 'unity', linesStartAt1: true, columnsStartAt1: true,
        pathFormat: 'path', supportsVariableType: true, supportsRunInTerminalRequest: false
      })
      const attached = req('attach', { name: 'Attach to Unity', type: 'unity', request: 'attach', cwd: root })
      // Adapters differ on whether "initialized" comes before or after the attach response, so accept either order.
      await Promise.race([initP, attached.then(() => new Promise((res) => setTimeout(res, 300)))])
      for (const path of Object.keys(collect())) await syncFile(path)
      // Only send configurationDone when the adapter advertises it: DotRush's monodbg exits on unknown requests.
      if (caps?.supportsConfigurationDoneRequest) await req('configurationDone')
      await attached
      ctx.setStatus('Attached to Unity')
    } catch (e) {
      ctx.setStatus(`Attach failed: ${(e as Error).message}`)
      ctx.outLine(`Attach failed: ${(e as Error).message}`, 'meta')
      if (sess) api().dapStop(sess.id)
      cleanup()
    }
  }

  async function start(project: string, opts: { skipBuild?: boolean } = {}): Promise<void> {
    if (sess) { void resume(); return }
    if (/ProjectVersion\.txt$/i.test(project)) return attachUnity(project)
    const cpp = /CMakeLists\.txt$/i.test(project)
    const adapter = cpp ? 'lldb' : 'netcoredbg'
    // Check the debugger exists BEFORE spending time on a build.
    const chk = await api().dapCheck(adapter)
    if (!chk.ok) {
      const sep = chk.installDir.includes('\\') ? '\\' : '/'
      ctx.setStatus(cpp ? 'C++ debugger (lldb-dap) is not installed' : 'C# debugger (netcoredbg) is not installed')
      ctx.clearOutput(); ctx.showOutput()
      if (cpp) {
        ctx.outLine('The C++ debugger (lldb-dap) is not installed, so debugging cannot start.', 'meta')
        ctx.outLine('', 'meta')
        ctx.outLine('macOS:   brew install lldb      (lldb-dap is found in /opt/homebrew/opt/lldb/bin)', 'meta')
        ctx.outLine('Windows: install LLVM from https://github.com/llvm/llvm-project/releases (adds lldb-dap.exe)', 'meta')
        ctx.outLine(`or place lldb-dap in: ${chk.installDir}${sep}`, 'meta')
        ctx.outLine('Then press F5 again.', 'meta')
        return
      }
      ctx.outLine('The C# debugger (netcoredbg) is not installed, so debugging cannot start.', 'meta')
      ctx.outLine('', 'meta')
      ctx.outLine('1. Download the build for your platform from https://github.com/Samsung/netcoredbg/releases', 'meta')
      ctx.outLine('   (macOS Apple Silicon: netcoredbg-osx-arm64.zip, Windows: netcoredbg-win64.zip)', 'meta')
      ctx.outLine(`2. Unzip it so the executable is at: ${chk.installDir}${sep}netcoredbg`, 'meta')
      ctx.outLine('   (or put netcoredbg on your PATH)', 'meta')
      ctx.outLine('3. Press F5 again.', 'meta')
      return
    }
    if (!opts.skipBuild) {
      ctx.setStatus('Building for debug…')
      const code = await ctx.runBuild(project)
      if (code !== 0) { ctx.setStatus('Build failed — debugger not started'); return }
    }
    const target = cpp ? await api().debugFindExe(project, 'build-debug') : await api().debugFindDll(project)
    if (!target) {
      ctx.setStatus(cpp ? 'Could not find the built executable (build-debug/…)' : 'Could not find the built .dll')
      ctx.showOutput()
      ctx.outLine(cpp ? 'Debug: no executable found under build-debug/. Does CMakeLists.txt have an add_executable target?' : 'Debug: could not locate the built assembly. Build the project first.', 'meta')
      return
    }
    const cwd = project.replace(/[\\/][^\\/]*$/, '')
    const r = await api().dapStart(adapter, cwd)
    if (r.error || r.id === undefined) {
      ctx.setStatus('Debugger not available')
      ctx.showOutput()
      ctx.outLine(`Debugger could not start: ${r.error}`, 'meta')
      return
    }
    let initialized!: () => void
    const initP = new Promise<void>((res) => (initialized = res))
    sess = { id: r.id, project, stopped: false, frames: [], initialized }
    render()
    ctx.reveal()
    ctx.showOutput()
    ctx.setStatus('Debugging…')
    try {
      await req('initialize', {
        clientID: 'custom-ide', clientName: 'Custom IDE', adapterID: cpp ? 'lldb-dap' : 'coreclr', linesStartAt1: true, columnsStartAt1: true,
        pathFormat: 'path', supportsVariableType: true, supportsRunInTerminalRequest: false
      })
      // launch response only arrives after configurationDone, so don't await it yet
      const launched = req('launch', cpp
        ? { name: 'C++ Launch', type: 'lldb-dap', request: 'launch', program: target, args: [], cwd, stopOnEntry: false }
        : { name: '.NET Launch', type: 'coreclr', request: 'launch', program: 'dotnet', args: [target], cwd, env: {}, stopAtEntry: false, justMyCode: true, console: 'internalConsole' })
      await initP
      for (const path of Object.keys(collect())) await syncFile(path)
      await req('configurationDone')
      await launched
    } catch (e) {
      ctx.setStatus(`Debug failed: ${(e as Error).message}`)
      ctx.outLine(`Debug failed: ${(e as Error).message}`, 'meta')
      if (sess) api().dapStop(sess.id)
      cleanup()
    }
  }

  const step = (command: string) => async (): Promise<void> => {
    if (!sess?.stopped) return
    sess.stopped = false
    currentLine.clear()
    render()
    try { await req(command, { threadId: sess.threadId }) } catch (e) { ctx.setStatus((e as Error).message) }
  }
  const resume = step('continue'), stepOver = step('next'), stepInto = step('stepIn'), stepOut = step('stepOut')
  async function pause(): Promise<void> { try { await req('pause', { threadId: sess?.threadId ?? 1 }) } catch { /* ignore */ } }
  async function stop(): Promise<void> {
    if (!sess) return
    const id = sess.id, attached = !!sess.attached
    // Detaching from Unity must leave the editor running.
    try { await Promise.race([req('disconnect', { terminateDebuggee: !attached }), new Promise((r) => setTimeout(r, 1500))]) } catch { /* ignore */ }
    api().dapStop(id)
    ctx.setStatus(attached ? 'Detached from Unity' : 'Debugging stopped')
    cleanup()
  }

  function actions(): WinAction[] {
    if (!sess) return []
    if (!sess.stopped) return [{ icon: 'pause', title: 'Pause', run: () => void pause() }, { icon: 'stop', title: 'Stop (⇧F5)', run: () => void stop() }]
    return [
      { icon: 'resume', title: 'Resume (F5)', run: () => void resume() },
      { icon: 'stepOver', title: 'Step Over (F10)', run: () => void stepOver() },
      { icon: 'stepInto', title: 'Step Into (F11)', run: () => void stepInto() },
      { icon: 'stepOut', title: 'Step Out (⇧F11)', run: () => void stepOut() },
      { icon: 'stop', title: 'Stop (⇧F5)', run: () => void stop() }
    ]
  }

  window.addEventListener('keydown', (e) => {
    if (!sess) return
    if (e.key === 'F5' && e.shiftKey) { e.preventDefault(); void stop() }
    else if (e.key === 'F5') { e.preventDefault(); void resume() }
    else if (e.key === 'F10') { e.preventDefault(); void stepOver() }
    else if (e.key === 'F11' && e.shiftKey) { e.preventDefault(); void stepOut() }
    else if (e.key === 'F11') { e.preventDefault(); void stepInto() }
  })

  render()
  return { el, attachModel, collect, restore, watches, start, evalExpr, stop, actions, active: () => !!sess, stopped: () => !!sess?.stopped, resume, stepOver, stepInto, stepOut, toggleAt }
}
