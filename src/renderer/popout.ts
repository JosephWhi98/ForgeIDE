// A pop-out window: one terminal or one file from a project window, shown on its own (e.g. on another monitor).
// The project window keeps owning everything. A terminal pop-out takes the terminal's output over (term_attach) and
// gives it back when it closes. A file pop-out edits and saves the file itself and keeps the project window up to date
// with its text, so closing it (or the Rust side asking it to flush) brings the tab back with any unsaved edits.
import './tauri-api' // must stay first: installs window.api
import './style.css'
import '@xterm/xterm/css/xterm.css'
import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import tsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import cssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import htmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { Api, PopoutInit } from '../preload'
import { settings, applySettings, sanitize, currentTermTheme, TERM_FONT } from './settings'
import { applyTheme, themeById } from './themes'
import { langFor, baseName } from './lang'
import './languages'
import { enableTermPaste } from './term-paste'

declare global { interface Window { api: Api } }
const api = window.api
const isMac = navigator.platform.toLowerCase().includes('mac')
document.body.classList.add(isMac ? 'mac' : 'win')
;(self as any).MonacoEnvironment = {
  getWorker(_: string, label: string) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  }
}
const host = document.getElementById('pop-root') as HTMLElement

// Settings come from the shared profile. A pop-out is an ordinary opaque window, so window opacity does not apply.
async function loadSettings(): Promise<void> {
  const st: Record<string, any> = await api.getState().catch(() => ({}))
  Object.assign(settings, sanitize(st.settings))
  settings.windowOpacity = 100
}
function applyLook(): void {
  const t = applyTheme(settings.theme, settings.accent, 1)
  document.documentElement.dataset.ui = settings.uiStyle
  api.setWindowLook({ opacity: 100, blur: false, dark: themeById(t.id).type === 'dark' })
}
const closeKey = (e: KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w'

async function startTerm(init: Extract<PopoutInit, { kind: 'term' }>): Promise<void> {
  document.title = init.title
  const el = document.createElement('div'); el.className = 'pop-term'
  host.appendChild(el)
  const term = new Terminal({
    fontSize: settings.termFontSize, cursorBlink: true, cursorStyle: settings.termCursor, scrollback: settings.termScrollback,
    fontFamily: TERM_FONT, theme: currentTermTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  enableTermPaste(term, el, api)
  term.open(el)
  fit.fit()
  // Output that arrives while we fetch the screen so far is held, and only what the replay lacks is written.
  let hold: [string, number][] | null = []
  api.onTermData((id, d, end) => { if (id !== init.id) return; if (hold) hold.push([d, end ?? 0]); else term.write(d) })
  api.onTermExit((id) => { if (id === init.id) api.popoutClose?.() }) // the shell ended: nothing left to show
  const r = await api.termAttach!(init.id).catch(() => null)
  if (!r) { api.popoutClose?.(); return }
  term.write(r.text)
  for (const [d, end] of hold) if (end > r.end) term.write(d)
  hold = null
  term.onData((d) => api.termWrite(init.id, d))
  term.onResize(({ cols, rows }) => api.termResize(init.id, cols, rows))
  api.termResize(init.id, term.cols, term.rows)
  new ResizeObserver(() => fit.fit()).observe(el)
  term.focus()
  ;(window as any).__popTerm = term // dev aid for IDE_EVAL tests
  // Closing hands the terminal back to the project window (the Rust side redirects its output there).
  api.onPopoutFlush?.(() => api.popoutClose?.())
  window.addEventListener('keydown', (e) => { if (closeKey(e)) { e.preventDefault(); api.popoutClose?.() } }, true)
  window.addEventListener('focus', async () => {
    await loadSettings(); applyLook()
    term.options.theme = currentTermTheme(); term.options.fontSize = settings.termFontSize
    term.options.cursorStyle = settings.termCursor; term.options.scrollback = settings.termScrollback
    fit.fit()
  })
}

function startFile(owner: string, init: Extract<PopoutInit, { kind: 'file' }>): void {
  const path = init.path
  const el = document.createElement('div'); el.className = 'pop-editor'
  host.appendChild(el)
  const model = monaco.editor.createModel(init.content, langFor(path), monaco.Uri.file(path))
  const editor = monaco.editor.create(el, {
    model, automaticLayout: true, padding: { top: 8 }, scrollBeyondLastLine: false, renderLineHighlight: 'all',
    fixedOverflowWidgets: true, useShadowDOM: false, occurrencesHighlight: 'singleFile'
  })
  applySettings(editor)
  if (init.viewState) editor.restoreViewState(init.viewState as monaco.editor.ICodeEditorViewState)
  editor.focus()
  let dirty = init.dirty
  const showTitle = () => { const t = (dirty ? '● ' : '') + baseName(path); document.title = t; api.setTitle(t) }
  showTitle()
  // Keep the project window's copy current, so the tab comes back exactly as it is here.
  const send = () => api.popoutSend!(owner, { type: 'state', content: model.getValue(), dirty, viewState: editor.saveViewState() }).catch(() => false)
  let sendTimer: number | undefined, saveTimer: number | undefined
  const sendSoon = () => { clearTimeout(sendTimer); sendTimer = window.setTimeout(send, 300) }
  let reloading = false
  model.onDidChangeContent(() => {
    if (reloading) return
    if (!dirty) { dirty = true; showTitle() }
    sendSoon()
    if (settings.autoSave === 'delay') { clearTimeout(saveTimer); saveTimer = window.setTimeout(() => { if (dirty) void save() }, settings.autoSaveDelay) }
  })
  editor.onDidChangeCursorPosition(sendSoon)
  // Save: the same whitespace rules as the project window (format on save needs its language server, so not here).
  async function save(): Promise<void> {
    const edits: monaco.editor.IIdentifiedSingleEditOperation[] = []
    if (settings.trimTrailingWhitespace) {
      for (let n = 1; n <= model.getLineCount(); n++) {
        const t = model.getLineContent(n), trimmed = t.replace(/[ \t]+$/, '')
        if (trimmed.length !== t.length) edits.push({ range: new monaco.Range(n, trimmed.length + 1, n, t.length + 1), text: '' })
      }
    }
    const last = model.getLineCount()
    if (settings.insertFinalNewline && model.getValueLength() > 0 && model.getLineContent(last) !== '')
      edits.push({ range: new monaco.Range(last, model.getLineMaxColumn(last), last, model.getLineMaxColumn(last)), text: model.getEOL() })
    if (edits.length) model.pushEditOperations([], edits, () => null)
    try { await api.writeFile(path, model.getValue()) } catch (e) { document.title = `Cannot save: ${e}`; return }
    dirty = false
    showTitle()
    void send()
    void api.popoutSend!(owner, { type: 'saved', path })
  }
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save())
  ;(window as any).__popEditor = { editor, save } // dev aid for IDE_EVAL tests
  // Reload when the file changes on disk, unless there are unsaved edits here.
  api.watch(path)
  api.onFileChanged(async (p) => {
    if (p !== path) return
    let text: string
    try { text = await api.readFile(path) } catch { return }
    if (text === model.getValue() || dirty) return
    reloading = true
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
    reloading = false
    void send()
  })
  const flushAndClose = () => { clearTimeout(sendTimer); void send().finally(() => api.popoutClose?.()) }
  api.onPopoutFlush?.(flushAndClose)
  window.addEventListener('keydown', (e) => { if (closeKey(e)) { e.preventDefault(); e.stopPropagation(); flushAndClose() } }, true)
  window.addEventListener('blur', () => { if (settings.autoSave === 'focus' && dirty) void save(); else void send() })
  window.addEventListener('focus', async () => { await loadSettings(); applyLook(); applySettings(editor) })
}

void (async () => {
  await loadSettings()
  applyLook()
  const info = await api.popoutInit?.().catch(() => null)
  if (!info) { host.textContent = 'Nothing to show.'; return }
  if (info.init.kind === 'term') await startTerm(info.init)
  else startFile(info.owner, info.init)
  ;(window as any).__pop = info // dev aid for IDE_EVAL tests
})()
