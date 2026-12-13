import './tauri-api' // must stay first: installs window.api when running in the Tauri shell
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
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import type { Api, SolNode } from '../preload'
import { initDebug } from './debug'
import { initTests } from './tests'
import { settings, applySettings, sanitize, currentTermTheme, TERM_FONT } from './settings'
import { themeById } from './themes'
import { openSettingsPage } from './settings-ui'
import { upd, initUpdates, onUpdateChange, updateAvailable, setRestartGuard } from './update'
import { initGit } from './git-ui'
import { LOGO_SVG } from './logo'
import { showMenu, showPopup, closeMenu, promptText, confirmBox, type MenuItem } from './ui'
import { newProjectDialog } from './new-project'
import { initAiComplete, aiSettingsChanged } from './ai-complete'
import { initAiAssist } from './ai-assist'
import { registerCSharpSnippets } from './snippets'
import { initDocks, registerWindow, unregisterWindow, activateWindow, renderDocks, getLayout, setLayout, moveKind, moveWin, type ToolWin } from './dock'
import { langFor, baseName, insertSpacesFor } from './lang'
import './languages'
import { enableTermPaste } from './term-paste'
import { ICONS, fillIcons, icon, fileBadge } from './icons'
import { projectSources, sourceKey } from './project-sources'
import { initLsp, setLspRoot, attachModel, didSave, documentSymbols, symbolKindLabel, type Problem, type Sym } from './lsp'

declare global { interface Window { api: Api } }
const api = window.api
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const isMac = navigator.platform.toLowerCase().includes('mac')
document.body.classList.add(isMac ? 'mac' : 'win')
fillIcons()
$('k-new').textContent = isMac ? '⌘⇧N' : 'Ctrl+Shift+N'
$('k-find').textContent = isMac ? '⌘⇧F' : 'Ctrl+Shift+F'
$('k-build').textContent = isMac ? '⌘⇧B' : 'Ctrl+Shift+B'
$('k-nav').textContent = isMac ? '⌘⌥← / ⌘⌥→' : 'Ctrl+Alt+← / →'
$('k-save').textContent = isMac ? '⌘S' : 'Ctrl+S'

;(self as any).MonacoEnvironment = {
  getWorker(_: string, label: string) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  }
}

// Window chrome: keep the toolbar clear of the native buttons at any zoom, and close the gap when they're hidden (fullscreen).
function layoutChrome(): void { document.documentElement.style.setProperty('--zoom', String(api.getZoom() || 1)) }
window.addEventListener('resize', layoutChrome)
api.onFullscreen((fs) => { document.body.classList.toggle('fs', fs); layoutChrome() })
void api.isFullscreen().then((fs) => document.body.classList.toggle('fs', fs))
layoutChrome()

// ---------- state ----------
let root: string | null = null
let git: ReturnType<typeof initGit> | undefined
type Recent = { path: string; at: number }
type ProjectSession = { files: string[]; pinned?: string[]; activeFile: string | null; expanded: string[] }
let recents: Recent[] = []
let projectSessions: Record<string, ProjectSession> = {}
// New Project dialog: last location, template and Git choice.
let newProjectPrefs: { parent?: string; template?: string; git?: boolean } = {}
const editor = monaco.editor.create($('editor'), {
  theme: 'ide-dark',
  automaticLayout: true,
  minimap: { enabled: false },
  fontFamily: "'JetBrains Mono', Menlo, Consolas, monospace",
  fontSize: 13,
  lineHeight: 22,
  padding: { top: 8 },
  scrollBeyondLastLine: false,
  smoothScrolling: true,
  cursorSmoothCaretAnimation: 'on',
  renderLineHighlight: 'all',
  guides: { indentation: true, bracketPairs: true },
  bracketPairColorization: { enabled: true },
  fixedOverflowWidgets: true,
  // IntelliSense feel: colour by meaning, docs beside the list, keep recently used items on top.
  'semanticHighlighting.enabled': true,
  suggest: { showStatusBar: true, preview: true, localityBonus: true, snippetsPreventQuickSuggestions: false },
  suggestSelection: 'recentlyUsedByPrefix',
  parameterHints: { enabled: true, cycle: true },
  lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.On },
  occurrencesHighlight: 'singleFile',
  glyphMargin: true, // breakpoint gutter
  // The context menu is rendered in a shadow DOM by default, which lost our theme styling (transparent menu).
  useShadowDOM: false,
  model: null
})
// Dev aid: lets IDE_EVAL test scripts drive the editor.
;(window as any).__ide = { editor }
type Doc = { path: string; model: monaco.editor.ITextModel; dirty: boolean; pinned: boolean }
const docs = new Map<string, Doc>()
let active: Doc | null = null
const md = new MarkdownIt({ html: false })

const setStatus = (s: string) => ($('status-msg').textContent = s)
const LANG_LABEL: Record<string, string> = { csharp: 'C#', cpp: 'C++', c: 'C', markdown: 'Markdown', plaintext: 'Plain text', json: 'JSON', xml: 'XML', typescript: 'TypeScript', javascript: 'JavaScript' }

// ---------- session persistence ----------
let restoring = false
let persistTimer: number | undefined
// Other Forge windows save to the same profile, so what is shared (recent projects, per-project sessions, settings,
// breakpoints) is merged with the saved copy instead of overwritten: this window only replaces what it changed.
const touchedSessions = new Set<string>()
const removedRecents = new Set<string>()
let settingsSeen = ''
function snapshotProject(): void {
  if (!root) return
  projectSessions[root] = { files: [...docs.keys(), ...poppedFiles()], pinned: pinnedPaths(), activeFile: active?.path ?? null, expanded: [...expanded] }
  touchedSessions.add(root)
}
const underRoot = (p: string) => !!root && (p === root || p.startsWith(root + '/') || p.startsWith(root + '\\'))
function mergeShared(disk: Record<string, any>): void {
  if (Array.isArray(disk.recents)) {
    const at = new Map(recents.map((r) => [r.path, r.at]))
    for (const r of disk.recents) if (r && typeof r.path === 'string' && !removedRecents.has(r.path)) at.set(r.path, Math.max(at.get(r.path) ?? 0, Number(r.at) || 0))
    recents = [...at].map(([path, t]) => ({ path, at: t })).sort((a, b) => b.at - a.at).slice(0, 20)
  }
  if (disk.projectSessions && typeof disk.projectSessions === 'object') {
    const mine = projectSessions
    projectSessions = { ...mine, ...disk.projectSessions }
    for (const k of touchedSessions) if (mine[k]) projectSessions[k] = mine[k]
  }
  if (disk.settings && JSON.stringify(settings) === settingsSeen) {
    const theirs = JSON.stringify({ ...settings, ...sanitize(disk.settings) })
    if (theirs !== settingsSeen) { Object.assign(settings, sanitize(disk.settings)); settingsSeen = JSON.stringify(settings); applyAll() }
  }
  if (disk.breakpoints && typeof disk.breakpoints === 'object') {
    dbg.restore(Object.fromEntries(Object.entries(disk.breakpoints).filter(([p]) => !underRoot(p))) as any)
  }
}
async function syncShared(): Promise<void> {
  if (restoring) return
  mergeShared(await api.getState().catch(() => ({})))
}
window.addEventListener('focus', () => void syncShared())
function persist(): void {
  if (restoring) return
  clearTimeout(persistTimer)
  persistTimer = window.setTimeout(async () => {
    snapshotProject()
    const disk: Record<string, any> = await api.getState().catch(() => ({}))
    mergeShared(disk)
    touchedSessions.clear()
    settingsSeen = JSON.stringify(settings)
    const others = disk.breakpoints && typeof disk.breakpoints === 'object' ? Object.entries(disk.breakpoints).filter(([p]) => !underRoot(p)) : []
    const breakpoints = { ...Object.fromEntries(others), ...Object.fromEntries(Object.entries(dbg.collect()).filter(([p]) => underRoot(p) || !disk.breakpoints)) }
    api.setState({
      recents, projectSessions, newProjectPrefs,
      folder: root,
      files: [...docs.keys(), ...poppedFiles()],
      pinned: pinnedPaths(),
      activeFile: active?.path ?? null,
      expanded: [...expanded],
      layout: getLayout(),
      breakpoints,
      watches: dbg.watches,
      settings,
      treeView, scriptsOnly,
      previewOpen: previewWanted,
      previewRatio
    })
  }, 300)
}

// ---------- editor tabs ----------
const TAB_MIME = 'application/x-editortab'
const pinnedPaths = () => [...docs.values()].filter((d) => d.pinned).map((d) => d.path)
// Pinned tabs always sit at the front of the strip; this keeps the map in that order without disturbing anything else.
function normalizeOrder(): void {
  const all = [...docs.values()]
  docs.clear()
  for (const d of [...all.filter((x) => x.pinned), ...all.filter((x) => !x.pinned)]) docs.set(d.path, d)
}
function setPinned(d: Doc, on: boolean): void {
  if (d.pinned === on) return
  d.pinned = on
  // A newly pinned tab joins the end of the pinned group; an unpinned one becomes the first unpinned tab.
  const rest = [...docs.values()].filter((x) => x !== d)
  const at = rest.filter((x) => x.pinned).length
  rest.splice(at, 0, d)
  docs.clear()
  for (const x of rest) docs.set(x.path, x)
  renderTabs(); persist()
}
function reorderDocs(from: string, target: string, where: 'before' | 'after'): void {
  if (from === target || !docs.has(from)) return
  const entries = [...docs.entries()].filter(([k]) => k !== from)
  const i = entries.findIndex(([k]) => k === target)
  entries.splice(where === 'before' ? i : i + 1, 0, [from, docs.get(from)!])
  docs.clear()
  for (const [k, v] of entries) docs.set(k, v)
  // Dropping a tab into the pinned group pins it, and dragging a pinned one out unpins it.
  const moved = docs.get(from)!, tgt = docs.get(target)
  if (tgt) moved.pinned = tgt.pinned
  normalizeOrder()
  renderTabs(); persist()
}
// Closes the given tabs, asking first when any of them has unsaved edits.
async function closeDocs(list: Doc[]): Promise<void> {
  list = list.filter((d) => docs.get(d.path) === d)
  if (!list.length) return
  const dirty = list.filter((d) => d.dirty)
  if (dirty.length) {
    const names = dirty.map((d) => baseName(d.path))
    const shown = names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')
    const title = dirty.length === 1 ? `Discard changes to ${names[0]}?` : `Discard changes to ${dirty.length} files?`
    if (!(await confirmBox(title, `Unsaved edits in ${shown} will be lost.`, 'Discard'))) return
  }
  // Close the others first so the active tab is replaced only once, by whatever is left.
  for (const d of list.filter((x) => x !== active)) if (docs.get(d.path) === d) closeDoc(d)
  if (active && list.includes(active)) closeDoc(active)
}
const closeAll = (includePinned: boolean) => closeDocs([...docs.values()].filter((d) => includePinned || !d.pinned))
const closeOthers = (keep: Doc) => closeDocs([...docs.values()].filter((d) => d !== keep && !d.pinned))
function closeToRight(of: Doc): Promise<void> {
  const all = [...docs.values()]
  return closeDocs(all.slice(all.indexOf(of) + 1).filter((d) => !d.pinned))
}
// Middle-click closes. Handled on mouseup (auxclick is unreliable in WebKit), and the mousedown default is
// suppressed so Windows does not start autoscroll. Pinned tabs ignore it so they are not closed by accident.
function middleClickCloses(el: HTMLElement, d: Doc, after?: () => void): void {
  let armed = false
  el.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); armed = true } })
  el.addEventListener('mouseleave', () => { armed = false })
  el.addEventListener('mouseup', (e) => {
    if (e.button !== 1 || !armed) return
    armed = false
    e.preventDefault(); e.stopPropagation()
    if (!d.pinned) void closeDocs([d]).then(() => after?.())
  })
}
function tabMenu(x: number, y: number, d: Doc): void {
  const all = [...docs.values()]
  const unpinnedOthers = all.some((o) => o !== d && !o.pinned)
  const right = all.slice(all.indexOf(d) + 1).some((o) => !o.pinned)
  showMenu(x, y, [
    { label: d.pinned ? 'Unpin Tab' : 'Pin Tab', run: () => setPinned(d, !d.pinned) },
    ...(api.popoutOpen ? [{ label: 'Open in New Window', run: () => void popOutFile(d) }] : []),
    { sep: true, label: '' },
    { label: 'Close', run: () => void closeDocs([d]) },
    { label: 'Close Others', run: () => void closeOthers(d), disabled: !unpinnedOthers },
    { label: 'Close to the Right', run: () => void closeToRight(d), disabled: !right },
    { label: 'Close All Unpinned', run: () => void closeAll(false), disabled: !all.some((o) => !o.pinned) },
    { label: 'Close All', run: () => void closeAll(true), danger: true }
  ])
}
function renderTabs(): void {
  const tabs = $('tabs')
  tabs.innerHTML = ''
  for (const d of docs.values()) {
    const el = document.createElement('div')
    el.className = 'tab' + (d === active ? ' active' : '') + (d.dirty ? ' dirty' : '') + (d.pinned ? ' pinned' : '')
    el.title = d.path
    const name = document.createElement('span')
    name.textContent = baseName(d.path)
    const x = document.createElement('span')
    x.className = 'tclose'
    if (d.pinned) {
      x.innerHTML = ICONS.pin
      x.title = 'Unpin'
      x.onclick = (e) => { e.stopPropagation(); setPinned(d, false) }
    } else {
      x.innerHTML = ICONS.close
      x.title = 'Close'
      x.onclick = (e) => { e.stopPropagation(); void closeDocs([d]) }
    }
    el.append(fileBadge(baseName(d.path)), name, x)
    el.onclick = () => activate(d)
    middleClickCloses(el, d)
    el.oncontextmenu = (e) => { e.preventDefault(); tabMenu(e.clientX, e.clientY, d) }
    el.draggable = true
    el.ondragstart = (e) => { e.dataTransfer!.setData(TAB_MIME, d.path); e.dataTransfer!.effectAllowed = 'move' }
    const side = (e: DragEvent) => (e.clientX >= el.getBoundingClientRect().left + el.offsetWidth / 2 ? 'after' : 'before')
    el.ondragover = (e) => {
      if (!e.dataTransfer?.types.includes(TAB_MIME)) return
      e.preventDefault()
      el.classList.toggle('drop-before', side(e) === 'before')
      el.classList.toggle('drop-after', side(e) === 'after')
    }
    el.ondragleave = () => el.classList.remove('drop-before', 'drop-after')
    el.ondrop = (e) => {
      e.preventDefault()
      el.classList.remove('drop-before', 'drop-after')
      reorderDocs(e.dataTransfer!.getData(TAB_MIME), d.path, side(e))
    }
    tabs.appendChild(el)
  }
  $('tabs-list').hidden = docs.size === 0
  $('tabs-list').title = `Open files (${docs.size})`
  $('welcome').classList.toggle('gone', docs.size > 0)
  tabs.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
// Wheel over the tab strip scrolls it sideways, so tabs that overflow can be reached without the dropdown.
$('tabs').addEventListener('wheel', (e) => {
  const t = $('tabs')
  if (t.scrollWidth <= t.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
  e.preventDefault(); t.scrollLeft += e.deltaY
}, { passive: false })

// ---------- open files dropdown ----------
function relDir(p: string): string {
  const dir = dirName(p)
  if (root && underRoot(dir)) return dir.slice(root.length).replace(/^[\\/]+/, '')
  return dir
}
function openFilesMenu(): void {
  const btn = $('tabs-list')
  const pop = document.createElement('div')
  pop.className = 'ctxmenu openfiles'
  const filter = document.createElement('input')
  filter.className = 'of-filter'
  filter.placeholder = 'Filter open files'
  filter.spellcheck = false
  const list = document.createElement('div')
  list.className = 'of-list'
  const foot = document.createElement('div')
  foot.className = 'of-foot'
  pop.append(filter, list, foot)
  let rows: Doc[] = []
  let sel = 0
  const done = () => { closeMenu(); btn.classList.remove('on') }
  const render = () => {
    if (!docs.size) { done(); return }
    const q = filter.value.trim().toLowerCase()
    rows = [...docs.values()].filter((d) => !q || d.path.toLowerCase().includes(q))
    sel = Math.max(0, Math.min(sel, rows.length - 1))
    list.innerHTML = ''
    rows.forEach((d, i) => {
      const r = document.createElement('div')
      r.className = 'of-row' + (d === active ? ' active' : '') + (i === sel ? ' sel' : '') + (d.dirty ? ' dirty' : '')
      r.title = d.path
      const name = document.createElement('span'); name.className = 'of-name'; name.textContent = baseName(d.path)
      const dir = document.createElement('span'); dir.className = 'of-dir'; dir.textContent = relDir(d.path)
      const pin = document.createElement('span')
      pin.className = 'of-btn of-pin' + (d.pinned ? ' on' : '')
      pin.innerHTML = ICONS.pin
      pin.title = d.pinned ? 'Unpin' : 'Pin'
      pin.onclick = (e) => { e.stopPropagation(); setPinned(d, !d.pinned); render() }
      const x = document.createElement('span')
      x.className = 'of-btn of-close'
      x.innerHTML = ICONS.close
      x.title = 'Close'
      x.onclick = (e) => { e.stopPropagation(); void closeDocs([d]).then(render) }
      r.append(fileBadge(baseName(d.path)), name, dir, pin, x)
      r.onclick = () => { done(); activate(d); editor.focus() }
      r.onmousemove = () => { if (sel !== i) { sel = i; list.querySelectorAll('.of-row').forEach((n, j) => n.classList.toggle('sel', j === i)) } }
      middleClickCloses(r, d, render)
      list.appendChild(r)
    })
    if (!rows.length) { const e = document.createElement('div'); e.className = 'of-empty'; e.textContent = 'No matching files'; list.appendChild(e) }
    list.querySelector('.of-row.sel')?.scrollIntoView({ block: 'nearest' })
    foot.innerHTML = ''
    const unpinned = [...docs.values()].some((d) => !d.pinned)
    const mk = (label: string, run: () => Promise<void>, enabled = true, danger = false) => {
      const b = document.createElement('button')
      b.className = 'chip' + (danger ? ' danger' : '')
      b.textContent = label
      b.disabled = !enabled
      b.onclick = () => void run().then(render)
      foot.appendChild(b)
    }
    mk('Close Unpinned', () => closeAll(false), unpinned)
    mk('Close All', () => closeAll(true), true, true)
  }
  filter.oninput = () => { sel = 0; render() }
  filter.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (rows.length) { sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length; render() }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const d = rows[sel]
      if (d) { done(); activate(d); editor.focus() }
    } else if (e.key === 'Escape') { e.preventDefault(); done(); editor.focus() }
    e.stopPropagation()
  }
  sel = Math.max(0, [...docs.values()].indexOf(active!))
  render()
  const r = btn.getBoundingClientRect()
  showPopup(pop, r.right, r.bottom + 4, { alignRight: true })
  btn.classList.add('on')
  // The popup is dismissed by ui.ts on outside clicks; keep the button state in step with it.
  new MutationObserver((_, obs) => { if (!pop.isConnected) { btn.classList.remove('on'); openFilesClosedAt = performance.now(); obs.disconnect() } }).observe(document.body, { childList: true })
  filter.focus()
}
// Pressing the button while the list is open closes it on mousedown (outside click), so the click that follows must not reopen it.
let openFilesClosedAt = 0
$('tabs-list').onclick = () => {
  if (document.querySelector('.openfiles')) { closeMenu(); return }
  if (performance.now() - openFilesClosedAt < 400) return
  openFilesMenu()
}
function updateCrumbs(): void {
  const el = $('sb-crumbs')
  el.innerHTML = ''
  if (!root) return
  const parts = [baseName(root)]
  if (active && active.path.startsWith(root)) parts.push(...active.path.slice(root.length).split(/[\\/]/).filter(Boolean))
  parts.forEach((p, i) => {
    if (i) { const sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '›'; el.appendChild(sep) }
    if (active && i === parts.length - 1) el.appendChild(fileBadge(p))
    const t = document.createElement('span'); t.textContent = p; el.appendChild(t)
  })
}
function updateStatusBar(): void {
  const m = editor.getModel()
  if (!m || !active) { for (const id of ['sb-pos', 'sb-lang', 'sb-eol', 'sb-indent']) $(id).textContent = ''; return }
  const pos = editor.getPosition()
  $('sb-pos').textContent = pos ? `${pos.lineNumber}:${pos.column}` : ''
  const lang = m.getLanguageId()
  $('sb-lang').textContent = LANG_LABEL[lang] ?? monaco.languages.getLanguages().find((l) => l.id === lang)?.aliases?.[0] ?? lang
  $('sb-eol').textContent = m.getEOL() === '\r\n' ? 'CRLF' : 'LF'
  const o = m.getOptions()
  $('sb-indent').textContent = o.insertSpaces ? `${o.tabSize} spaces` : 'Tab'
}
editor.onDidChangeCursorPosition(updateStatusBar)
function markTreeSelection(): void {
  git?.colorTree()
  document.querySelectorAll('#tree .node.sel').forEach((n) => n.classList.remove('sel'))
  if (!active) return
  for (const n of document.querySelectorAll<HTMLElement>('#tree .node[data-path]'))
    if (n.dataset.path === active.path) { n.classList.add('sel'); n.scrollIntoView({ block: 'nearest' }) }
}
function activate(d: Doc): void {
  active = d
  persist()
  editor.setModel(d.model)
  renderTabs()
  setStatus('')
  updateCrumbs()
  updateStatusBar()
  markTreeSelection()
  updatePreview()
  navRecord()
}
function closeDoc(d: Doc): void {
  docs.delete(d.path)
  persist()
  api.unwatch(d.path)
  d.model.dispose()
  if (active === d) {
    active = null
    const next = [...docs.values()].pop()
    if (next) activate(next)
    else { editor.setModel(null); renderTabs(); updateCrumbs(); updateStatusBar(); markTreeSelection(); updatePreview() }
  } else renderTabs()
}
// `restore` reopens a file with unsaved edits (from a pop-out window that closed) instead of reading it from disk.
async function openFile(path: string, restore?: { text: string }): Promise<void> {
  const existing = docs.get(path)
  if (existing) return activate(existing)
  // In its own window: show that one. Throwing stops callers from moving this window's cursor for a file it doesn't show.
  const popped = popoutOf(path)
  if (popped) { api.popoutFocus?.(popped); setStatus(`${baseName(path)} is open in its own window`); throw new Error('open in its own window') }
  const text = restore ? restore.text : await api.readFile(path)
  const model = monaco.editor.createModel(text, langFor(path), monaco.Uri.file(path))
  const d: Doc = { path, model, dirty: !!restore, pinned: false }
  model.updateOptions({ tabSize: settings.tabSize, insertSpaces: insertSpacesFor(model.getLanguageId(), settings.insertSpaces) })
  let saveTimer: number | undefined
  model.onDidChangeContent(() => {
    if (!d.dirty) { d.dirty = true; renderTabs() }
    if (d === active) updatePreview()
    if (settings.autoSave === 'delay') { clearTimeout(saveTimer); saveTimer = window.setTimeout(() => { if (d.dirty && docs.get(d.path) === d) void save(d) }, settings.autoSaveDelay) }
  })
  docs.set(path, d)
  api.watch(path)
  dbg.attachModel(path, model)
  attachModel(model)
  activate(d)
}
async function prepareForSave(d: Doc): Promise<void> {
  const m = d.model
  if (settings.formatOnSave && d === active) {
    try { await Promise.race([editor.getAction('editor.action.formatDocument')?.run(), new Promise((r) => setTimeout(r, 3000))]) } catch { /* no formatter */ }
  }
  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = []
  if (settings.trimTrailingWhitespace) {
    for (let n = 1; n <= m.getLineCount(); n++) {
      const t = m.getLineContent(n), trimmed = t.replace(/[ \t]+$/, '')
      if (trimmed.length !== t.length) edits.push({ range: new monaco.Range(n, trimmed.length + 1, n, t.length + 1), text: '' })
    }
  }
  const last = m.getLineCount()
  if (settings.insertFinalNewline && m.getValueLength() > 0 && m.getLineContent(last) !== '')
    edits.push({ range: new monaco.Range(last, m.getLineMaxColumn(last), last, m.getLineMaxColumn(last)), text: m.getEOL() })
  if (edits.length) m.pushEditOperations([], edits, () => null)
}
async function save(d: Doc | null = active): Promise<void> {
  if (!d) return
  await prepareForSave(d)
  await api.writeFile(d.path, d.model.getValue())
  d.dirty = false
  didSave(d.model)
  renderTabs()
  setStatus(`Saved ${d.path}`)
  void git?.refresh()
}
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save())

// ---------- reload on external change ----------
api.onFileChanged(async (path) => {
  const d = docs.get(path)
  if (!d) return
  let text: string
  try { text = await api.readFile(path) } catch { return }
  if (text === d.model.getValue()) return
  if (d.dirty) { setStatus(`${baseName(path)} changed on disk (you have unsaved edits)`); return }
  d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text }], () => null)
  d.dirty = false
  renderTabs()
  setStatus(`Reloaded ${baseName(path)} (changed on disk)`)
})

// ---------- go-to-definition across files ----------
monaco.editor.registerEditorOpener({
  openCodeEditor(_src, resource, sel) {
    if (active && resource.toString() === active.model.uri.toString()) return false
    openFile(resource.fsPath).then(() => {
      if (!sel) return
      if ('startLineNumber' in sel) { editor.setSelection(sel); editor.revealRangeInCenter(sel) }
      else { editor.setPosition(sel); editor.revealPositionInCenter(sel) }
      editor.focus()
    })
    return true
  }
})

// ---------- markdown preview ----------
// The preview pane only ever appears for Markdown files, and only when the user turned it on.
let previewWanted = false
// Share of the editor row the preview takes; dragged with the splitter between editor and preview.
let previewRatio = 0.5
function updatePreview(): void {
  const pv = $('preview')
  const isMd = active?.model.getLanguageId() === 'markdown'
  const show = previewWanted && isMd
  pv.hidden = !show
  $('preview-split').hidden = !show
  pv.style.flexBasis = (previewRatio * 100).toFixed(2) + '%'
  const btn = $<HTMLButtonElement>('toggle-preview')
  btn.disabled = !isMd
  btn.classList.toggle('on', show)
  if (show) pv.innerHTML = DOMPurify.sanitize(md.render(active!.model.getValue()))
}
$('toggle-preview').onclick = () => { previewWanted = !previewWanted; updatePreview(); persist() }
{
  const sp = $('preview-split')
  const setRatio = (r: number) => { previewRatio = Math.max(0.15, Math.min(r, 0.85)); $('preview').style.flexBasis = (previewRatio * 100).toFixed(2) + '%' }
  sp.addEventListener('mousedown', (down) => {
    down.preventDefault()
    const row = $('editor-row').getBoundingClientRect()
    document.body.classList.add('dragging-split'); sp.classList.add('dragging')
    const move = (e: MouseEvent) => setRatio((row.right - e.clientX) / row.width)
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      document.body.classList.remove('dragging-split'); sp.classList.remove('dragging')
      persist()
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  })
  sp.addEventListener('dblclick', () => { setRatio(0.5); persist() })
}

// ---------- file explorer ----------
const expanded = new Set<string>()
type DirEntry = { name: string; path: string; isDir: boolean }
type DirOpts = { hide?: Set<string>; append?: boolean; keep?: (e: DirEntry) => boolean }
async function renderDir(dir: string, container: HTMLElement, depth = 0, opts: DirOpts = {}): Promise<void> {
  if (!opts.append) container.innerHTML = ''
  for (const e of (await api.readDir(dir)).filter((x) => !opts.hide?.has(x.name) && (!opts.keep || opts.keep(x)))) {
    const row = document.createElement('div')
    row.className = 'node'
    row.style.paddingLeft = depth * 14 + 4 + 'px'
    row.dataset.path = e.path
    if (e.isDir) row.dataset.dir = '1'
    const chev = document.createElement('span'); chev.className = 'chev'
    const name = document.createElement('span'); name.textContent = e.name
    container.appendChild(row)
    if (e.isDir) {
      const fico = document.createElement('span'); fico.className = 'fico'; fico.innerHTML = ICONS.folder
      const kids = document.createElement('div')
      container.appendChild(kids)
      const setChev = () => { chev.innerHTML = expanded.has(e.path) ? ICONS.chevronDown : ICONS.chevronRight }
      setChev()
      row.append(chev, fico, name)
      row.onclick = async () => {
        if (expanded.has(e.path)) { expanded.delete(e.path); kids.innerHTML = '' }
        else { expanded.add(e.path); await renderDir(e.path, kids, depth + 1, { hide: opts.hide, keep: opts.keep }); markTreeSelection() }
        setChev()
        persist()
      }
      if (expanded.has(e.path)) await renderDir(e.path, kids, depth + 1, { hide: opts.hide, keep: opts.keep })
    } else {
      row.append(chev, fileBadge(e.name), name)
      row.onclick = () => openFile(e.path)
    }
  }
  if (depth === 0) markTreeSelection()
}
// ---------- solution explorer ----------
let treeView: 'solution' | 'files' = 'solution'
let hasSolution = false
const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, '')
const countProjects = (n: SolNode): number => (n.kind === 'project' ? 1 : n.children.reduce((a, c) => a + countProjects(c), 0))

async function vrow(container: HTMLElement, depth: number, o: {
  key?: string; label: string; sub?: string; icon: HTMLElement | string; project?: string
  lazy?: (kids: HTMLElement, depth: number) => Promise<void>; onClick?: () => void
}): Promise<void> {
  const row = document.createElement('div')
  row.className = 'node'
  row.style.paddingLeft = depth * 14 + 4 + 'px'
  const chev = document.createElement('span'); chev.className = 'chev'
  let ico: HTMLElement
  if (typeof o.icon === 'string') { ico = document.createElement('span'); ico.className = 'fico'; ico.innerHTML = o.icon } else ico = o.icon
  const label = document.createElement('span'); label.textContent = o.label
  row.append(chev, ico, label)
  if (o.project) { row.dataset.project = o.project }
  if (o.sub) { const sub = document.createElement('span'); sub.className = 'dim'; sub.textContent = '· ' + o.sub; row.append(sub) }
  container.appendChild(row)
  if (!o.lazy) { if (o.onClick) row.onclick = o.onClick; return }
  const key = o.key!
  const kids = document.createElement('div')
  container.appendChild(kids)
  const setChev = () => { chev.innerHTML = expanded.has(key) ? ICONS.chevronDown : ICONS.chevronRight }
  setChev()
  row.onclick = async () => {
    if (expanded.has(key)) { expanded.delete(key); kids.innerHTML = '' }
    else { expanded.add(key); await o.lazy!(kids, depth + 1); markTreeSelection() }
    setChev(); persist()
  }
  if (expanded.has(key)) await o.lazy(kids, depth + 1)
}

async function renderProject(n: SolNode, kids: HTMLElement, d: number): Promise<void> {
  kids.innerHTML = ''
  await vrow(kids, d, { key: 'dep:' + n.id, label: 'Dependencies', icon: ICONS.deps, lazy: async (k, dd) => {
    k.innerHTML = ''
    const info = await api.solutionProject(n.path!)
    if (info.tfm) await vrow(k, dd, { label: info.tfm, icon: ICONS.solution })
    if (info.packages.length) await vrow(k, dd, { key: 'pkg:' + n.id, label: 'Packages', sub: String(info.packages.length), icon: ICONS.package, lazy: async (pk, d3) => {
      pk.innerHTML = ''
      for (const p of info.packages) await vrow(pk, d3, { label: p.name, sub: p.version, icon: ICONS.package })
    } })
    if (info.projects.length) await vrow(k, dd, { key: 'prj:' + n.id, label: 'Projects', sub: String(info.projects.length), icon: ICONS.deps, lazy: async (pk, d3) => {
      pk.innerHTML = ''
      for (const p of info.projects) await vrow(pk, d3, { label: p.name, icon: fileBadge('x.cs') })
    } })
    if (!info.tfm && !info.packages.length && !info.projects.length) await vrow(k, dd, { label: '(none)', icon: '' })
  } })
  try { await renderDir(dirName(n.path!), kids, d, { hide: new Set(['bin', 'obj', '.vs']), append: true }) }
  catch { await vrow(kids, d, { label: 'Project folder not found', icon: '' }) }
}
async function renderSolutionNode(n: SolNode, container: HTMLElement, depth: number): Promise<void> {
  if (n.kind === 'project') {
    await vrow(container, depth, { key: 'sol:' + n.id, label: n.name, icon: fileBadge('x.cs'), project: n.path, lazy: (kids, d) => renderProject(n, kids, d) })
    return
  }
  const count = countProjects(n)
  await vrow(container, depth, {
    key: 'sol:' + n.id, label: n.name, sub: `${count} project${count === 1 ? '' : 's'}`,
    icon: n.kind === 'solution' ? ICONS.solution : ICONS.folder,
    lazy: async (kids, d) => { kids.innerHTML = ''; for (const c of n.children) await renderSolutionNode(c, kids, d) }
  })
}
// ---------- explorer search + "scripts only" filter ----------
// One walk of the project (skipping generated folders) feeds both the search box and the scripts filter.
let scriptsOnly = false
type FileIndex = {
  root: string; unity: boolean; files: { path: string; name: string; rel: string }[]; scriptDirs: Set<string>
  sources: Set<string> | null; origin: string // sources: what the solution / CMake build compiles (sourceKey form)
}
let fileIndex: Promise<FileIndex> | null = null
const INDEX_SKIP = new Set(['Library', 'Temp', 'Logs', 'obj', 'bin', '.vs', '.idea', '.vscode', 'UserSettings', 'build', 'dist', 'out', 'target', 'node_modules', '.git', 'MemoryCaptures', 'Recordings'])
const SCRIPT_EXT = /\.(cs|cpp|cc|cxx|c|h|hpp|hh|ts|tsx|js|jsx|py|rs|go|java|kt|swift|lua|shader|hlsl|cginc)$/i
async function buildIndex(base: string): Promise<FileIndex> {
  const sep = base.includes('\\') ? '\\' : '/'
  const unity = await api.pathExists(base + sep + 'ProjectSettings' + sep + 'ProjectVersion.txt')
  const ix: FileIndex = { root: base, unity, files: [], scriptDirs: new Set(), sources: null, origin: '' }
  let queue = [base]
  while (queue.length && ix.files.length < 40000) {
    const batch = queue.splice(0, 16)
    const lists = await Promise.all(batch.map(async (d) => {
      const list = await api.readDir(d).catch(() => [] as DirEntry[])
      // A nested git worktree (e.g. .claude/worktrees/agent-…) is a second checkout of this repo: indexing it would
      // list every file twice. Its .git is a file pointing into the main repo's .git/worktrees/.
      const git = d !== base && list.find((e) => e.name === '.git' && !e.isDir)
      if (git && /[\\/]worktrees[\\/]/.test(await api.readFile(git.path).catch(() => ''))) return [] as DirEntry[]
      return list
    }))
    for (const list of lists) for (const e of list) {
      if (e.isDir) { if (!INDEX_SKIP.has(e.name)) queue.push(e.path); continue }
      if (unity && /\.meta$/i.test(e.name)) continue
      ix.files.push({ path: e.path, name: e.name, rel: e.path.slice(base.length + 1) })
    }
  }
  // Prefer the files the solution / CMakeLists actually build; with no project system, fall back to a guess by extension.
  const ps = await projectSources(api, base, ix.files.map((f) => f.path)).catch(() => null)
  if (ps) { ix.sources = ps.files; ix.origin = ps.origin.join(' + ') }
  for (const f of ix.files) if (isScriptFile(ix, f.path)) {
    let d = dirName(f.path)
    while (d.length >= base.length && !ix.scriptDirs.has(d)) { ix.scriptDirs.add(d); d = dirName(d) }
  }
  return ix
}
const getIndex = (): Promise<FileIndex> => (fileIndex && root ? fileIndex : (fileIndex = buildIndex(root!)))
// Without a project system: in a Unity project "your scripts" are the C# files under Assets; packages and engine code are not yours.
const isScriptFile = (ix: FileIndex, path: string) => ix.sources
  ? ix.sources.has(sourceKey(path))
  : ix.unity ? /\.cs$/i.test(path) && isUnder(path, ix.root + (ix.root.includes('\\') ? '\\' : '/') + 'Assets') : SCRIPT_EXT.test(path)
let searchToken = 0
async function renderSearch(query: string): Promise<void> {
  const token = ++searchToken
  const tree = $('tree')
  const ix = await getIndex()
  if (token !== searchToken || ix.root !== root) return
  const q = query.toLowerCase()
  const hits: { f: FileIndex['files'][number]; rank: number }[] = []
  for (const f of ix.files) {
    if (scriptsOnly && !isScriptFile(ix, f.path)) continue
    const n = f.name.toLowerCase()
    const rank = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : f.rel.toLowerCase().includes(q) ? 3 : -1
    if (rank >= 0) hits.push({ f, rank })
  }
  hits.sort((a, b) => a.rank - b.rank || a.f.name.localeCompare(b.f.name) || a.f.rel.localeCompare(b.f.rel))
  tree.innerHTML = ''
  for (const { f } of hits.slice(0, 300)) {
    const row = document.createElement('div'); row.className = 'node'; row.style.paddingLeft = '6px'; row.dataset.path = f.path; row.title = f.rel
    const name = document.createElement('span'); name.textContent = f.name
    const rel = document.createElement('span'); rel.className = 'rel'; rel.textContent = dirName(f.rel) === f.rel ? '' : dirName(f.rel)
    row.append(fileBadge(f.name), name, rel)
    row.onclick = () => openFile(f.path)
    tree.appendChild(row)
  }
  if (!hits.length) tree.innerHTML = `<div class="tree-empty">No ${scriptsOnly ? 'scripts' : 'files'} match.</div>`
  else if (hits.length > 300) { const more = document.createElement('div'); more.className = 'tree-empty'; more.textContent = `Showing 300 of ${hits.length} matches.`; tree.appendChild(more) }
  markTreeSelection()
}
async function renderTree(keepIndex = false): Promise<void> {
  if (!root) return
  const tree = $('tree')
  if (!keepIndex) fileIndex = null
  $('tree-scripts').classList.toggle('on', scriptsOnly)
  if (fileIndex) void fileIndex.then((ix) => { $('tree-scripts').title = ix.origin ? `Show only the sources built by ${ix.origin}` : 'Show only your scripts' })
  const query = $<HTMLInputElement>('tree-search').value.trim()
  if (query) { await renderSearch(query); renderDocks(); return }
  searchToken++
  if (scriptsOnly) {
    const ix = await getIndex()
    if (ix.root !== root) return
    const sep = root.includes('\\') ? '\\' : '/'
    const assets = root + sep + 'Assets'
    // Unity: start at Assets when every script lives there, as it does unless the solution also covers local packages.
    const base = ix.unity && [...ix.scriptDirs].every((d) => d === root || isUnder(d, assets)) ? assets : root
    tree.innerHTML = ''
    if (!ix.scriptDirs.size) tree.innerHTML = '<div class="tree-empty">No scripts found in this project.</div>'
    else await renderDir(base, tree, 0, { keep: (e) => (e.isDir ? ix.scriptDirs.has(e.path) : isScriptFile(ix, e.path)) })
    renderDocks()
    return
  }
  hasSolution = false
  if (treeView === 'solution') {
    const sol = await api.solutionLoad(root)
    if (sol.tree) {
      hasSolution = true
      if (![...expanded].some((k) => k.startsWith('sol:'))) expanded.add('sol:' + sol.tree.id)
      tree.innerHTML = ''
      await renderSolutionNode(sol.tree, tree, 0)
      markTreeSelection()
      renderDocks()
      return
    }
  }
  await renderDir(root, tree)
  renderDocks()
}
async function toggleTreeView(): Promise<void> {
  treeView = treeView === 'solution' ? 'files' : 'solution'
  await renderTree()
  if (treeView === 'solution' && !hasSolution) setStatus('No solution or project file found — showing files')
  persist()
}
const refreshExplorer = () => renderTree()
{
  let t: ReturnType<typeof setTimeout> | undefined
  const input = $<HTMLInputElement>('tree-search')
  input.oninput = () => { clearTimeout(t); t = setTimeout(() => void renderTree(true), 120) }
  input.onkeydown = (e) => {
    if (e.key === 'Escape') { input.value = ''; void renderTree(true) }
    else if (e.key === 'Enter') $('tree').querySelector<HTMLElement>('.node[data-path]:not([data-dir])')?.click()
  }
  $('tree-scripts').onclick = () => { scriptsOnly = !scriptsOnly; void renderTree(true); persist() }
}

// ---------- explorer context menu / file operations ----------
const childPath = (dir: string, name: string) => dir + (dir.includes('\\') && !dir.includes('/') ? '\\' : '/') + name
const isUnder = (p: string, dir: string) => p === dir || p.startsWith(dir + '/') || p.startsWith(dir + '\\')
function closeUnder(path: string): number {
  const hit = [...docs.values()].filter((d) => isUnder(d.path, path))
  hit.forEach(closeDoc)
  return hit.length
}
async function fsOp(p: Promise<string | null>, what: string): Promise<boolean> {
  const err = await p
  if (err) { setStatus(`${what} failed: ${err}`); void confirmBox(`${what} failed`, err, 'OK'); return false }
  return true
}
async function newEntry(dir: string, kind: 'file' | 'folder'): Promise<void> {
  const name = await promptText(kind === 'file' ? 'New file name' : 'New folder name', '', { confirm: 'Create' })
  if (!name) return
  const full = childPath(dir, name)
  if (!(await fsOp(kind === 'file' ? api.createFile(full) : api.mkdir(full), 'Create'))) return
  expanded.add(dir)
  await renderTree()
  if (kind === 'file') await openFile(full)
}
async function renameEntry(path: string): Promise<void> {
  const old = baseName(path)
  const name = await promptText('Rename', old, { confirm: 'Rename', selectStem: true })
  if (!name || name === old) return
  const dest = childPath(dirName(path), name)
  const dirty = [...docs.values()].some((d) => isUnder(d.path, path) && d.dirty)
  if (dirty && !(await confirmBox('Unsaved changes', 'Open files under this path have unsaved edits that will be discarded.', 'Rename anyway'))) return
  const reopen = docs.has(path)
  if (!(await fsOp(api.rename(path, dest), 'Rename'))) return
  closeUnder(path)
  if (expanded.delete(path)) expanded.add(dest)
  await renderTree()
  if (reopen) await openFile(dest)
}
async function deleteEntry(path: string): Promise<void> {
  if (!(await confirmBox(`Delete ${baseName(path)}?`, 'It will be moved to the ' + (navigator.platform.startsWith('Mac') ? 'Trash.' : 'Recycle Bin.')))) return
  if (!(await fsOp(api.trash(path), 'Delete'))) return
  closeUnder(path)
  await renderTree()
}
function explorerMenu(x: number, y: number, target: HTMLElement | null): void {
  const items: MenuItem[] = []
  const rootDir = root
  if (!rootDir) return
  const proj = target?.dataset.project
  const path = proj ?? target?.dataset.path
  const isDir = !!target?.dataset.dir
  const addIn = proj ? dirName(proj) : path ? (isDir ? path : dirName(path)) : rootDir
  items.push({ label: 'New File…', run: () => void newEntry(addIn, 'file') }, { label: 'New Folder…', run: () => void newEntry(addIn, 'folder') })
  if (proj) {
    items.push({ sep: true, label: '' },
      { label: 'Build', run: () => void runTask({ label: `Build ${baseName(proj)}`, command: `dotnet build "${proj}" -c Debug`, cwd: dirName(proj) }) },
      { label: 'Debug', run: () => void dbg.start(proj) },
      { label: 'Open .csproj', run: () => void openFile(proj) })
  }
  if (path && !proj) {
    items.push({ sep: true, label: '' }, { label: 'Rename…', run: () => void renameEntry(path) }, { label: 'Delete', danger: true, run: () => void deleteEntry(path) })
  }
  if (path) {
    items.push({ sep: true, label: '' },
      { label: navigator.platform.startsWith('Mac') ? 'Reveal in Finder' : 'Show in Explorer', run: () => api.reveal(path) },
      { label: 'Open Terminal Here', run: () => void newTerminal(undefined, isDir ? path : dirName(path)) },
      { label: 'Copy Path', run: () => void navigator.clipboard.writeText(path) },
      { label: 'Copy Relative Path', run: () => void navigator.clipboard.writeText(path.startsWith(rootDir) ? path.slice(rootDir.length).replace(/^[\\/]/, '') : path) })
  }
  items.push({ sep: true, label: '' }, { label: 'Refresh', run: () => void refreshExplorer() })
  showMenu(x, y, items)
}
$('tree').addEventListener('contextmenu', (e) => {
  e.preventDefault()
  explorerMenu(e.clientX, e.clientY, (e.target as HTMLElement).closest<HTMLElement>('.node[data-path], .node[data-project]'))
})

async function openFolderPath(dir: string, sess?: Record<string, any>): Promise<void> {
  // A project is open in one window only: if another window has it, show that one.
  if (dir !== root && await api.openElsewhere(dir, true)) { setStatus(`${baseName(dir)} is already open in another window`); return }
  snapshotProject()
  // Pop-outs belong to the old project: close them like its tabs (their files are in the session just saved).
  api.popoutCloseOwned?.(); popouts.clear()
  const saving = restoring; restoring = true // closing tabs must not overwrite the saved per-project session
  for (const d of [...docs.values()]) closeDoc(d)
  restoring = saving
  expanded.clear()
  for (const t of terms.values()) api.termKill(t.id)
  sess = sess ?? projectSessions[dir]
  if (sess?.expanded) for (const e of sess.expanded as string[]) expanded.add(e)
  root = dir
  api.setProject(dir)
  removedRecents.delete(dir)
  hideStart()
  recents = [{ path: dir, at: Date.now() }, ...recents.filter((r) => r.path !== dir)].slice(0, 20)
  setLspRoot(dir)
  api.setTitle(`${baseName(dir)} — Forge`)
  $('project-name').textContent = baseName(dir)
  $('avatar').textContent = (baseName(dir)[0] ?? '?').toUpperCase()
  navStack.length = 0; navIdx = -1; updateNavButtons()
  await renderTree()
  void git?.refresh()
  updateCrumbs()
  await newTerminal()
  loadTasks()
  void tests.refresh()
  if (sess?.files) {
    for (const f of sess.files as string[]) { try { await openFile(f) } catch { /* file gone */ } }
    if (Array.isArray(sess.pinned)) { for (const p of sess.pinned) { const d = docs.get(p); if (d) d.pinned = true } normalizeOrder(); renderTabs() }
    const act = sess.activeFile && docs.get(sess.activeFile)
    if (act) activate(act)
  }
  persist()
}
// Open something handed to the app from outside: a folder, a solution/project file, or any other file.
async function openLaunchPath(p: string): Promise<void> {
  p = p.replace(/[\\/]+$/, '')
  const sep = p.includes('\\') ? '\\' : '/'
  const isDir = await api.readDir(p).then(() => true, () => false)
  if (!isDir && !(await api.pathExists(p))) { setStatus(`Cannot open ${p}`); return }
  // Each window keeps its project: something from another project goes to the window that has it, or to a new one.
  if (!(root && (p === root || p.startsWith(root + sep)))) {
    if (await api.openElsewhere(p, true)) return
    if (root) { api.newWindow(p); return }
  }
  if (isDir) { if (p !== root) await openFolderPath(p); return }
  const dir = dirName(p)
  if (/\.slnx?$/i.test(p)) { treeView = 'solution'; if (dir !== root) await openFolderPath(dir); else await renderTree(); return }
  // A file inside the open project just opens; otherwise open the nearest project folder above it first.
  if (!(root && p.startsWith(root + sep))) {
    let top = dir, d = dir
    for (let i = 0; i < 8 && d && d !== dirName(d); i++, d = dirName(d)) {
      const names = await api.readDir(d).then((l) => l.map((e) => e.name), () => [] as string[])
      if (names.some((n) => /\.slnx?$/i.test(n)) || await api.pathExists(d + sep + '.git') || await api.pathExists(d + sep + 'ProjectSettings' + sep + 'ProjectVersion.txt')) { top = d; break }
    }
    await openFolderPath(top)
  }
  if (!/\.csproj$/i.test(p)) await openFile(p)
}
async function openFolder(): Promise<void> {
  const dir = await api.openFolder()
  if (dir) await openFolderPath(dir)
}
let newProjectOpen = false
async function newProject(): Promise<void> {
  if (newProjectOpen) return
  newProjectOpen = true
  try {
    // Default to where the last one was made, otherwise next to the most recent project.
    const made = await newProjectDialog({ parent: newProjectPrefs.parent ?? dirName(root ?? recents[0]?.path ?? ''), template: newProjectPrefs.template, git: newProjectPrefs.git })
    if (!made) return
    newProjectPrefs = { parent: made.parent, template: made.template, git: made.git }
    await openFolderPath(made.dir)
    if (made.open) { try { await openFile(made.open) } catch { /* template without that file */ } }
    setStatus(made.note ?? `Created ${baseName(made.dir)}`)
  } finally { newProjectOpen = false }
}
async function closeProject(): Promise<void> {
  snapshotProject()
  const saving = restoring; restoring = true
  for (const d of [...docs.values()]) closeDoc(d)
  restoring = saving
  expanded.clear()
  for (const t of terms.values()) api.termKill(t.id)
  setLspRoot('')
  root = null
  api.setProject(null)
  $('project-name').textContent = 'Open Folder…'
  $('avatar').textContent = '+'
  api.setTitle('Forge')
  $('tree').innerHTML = ''
  navStack.length = 0; navIdx = -1; updateNavButtons()
  void git?.refresh()
  showStart()
  persist()
}

// ---------- start screen ----------
const startEl = document.createElement('div'); startEl.id = 'start'
$('toolbar').after(startEl)
let startBusy = ''
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return m + ' min ago'
  const h = Math.round(m / 60)
  if (h < 24) return h + ' h ago'
  const d = Math.round(h / 24)
  return d < 14 ? d + ' days ago' : new Date(t).toLocaleDateString()
}
function showStart(): void { document.body.classList.add('start-mode'); renderStart(); (startEl.querySelector('.st-filter') as HTMLInputElement | null)?.focus() }
function hideStart(): void {
  if (!document.body.classList.contains('start-mode')) return
  document.body.classList.remove('start-mode')
  setTimeout(() => { editor.layout(); fitTerminals() }, 0)
}
async function cloneRepo(): Promise<void> {
  const url = (await promptText('Clone repository', '', { confirm: 'Next…' }))?.trim()
  if (!url) return
  const parent = await api.openFolder()
  if (!parent) return
  const name = (url.replace(/[\/]+$/, '').split(/[\/:]/).pop() ?? '').replace(/\.git$/, '') || 'repository'
  startBusy = `Cloning ${url}…`; renderStart()
  const r = await api.gitClone(url, parent)
  startBusy = ''
  if (!r.ok) { renderStart(); await confirmBox('Clone failed', r.err || r.out, 'OK'); return }
  await openFolderPath(parent + (parent.includes('\\') ? '\\' : '/') + name)
}
async function renderStart(filter = ''): Promise<void> {
  const keep = startEl.querySelector<HTMLInputElement>('.st-filter')
  const f = keep ? keep.value : filter
  startEl.innerHTML = `<div class="st-wrap"><div class="st-hero"><span class="st-logo">${LOGO_SVG}</span><div><div class="st-title">Forge</div><div class="st-sub">Code, build, debug, and work with Claude in one place.</div></div></div>
    <div class="st-cols"><div class="st-actions">
      <button class="st-act" data-a="new"><span class="ico">${ICONS.plus}</span>New Project…</button>
      <button class="st-act" data-a="open"><span class="ico">${ICONS.folder}</span>Open Folder…</button>
      <button class="st-act" data-a="clone"><span class="ico">${ICONS.branch}</span>Clone Repository…</button>
      <button class="st-act" data-a="settings"><span class="ico">${ICONS.gear}</span>Settings</button>
      <div class="st-busy"></div></div>
    <div class="st-recent"><div class="st-rhead"><span>Recent projects</span><input class="st-filter modal-input" placeholder="Filter" spellcheck="false"></div><div class="st-list"></div></div></div></div>`
  ;(startEl.querySelector('.st-busy') as HTMLElement).textContent = startBusy
  const q = startEl.querySelector('[data-a=open]') as HTMLButtonElement
  q.onclick = () => void openFolder()
  ;(startEl.querySelector('[data-a=new]') as HTMLButtonElement).onclick = () => void newProject()
  ;(startEl.querySelector('[data-a=clone]') as HTMLButtonElement).onclick = () => void cloneRepo()
  ;(startEl.querySelector('[data-a=settings]') as HTMLButtonElement).onclick = () => openSettings()
  if (startBusy) startEl.querySelectorAll<HTMLButtonElement>('.st-act').forEach((b) => (b.disabled = true))
  const input = startEl.querySelector('.st-filter') as HTMLInputElement
  input.value = f
  const list = startEl.querySelector('.st-list') as HTMLElement
  const exists = await Promise.all(recents.map((r) => api.pathExists(r.path)))
  const draw = () => {
    list.innerHTML = ''
    const needle = input.value.trim().toLowerCase()
    const shown = recents.map((r, i) => ({ r, ok: exists[i] })).filter((x) => !needle || x.r.path.toLowerCase().includes(needle))
    if (!shown.length) list.innerHTML = `<div class="dim st-empty">${recents.length ? 'No matches' : 'No recent projects yet. Create a project or open a folder to get started.'}</div>`
    for (const { r, ok } of shown) {
      const row = document.createElement('div'); row.className = 'st-item' + (ok ? '' : ' missing'); row.tabIndex = 0
      const av = document.createElement('span'); av.className = 'avatar'; av.textContent = (baseName(r.path)[0] ?? '?').toUpperCase()
      const txt = document.createElement('div'); txt.className = 'st-text'
      txt.innerHTML = '<div class="st-name"></div><div class="dim st-path"></div>'
      ;(txt.children[0] as HTMLElement).textContent = baseName(r.path); (txt.children[1] as HTMLElement).textContent = ok ? r.path : r.path + ' (not found)'
      const when = document.createElement('span'); when.className = 'dim st-when'; when.textContent = ago(r.at)
      const x = document.createElement('button'); x.className = 'icon-btn small st-x'; x.title = 'Remove from list'; x.innerHTML = ICONS.close
      x.onclick = (e) => { e.stopPropagation(); removedRecents.add(r.path); recents = recents.filter((y) => y.path !== r.path); persist(); void renderStart(input.value) }
      row.append(av, txt, when, x)
      const go = async () => { if (!ok) { setStatus('That folder no longer exists'); return } await openFolderPath(r.path) }
      row.onclick = () => void go()
      row.onkeydown = (e) => { if (e.key === 'Enter') void go(); if (e.key === 'ArrowDown') (row.nextElementSibling as HTMLElement | null)?.focus(); if (e.key === 'ArrowUp') (row.previousElementSibling as HTMLElement | null)?.focus() }
      list.appendChild(row)
    }
  }
  draw()
  input.oninput = draw
  input.onkeydown = (e) => { if (e.key === 'Enter') (list.querySelector('.st-item:not(.missing)') as HTMLElement | null)?.click(); if (e.key === 'ArrowDown') (list.querySelector('.st-item') as HTMLElement | null)?.focus() }
}

function projectMenu(): void {
  const r = $('open-folder').getBoundingClientRect()
  const items: MenuItem[] = [{ label: 'New Project…', run: () => void newProject() }, { label: 'Open Folder…', run: () => void openFolder() }, { label: `New Window   ${isMac ? '⌥⌘N' : 'Ctrl+Alt+N'}`, run: () => api.newWindow() }]
  const recent = recents.filter((x) => x.path !== root).slice(0, 8)
  if (recent.length) items.push({ sep: true, label: '' }, ...recent.map((x) => ({ label: baseName(x.path) + '   ' + x.path, run: () => void openFolderPath(x.path) })))
  items.push({ sep: true, label: '' }, { label: 'Start Screen', run: () => void closeProject(), disabled: !root }, { label: 'Close Project', run: () => void closeProject(), disabled: !root })
  showMenu(r.left, r.bottom + 4, items)
}

// ---------- back / forward navigation (like Rider) ----------
type Loc = { path: string; line: number; col: number }
const navStack: Loc[] = []
let navIdx = -1
let navigating = false
function updateNavButtons(): void {
  ;($('nav-back') as HTMLButtonElement).disabled = navIdx <= 0
  ;($('nav-fwd') as HTMLButtonElement).disabled = navIdx >= navStack.length - 1
}
// Small cursor moves update the current entry; a jump (other file, or 10+ lines away) starts a new one.
function navRecord(): void {
  if (navigating || !active) return
  const pos = editor.getPosition()
  if (!pos) return
  const cur: Loc = { path: active.path, line: pos.lineNumber, col: pos.column }
  const top = navStack[navIdx]
  if (top && top.path === cur.path && Math.abs(top.line - cur.line) < 10) { navStack[navIdx] = cur; return }
  navStack.splice(navIdx + 1)
  navStack.push(cur)
  if (navStack.length > 100) navStack.shift()
  navIdx = navStack.length - 1
  updateNavButtons()
}
async function navGo(delta: number): Promise<void> {
  navRecord()
  let i = navIdx + delta
  while (i >= 0 && i < navStack.length) {
    const loc = navStack[i]
    navigating = true
    try {
      const d = docs.get(loc.path)
      if (d) activate(d); else await openFile(loc.path)
      editor.setPosition({ lineNumber: loc.line, column: loc.col })
      editor.revealLineInCenterIfOutsideViewport(loc.line)
      editor.focus()
      navIdx = i
      break
    } catch { navStack.splice(i, 1); if (delta < 0) i--; if (delta < 0) navIdx-- } // file is gone: drop the entry and keep going
    finally { setTimeout(() => { navigating = false }, 60) }
  }
  navIdx = Math.max(-1, Math.min(navIdx, navStack.length - 1))
  updateNavButtons()
}
$('nav-back').onclick = () => void navGo(-1)
$('nav-fwd').onclick = () => void navGo(1)
editor.onDidChangeCursorPosition(() => navRecord())
window.addEventListener('keydown', (e) => {
  const mod = isMac ? e.metaKey && e.altKey : e.ctrlKey && e.altKey
  if (mod && e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); void navGo(-1) }
  if (mod && e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); void navGo(1) }
}, true)
window.addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); void navGo(-1) } else if (e.button === 4) { e.preventDefault(); void navGo(1) } })
$('nav-back').title = `Back (${isMac ? '⌘⌥←' : 'Ctrl+Alt+←'})`
$('nav-fwd').title = `Forward (${isMac ? '⌘⌥→' : 'Ctrl+Alt+→'})`

// ---------- problems panel ----------
let problemCount = 0
function renderProblems(all: Problem[]): void {
  problemCount = all.length
  const errs = all.filter((p) => p.severity === 1)
  const nFiles = new Set(errs.map((p) => p.path)).size
  const sb = $('sb-problems')
  sb.textContent = errs.length ? `${errs.length} error${errs.length > 1 ? 's' : ''} in ${nFiles} file${nFiles > 1 ? 's' : ''}` : ''
  sb.className = 'sb-item' + (errs.length ? ' err' : '')
  sb.style.cursor = errs.length ? 'pointer' : ''
  sb.onclick = () => activateWindow('problems')
  const el = $('problems')
  el.innerHTML = ''
  const sev = ['', '✖', '⚠', 'ℹ', '·']
  for (const p of all.sort((a, b) => a.severity - b.severity || a.path.localeCompare(b.path))) {
    const row = document.createElement('div')
    row.className = 'node sev' + p.severity
    row.textContent = `${sev[p.severity] ?? ''} ${p.message}  — ${baseName(p.path)}:${p.line}`
    row.onclick = async () => {
      await openFile(p.path)
      editor.setPosition({ lineNumber: p.line, column: p.col })
      editor.revealLineInCenter(p.line)
      editor.focus()
    }
    row.oncontextmenu = (e) => {
      e.preventDefault()
      const text = (p.source ? p.source + ': ' : '') + p.message
      showMenu(e.clientX, e.clientY, [
        ...(settings.aiAssist ? [{ label: 'Explain with Local AI', run: () => void ai.explain({ kind: 'problem', message: text, path: p.path, line: p.line }) }] : []),
        { label: 'Copy Message', run: () => void navigator.clipboard.writeText(p.message) }
      ])
    }
    el.appendChild(row)
  }
  renderDocks()
}

// ---------- terminals (each one is a dockable tool window) ----------
// `popout` is the window showing it when it is popped out; `hold` buffers output while it takes the terminal back.
type Term = { id: number; term: Terminal; fit: FitAddon; el: HTMLElement; title: string; win?: ToolWin; popout?: string; hold?: [string, number][] | null }
const terms = new Map<number, Term>()
;(window as any).__ide.terms = terms
const pendingTermData = new Map<number, string[]>()
type PanelName = 'problems' | 'search' | 'output'
const showPanel = (name: PanelName): void => activateWindow(name)

async function newTerminal(command?: string, cwd?: string): Promise<void> {
  if (!root) { setStatus('Open a folder first'); return }
  const el = document.createElement('div')
  el.className = 'term'
  const host = el // xterm mounts here; for Claude windows `el` becomes a wrapper with a usage bar above it
  const term = new Terminal({
    fontSize: settings.termFontSize, cursorBlink: true, cursorStyle: settings.termCursor, scrollback: settings.termScrollback,
    fontFamily: TERM_FONT, allowTransparency: true,
    theme: currentTermTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  enableTermPaste(term, el, api)
  // Optional: start Claude through Headroom (Settings > Claude). Falls back to plain `claude` when it isn't installed.
  let headroom: string | undefined
  if (command === 'claude' && settings.headroom) {
    headroom = (await api.headroomFind(settings.headroomPath)) ?? undefined
    if (!headroom) setStatus('Headroom not found; started Claude without it (Settings > Claude)')
  }
  const id = await api.termCreate(cwd ?? root, command, headroom)
  const kind = command ? 'claude' : 'terminal'
  let view = el
  if (kind === 'claude') { view = document.createElement('div'); view.className = 'term-wrap'; el.className = 'term-host'; view.append(makeUsageBar(), el) }
  terms.set(id, { id, term, fit, el: view, title: kind })
  const win: ToolWin = {
    id: 'term:' + id, kind, icon: kind, el: view, closable: true,
    title: () => (kind === 'claude' ? (headroom ? 'Claude · Headroom' : 'Claude') : 'Terminal'),
    onClose: () => api.termKill(id),
    onShow: () => { if (term.element) { fit.fit(); term.focus() } },
    actions: () => [
      { icon: 'plus', title: 'New terminal', run: () => newTerminal() },
      ...(api.popoutOpen ? [{ icon: 'popout', title: 'Open in New Window', run: () => void popOutTerm(id) }] : [])
    ]
  }
  terms.get(id)!.win = win
  registerWindow(win)
  new ResizeObserver(() => { if (term.element && el.offsetParent) fit.fit() }).observe(el)
  activateWindow('term:' + id) // attaches the element to its dock and makes it visible
  term.open(el)
  fit.fit()
  term.onData((d) => api.termWrite(id, d))
  term.onResize(({ cols, rows }) => api.termResize(id, cols, rows))
  api.termResize(id, term.cols, term.rows)
  term.focus()
  for (const chunk of pendingTermData.get(id) ?? []) term.write(chunk) // output that arrived before we were ready
  pendingTermData.delete(id)
}
// ---------- Claude usage bar (local transcripts; tokens, not billing) ----------
const fmtTok = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n))
const billable = (t: { input: number; output: number; cacheCreate: number }) => t.input + t.output + t.cacheCreate
const fmtLeft = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m` }
const fmtClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const fmtReset = (ms: number) => {
  const d = new Date(ms), now = new Date()
  return d.toDateString() === now.toDateString() ? fmtClock(ms) : `${d.toLocaleDateString([], { weekday: 'short' })} ${fmtClock(ms)}`
}
function makeUsageBar(): HTMLElement {
  const bar = document.createElement('div'); bar.className = 'usage-bar'
  type T = { input: number; output: number; cacheCreate: number; cacheRead: number; messages: number }
  const tip = (t: T) => `${t.messages} messages\ninput ${t.input.toLocaleString()} · output ${t.output.toLocaleString()}\ncache write ${t.cacheCreate.toLocaleString()} · cache read ${t.cacheRead.toLocaleString()}`
  // One metric: label, value, optional percent + bar (bar turns amber/red as it fills).
  const item = (label: string, value: string, pct: number | null, title: string, sub?: string) => {
    const el = document.createElement('div'); el.className = 'usage-item'; el.title = title
    const lvl = pct === null ? '' : pct >= 90 ? 'hi' : pct >= 70 ? 'mid' : ''
    const p = pct === null ? '' : `<span class="usage-pct ${lvl}">${Math.round(pct)}%</span>`
    el.innerHTML = `<div class="usage-top"><span class="dim">${label}</span>${p}</div><div class="usage-val"><b>${value}</b>${sub ? ` <span class="dim">${sub}</span>` : ''}</div>` +
      (pct === null ? '' : `<div class="usage-meter"><i class="${lvl}" style="width:${Math.min(100, pct).toFixed(0)}%"></i></div>`)
    return el
  }
  let timer = 0
  const refresh = async () => {
    if (!bar.isConnected) { clearInterval(timer); return }
    if (bar.offsetParent === null) return // hidden tab: skip
    try {
      const u = await api.usageGet(root)
      bar.innerHTML = ''
      const L = u.limits
      const asOf = L ? `As of ${fmtClock(L.receivedAt)} — updates after each Claude response. Same numbers as /usage.` : ''
      const real = (label: string, x: { pct: number; resetsAt: number } | undefined) => {
        if (!x) return item(label, '—', null, 'Not reported yet')
        const rolled = x.resetsAt < u.now // the window reset since Claude last reported
        return item(label, rolled ? 'reset' : `resets ${fmtReset(x.resetsAt)}`, rolled ? 0 : x.pct, `${asOf}${rolled ? '\nThis window has reset since the last report; the next Claude response will refresh it.' : ''}`)
      }
      if (L?.fiveHour || L?.sevenDay) bar.append(real('Current session', L.fiveHour), real('Current week', L.sevenDay))
      else bar.append(item('Session / week limits', 'waiting', null, 'Claude Code reports your plan usage (the numbers behind /usage) with each response.\nStart Claude from this window and send a message; it will appear here. Sessions started elsewhere do not report to the IDE.', 'send a message'))
      bar.append(
        item('Tokens today', fmtTok(billable(u.today)), null, `${tip(u.today)}\n\nLocal count (input + output + cache write) across all your Claude Code sessions.`),
        item('This project', fmtTok(billable(u.project)), null, `${tip(u.project)}\n\nToday's local token count for the open folder.`, 'today'),
        item('7 days', fmtTok(billable(u.week)), null, tip(u.week)))
    } catch { bar.textContent = 'Usage unavailable' }
  }
  timer = window.setInterval(refresh, 30000)
  // Fill in as soon as the bar is actually on screen (it is created before its dock tab is shown).
  new ResizeObserver(() => { if (bar.offsetParent && !bar.childElementCount) void refresh() }).observe(bar)
  api.onUsageChanged(() => void refresh())
  bar.addEventListener('click', () => void refresh())
  ;(bar as any).refresh = refresh
  return bar
}
api.onTermData((id, d, end) => {
  const t = terms.get(id)
  if (!t) (pendingTermData.get(id) ?? pendingTermData.set(id, []).get(id)!).push(d)
  else if (t.hold) t.hold.push([d, end ?? 0])
  else if (!t.popout) t.term.write(d) // a chunk sent just before a pop-out took the terminal over is shown there
})
api.onTermExit((id) => {
  pendingTermData.delete(id)
  const t = terms.get(id)
  if (!t) return
  terms.delete(id)
  unregisterWindow('term:' + id)
  t.term.dispose(); t.el.remove()
})

// ---------- pop-out windows (Tauri build): a terminal or file in its own OS window ----------
type Popped = { kind: 'term'; id: number } | { kind: 'file'; path: string; content: string; dirty: boolean; viewState?: any }
const popouts = new Map<string, Popped>() // by pop-out window label
const poppedFiles = () => [...popouts.values()].flatMap((p) => (p.kind === 'file' ? [p.path] : []))
const popoutOf = (path: string) => [...popouts].find(([, p]) => p.kind === 'file' && p.path === path)?.[0]
const isDark = () => themeById(settings.theme).type === 'dark'
async function popOutTerm(id: number): Promise<void> {
  const t = terms.get(id)
  if (!t || !api.popoutOpen || t.popout) return
  const title = t.win?.title() ?? 'Terminal'
  const r = t.el.getBoundingClientRect()
  let label: string
  try { label = await api.popoutOpen({ kind: 'term', id, title, claude: t.title === 'claude' }, title + (root ? ` — ${baseName(root)}` : ''), Math.max(r.width, 720), Math.max(r.height, 440), isDark()) }
  catch (e) { setStatus(`Cannot open a new window: ${e}`); return }
  t.popout = label
  popouts.set(label, { kind: 'term', id })
  unregisterWindow('term:' + id)
  t.el.remove() // the xterm instance stays alive (detached) for when the terminal comes back
}
// The pop-out closed: show the terminal here again with what happened meanwhile.
async function returnTerm(id: number): Promise<void> {
  const t = terms.get(id)
  if (!t?.win || !api.termAttach) return
  t.popout = undefined
  t.hold = []
  registerWindow(t.win)
  activateWindow(t.win.id)
  const r = await api.termAttach(id).catch(() => null)
  const held = t.hold ?? []
  t.hold = null
  if (!r) return // the shell ended; term:exit removes it
  t.term.reset()
  t.term.write(r.text)
  for (const [d, end] of held) if (end > r.end) t.term.write(d)
  t.fit.fit()
  api.termResize(id, t.term.cols, t.term.rows) // the pop-out had its own size
  t.term.focus()
}
async function popOutFile(d: Doc): Promise<void> {
  if (!api.popoutOpen || docs.get(d.path) !== d) return
  const viewState = d === active ? editor.saveViewState() : undefined
  const content = d.model.getValue(), r = $('editor-card').getBoundingClientRect()
  let label: string
  try { label = await api.popoutOpen({ kind: 'file', path: d.path, content, dirty: d.dirty, viewState }, baseName(d.path), Math.max(r.width, 720), Math.max(r.height, 480), isDark()) }
  catch (e) { setStatus(`Cannot open a new window: ${e}`); return }
  popouts.set(label, { kind: 'file', path: d.path, content, dirty: d.dirty, viewState })
  if (docs.get(d.path) === d) closeDoc(d)
  setStatus(`${baseName(d.path)} opened in its own window`)
  persist()
}
api.onPopoutMsg?.((from, msg) => {
  const p = popouts.get(from)
  if (p?.kind !== 'file' || !msg || typeof msg !== 'object') return
  if (msg.type === 'state' && typeof msg.content === 'string') { p.content = msg.content; p.dirty = !!msg.dirty; p.viewState = msg.viewState }
  else if (msg.type === 'saved') void git?.refresh()
})
api.onPopoutClosed?.(async (label) => {
  const p = popouts.get(label)
  if (!p) return
  popouts.delete(label)
  if (p.kind === 'term') { await returnTerm(p.id); return }
  if (!root) return
  // Unsaved edits come back as they were; otherwise read the file again (the pop-out may have saved it).
  try { await openFile(p.path, p.dirty ? { text: p.content } : undefined) } catch { setStatus(`Cannot reopen ${p.path}`); persist(); return }
  if (p.viewState && active?.path === p.path) editor.restoreViewState(p.viewState)
  editor.focus()
  persist()
})
function fitTerminals(): void {
  for (const t of terms.values()) if (t.term.element && !t.el.hidden && t.el.offsetParent) t.fit.fit()
}

// ---------- settings ----------
let lastLook = ''
const applyAll = () => applySettings(editor, (st) => {
  $('open-headroom').hidden = !st.headroom
  aiSettingsChanged(); ai.refresh(); git?.render()
  document.querySelectorAll<any>('.usage-bar').forEach((b) => { b.hidden = !st.usageBar; b.refresh?.() })
  for (const t of terms.values()) {
    t.term.options.theme = currentTermTheme(); t.term.options.fontSize = st.termFontSize
    t.term.options.cursorStyle = st.termCursor; t.term.options.scrollback = st.termScrollback
  }
  fitTerminals(); git?.colorTree(); void git?.decorate()
  // The native side only cares whether the window is see-through, blurred and dark; skip repeats while the slider drags.
  const look = { opacity: st.windowOpacity, blur: st.windowBlur, dark: themeById(st.theme).type === 'dark' }
  const key = `${look.opacity < 100}|${look.blur}|${look.dark}`
  if (key !== lastLook) { lastLook = key; api.setWindowLook(look) }
})
const openSettings = (group?: string) => openSettingsPage(() => { applyAll(); showUpdate(); persist() }, group)
$('open-settings').onclick = () => openSettings()

// ---------- updates (Tauri build): a status bar item and a dot on the gear when a newer release is out ----------
function showUpdate(): void {
  const on = updateAvailable()
  const sb = $('sb-update')
  sb.style.display = on ? '' : 'none'
  sb.textContent = on ? `Update ${upd.info!.latest}` : ''
  $('open-settings').classList.toggle('has-update', on)
}
$('sb-update').onclick = () => openSettings('Updates')
onUpdateChange(showUpdate)
// Updating restarts Forge, which would drop unsaved edits in this window.
setRestartGuard(async () => {
  const names = [...[...docs.values()].filter((d) => d.dirty).map((d) => d.path), ...[...popouts.values()].flatMap((p) => (p.kind === 'file' && p.dirty ? [p.path] : []))].map(baseName)
  if (!names.length) return true
  const shown = names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')
  return confirmBox('Restart Forge to update?', `Unsaved edits in ${shown} will be lost.`, 'Restart')
})
initUpdates()
window.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); openSettings() } })
window.addEventListener('blur', () => { if (settings.autoSave === 'focus') for (const d of docs.values()) if (d.dirty) void save(d) })

// ---------- toolbar ----------
$('open-folder').onclick = projectMenu
window.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); void newProject() } })
// Another Forge window (its own process) for a second project.
window.addEventListener('keydown', (e) => { if ((isMac ? e.metaKey : e.ctrlKey) && e.altKey && !e.shiftKey && e.code === 'KeyN') { e.preventDefault(); api.newWindow() } })
$('save').onclick = () => void save()
$('open-claude').onclick = () => newTerminal('claude')
$('open-headroom').onclick = async () => {
  setStatus('Opening the Headroom dashboard…')
  const r = await api.headroomDashboard(settings.headroomPath)
  setStatus(r.ok ? 'Headroom dashboard opened in your browser' : r.error ?? 'Could not open the Headroom dashboard')
}
// ---------- find in files ----------
const searchInput = $<HTMLInputElement>('search-input')
let searchTimer: number | undefined
async function runSearch(): Promise<void> {
  const out = $('search-results')
  if (!root) { $('search-info').textContent = 'Open a folder first'; return }
  const q = searchInput.value
  if (!q) { out.innerHTML = ''; $('search-info').textContent = ''; return }
  $('search-info').textContent = 'Searching…'
  const r = await api.search(root, q, {
    caseSensitive: $<HTMLInputElement>('search-case').checked,
    regex: $<HTMLInputElement>('search-regex').checked
  })
  if (r.cancelled) return
  out.innerHTML = ''
  if (r.error) { $('search-info').textContent = r.error; return }
  $('search-info').textContent = `${r.hits.length}${r.truncated ? '+' : ''} results in ${r.files} files`
  let lastFile = ''
  const frag = document.createDocumentFragment()
  for (const h of r.hits) {
    if (h.path !== lastFile) {
      lastFile = h.path
      const fh = document.createElement('div')
      fh.className = 'hit-file'
      fh.textContent = h.rel
      frag.appendChild(fh)
    }
    const row = document.createElement('div')
    row.className = 'node hit'
    const ln = document.createElement('span'); ln.className = 'ln'; ln.textContent = String(h.line)
    row.append(ln, document.createTextNode(h.text))
    row.onclick = async () => {
      await openFile(h.path)
      editor.setSelection({ startLineNumber: h.line, startColumn: h.col, endLineNumber: h.line, endColumn: h.col + q.length })
      editor.revealLineInCenter(h.line)
      editor.focus()
    }
    frag.appendChild(row)
  }
  out.appendChild(frag)
}
function openSearch(): void {
  showPanel('search')
  const sel = active && editor.getModel()?.getValueInRange(editor.getSelection()!)
  if (sel && !sel.includes('\n')) searchInput.value = sel
  searchInput.focus(); searchInput.select()
  if (searchInput.value) runSearch()
}
searchInput.oninput = () => { clearTimeout(searchTimer); searchTimer = window.setTimeout(runSearch, 250) }
searchInput.onkeydown = (e) => { if (e.key === 'Enter') runSearch() }
$('search-case').onchange = runSearch
$('search-regex').onchange = runSearch
$('find').onclick = openSearch
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch() }
})

// ---------- tasks (build / run / test) ----------
type TaskDef = { label: string; command: string; cwd: string; group?: string; project?: string }
let taskDefs: TaskDef[] = []
let runningTask: { id: number; label: string } | null = null
let lineBuf = ''
const MAX_OUT_LINES = 5000
const stripAnsi = (t: string) => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
const isAbs = (p: string) => /^([A-Za-z]:[\\/]|\/)/.test(p)
const joinPath = (base: string, p: string) => (isAbs(p) ? p : base + (base.includes('\\') ? '\\' : '/') + p)
// MSBuild/dotnet:  path(12,5): error CS1002: message      clang/gcc:  path:12:5: error: message
const MSBUILD_RE = /^\s*(.+?)\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\):\s*(error|warning)\s+[A-Za-z]+\d+:/
const GCC_RE = /^\s*(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning):/
let taskCwd = ''

function outLine(text: string, cls?: string): void {
  const out = $('output')
  const nearBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40
  const el = document.createElement('div')
  el.textContent = text
  const m = MSBUILD_RE.exec(text) ?? GCC_RE.exec(text)
  if (m && !cls) {
    const isErr = m[4] !== 'warning'
    el.className = isErr ? 'err' : 'warn'
    const file = joinPath(taskCwd, m[1]), line = Number(m[2]), col = Number(m[3] ?? 1)
    el.dataset.file = file; el.dataset.line = String(line)
    el.onclick = async () => {
      try { await openFile(file) } catch { setStatus(`Cannot open ${file}`); return }
      editor.setPosition({ lineNumber: line, column: col })
      editor.revealLineInCenter(line)
      editor.focus()
    }
  } else if (cls) el.className = cls
  out.appendChild(el)
  while (out.childElementCount > MAX_OUT_LINES) out.firstElementChild?.remove()
  if (nearBottom) out.scrollTop = out.scrollHeight
}

// Right-click in Output: explain the selected text, or the line under the pointer (with its code, when it names a file and line).
// A right-click selects the word under the pointer (WebKit, and Chromium on macOS), so only a selection that was already
// there before the click, and survived it because the click was inside it, counts as "the selection".
const outputSelection = (): string => { const s = window.getSelection(); return s && !s.isCollapsed && $('output').contains(s.anchorNode) ? s.toString().trim() : '' }
let outputPicked = ''
$('output').addEventListener('mousedown', () => { outputPicked = outputSelection() }, true)
$('output').addEventListener('contextmenu', (e) => {
  const lineEl = (e.target as HTMLElement).closest<HTMLElement>('#output > div')
  const picked = outputPicked && outputSelection() === outputPicked ? outputPicked : ''
  const text = picked || lineEl?.textContent?.trim() || ''
  if (!text) return
  e.preventDefault()
  if (!picked) window.getSelection()?.removeAllRanges() // the word the right-click selected
  const at = !picked && lineEl?.dataset.file ? { path: lineEl.dataset.file, line: Number(lineEl.dataset.line) } : {}
  showMenu(e.clientX, e.clientY, [
    ...(settings.aiAssist ? [{ label: picked ? 'Explain Selection with Local AI' : 'Explain with Local AI', run: () => void ai.explain({ kind: 'output', message: text, ...at }) }] : []),
    { label: 'Copy', run: () => void navigator.clipboard.writeText(text) }
  ])
})

function setTaskUi(): void {
  $<HTMLButtonElement>('run-task').disabled = !!runningTask || !taskDefs.length
  // The toolbar Stop button also ends a debug session (for Unity: detaches and leaves the editor running).
  let debugging = false
  try { debugging = dbg.active() } catch { /* called before the debugger is created */ }
  const stop = $<HTMLButtonElement>('stop-task')
  stop.disabled = !runningTask && !debugging
  stop.title = debugging ? 'Stop debugging / disconnect (⇧F5)' : 'Stop'
}
async function loadTasks(): Promise<void> {
  taskDefs = root ? await api.taskDetect(root) : []
  const sel = $<HTMLSelectElement>('task-select')
  sel.innerHTML = ''
  for (const [i, t] of taskDefs.entries()) sel.add(new Option(t.label, String(i)))
  if (!taskDefs.length) sel.add(new Option('No tasks found', ''))
  setTaskUi()
}
let taskExitResolver: ((code: number | null) => void) | null = null
async function runTask(t: TaskDef): Promise<number | null> {
  if (runningTask) return null
  if (t.group === 'debug') { if (t.project) await dbg.start(t.project); return null }
  if (t.group === 'run' && !t.command && t.project) return runCMake(t.project)
  showPanel('output')
  $('output').innerHTML = ''
  lineBuf = ''
  taskCwd = t.cwd
  outLine(`> ${t.command}   (in ${t.cwd})`, 'meta')
  const done = new Promise<number | null>((res) => (taskExitResolver = res))
  const id = await api.taskRun(t.command, t.cwd)
  runningTask = { id, label: t.label }
  setTaskUi()
  setStatus(`Running: ${t.label}…`)
  return done
}
// Always give --parallel a number: a bare `--parallel` becomes `make -j` with no limit, which compiles every file
// at once and can run the machine out of memory. One core is left free so the machine stays usable.
const BUILD_JOBS = Math.max(1, (navigator.hardwareConcurrency || 4) - 1)
// "CMake: Run": build (configuring first if there is no build folder yet), then start the program that was built.
// The existing configuration is kept, so it runs whatever build type build/ was configured with.
async function runCMake(cmakeLists: string): Promise<number | null> {
  const dir = dirName(cmakeLists)
  const configured = await api.pathExists(joinPath(joinPath(dir, 'build'), 'CMakeCache.txt'))
  const build = (configured ? '' : 'cmake -S . -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON && ') + `cmake --build build --parallel ${BUILD_JOBS}`
  const code = await runTask({ label: 'CMake: Build', command: build, cwd: dir })
  if (code !== 0) { if (code !== null) setStatus('Build failed, not started'); return code }
  const exe = await api.debugFindExe(cmakeLists, 'build')
  if (!exe) {
    outLine('Run: no executable found under build/. Does CMakeLists.txt have an add_executable target?', 'meta')
    setStatus('Could not find the built executable (build/…)')
    return null
  }
  // Started from its own folder, where CMake projects usually copy their assets.
  return runTask({ label: `Run ${baseName(exe)}`, command: `"${exe}"`, cwd: dirName(exe) })
}
api.onTaskData((id, d) => {
  if (id !== runningTask?.id) return
  lineBuf += stripAnsi(d)
  const parts = lineBuf.split(/\r?\n|\r/)
  lineBuf = parts.pop() ?? ''
  for (const l of parts) outLine(l)
})
api.onTaskExit((id, code) => {
  if (id !== runningTask?.id) return
  if (lineBuf) outLine(lineBuf)
  lineBuf = ''
  outLine(`\n${runningTask.label} exited with code ${code}`, 'meta')
  setStatus(`${runningTask.label}: ${code === 0 ? 'succeeded' : 'failed (code ' + code + ')'}`)
  runningTask = null
  setTaskUi()
  taskExitResolver?.(code)
  taskExitResolver = null
})
$('run-task').onclick = () => {
  const t = taskDefs[Number($<HTMLSelectElement>('task-select').value)]
  if (t) runTask(t)
}
$('stop-task').onclick = () => { if (dbg.active()) void dbg.stop(); else if (runningTask) api.taskKill(runningTask.id) }
function startDebugSelected(): void {
  if (dbg.active()) { void dbg.resume(); return }
  const sel = taskDefs[Number($<HTMLSelectElement>('task-select').value)]
  const t = sel?.group === 'debug' ? sel : taskDefs.find((x) => x.group === 'debug')
  if (t?.project) void dbg.start(t.project)
  else setStatus('No debuggable project found (needs an executable .csproj, a CMake project or a Unity project)')
}
$('debug-task').onclick = startDebugSelected
window.addEventListener('keydown', (e) => {
  if (e.key === 'F5' && !e.shiftKey && !dbg.active()) { e.preventDefault(); startDebugSelected() }
})
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'b') {
    e.preventDefault()
    const t = taskDefs.find((x) => x.group === 'build')
    if (t) runTask(t); else setStatus('No build task detected')
  }
})

// ---------- startup / restore ----------
// Docks must exist before anything that re-renders them (the debugger does so on init).
initDocks({
  onChange: persist,
  onLayout: fitTerminals,
  creators: { terminal: () => newTerminal(), claude: () => newTerminal('claude') }
})
const dbg = initDebug({
  editor,
  goto: async (path, line, col = 1) => {
    try { await openFile(path) } catch { return }
    editor.setPosition({ lineNumber: line, column: col })
    editor.revealLineInCenter(line)
  },
  setStatus,
  outLine,
  showOutput: () => showPanel('output'),
  clearOutput: () => { $('output').innerHTML = '' },
  // C++ debug builds go to build-debug/, so they never switch build/ (what Run and Build use) to an unoptimised build.
  runBuild: (project) => /CMakeLists\.txt$/i.test(project)
    ? runTask({ label: 'CMake: Build (Debug)', command: `cmake -S . -B build-debug -DCMAKE_BUILD_TYPE=Debug && cmake --build build-debug --config Debug --parallel ${BUILD_JOBS}`, cwd: dirName(project) })
    : runTask({ label: `Build ${baseName(project)}`, command: `dotnet build "${project}" -c Debug`, cwd: dirName(project) }),
  refreshUi: () => { renderDocks(); setTaskUi() },
  reveal: () => activateWindow('debug'),
  persist
})
;(window as any).__ide.debug = dbg
;(window as any).__ide.dock = { moveKind, moveWin }
;(window as any).__ide.open = (dir: string) => openFolderPath(dir)
;(window as any).__ide.newProject = () => newProject()
initLsp({ onProblems: renderProblems, onStatus: (m) => setStatus(m) })
initAiComplete(editor, setStatus)
const ai = initAiAssist({
  editor, getRoot: () => root, setStatus, baseName, langFor, show: () => activateWindow('ai'), refreshUi: () => renderDocks(),
  reveal: (path, line) => void openFile(path).then(() => { editor.setPosition({ lineNumber: line, column: 1 }); editor.revealLineInCenter(line); editor.focus() }, () => setStatus(`Cannot open ${path}`))
})
;(window as any).__ide.ai = ai
registerCSharpSnippets()
registerWindow({
  id: 'project', kind: 'project', icon: 'folder', el: $('explorer'),
  title: () => (treeView === 'solution' && hasSolution ? 'Solution' : 'Project'),
  actions: () => [
    { icon: 'swap', title: 'Switch between Solution and file view', run: toggleTreeView },
    { icon: 'refresh', title: 'Refresh', run: () => { refreshExplorer() } }
  ]
})
registerWindow({ id: 'problems', kind: 'problems', icon: 'alert', el: $('problems'), title: () => `Problems${problemCount ? ' (' + problemCount + ')' : ''}` })
registerWindow({ id: 'ai', kind: 'ai', icon: 'sparkle', el: ai.el, title: () => 'Local AI', actions: () => ai.actions() })
registerWindow({ id: 'debug', kind: 'debug', icon: 'bug', el: dbg.el, title: () => 'Debug', actions: () => dbg.actions() })
const tests = initTests({ getRoot: () => root, outLine: (t, c) => outLine(t, c), showOutput: () => showPanel('output'), setStatus, refreshUi: () => renderDocks(), baseName,
  explain: (t) => void ai.explain({ kind: 'test', ...t }) })
;(window as any).__ide.tests = tests
registerWindow({ id: 'tests', kind: 'tests', icon: 'flask', el: tests.el, title: () => 'Tests', actions: () => tests.actions() })
// ---------- source control ----------
git = initGit({
  editor, getRoot: () => root, getActivePath: () => active?.path ?? null, openFile: (p) => openFile(p), setStatus,
  baseName, langFor, refreshUi: () => renderDocks()
})
registerWindow({ id: 'git', kind: 'git', icon: 'branch', el: git.el, title: () => 'Git', actions: () => git!.actions(), onShow: () => void git!.refresh() })
editor.onDidChangeModel(() => void git?.decorate())
// ---------- outline ----------
const outlineEl = document.createElement('div'); outlineEl.id = 'outline'
let outlineTimer: number | undefined
function renderOutline(): void {
  clearTimeout(outlineTimer)
  outlineTimer = window.setTimeout(async () => {
    const m = active?.model
    outlineEl.innerHTML = ''
    if (!m) return
    const syms = await documentSymbols(m).catch(() => [] as Sym[])
    if (active?.model !== m) return
    if (!syms.length) { outlineEl.innerHTML = '<div class="dbg-empty">No symbols<br><span class="dim">(needs a language server for this file type)</span></div>'; return }
    const add = (list: Sym[], depth: number) => {
      for (const sy of list) {
        const r = document.createElement('div'); r.className = 'node'; r.style.paddingLeft = depth * 14 + 8 + 'px'
        r.title = symbolKindLabel(sy.kind)
        const k = document.createElement('span'); k.className = 'sk sk' + sy.kind; k.textContent = symbolKindLabel(sy.kind)[0].toUpperCase()
        const n = document.createElement('span'); n.textContent = sy.name
        r.append(k, n)
        r.onclick = () => { editor.setPosition({ lineNumber: sy.line, column: sy.col }); editor.revealLineInCenter(sy.line); editor.focus() }
        outlineEl.appendChild(r)
        add(sy.children, depth + 1)
      }
    }
    add(syms, 0)
  }, 400)
}
// The language server may become ready after the file opened, so retry while the window is visible and empty.
setInterval(() => { if (outlineEl.offsetParent && active && !outlineEl.querySelector('.node')) renderOutline() }, 3000)
editor.onDidChangeModel(renderOutline)
editor.onDidChangeModelContent(renderOutline)
registerWindow({ id: 'outline', kind: 'outline', icon: 'outline', el: outlineEl, title: () => 'Outline', onShow: renderOutline })
registerWindow({ id: 'output', kind: 'output', icon: 'output', el: $('output'), title: () => 'Output' })
registerWindow({ id: 'search', kind: 'search', icon: 'search', el: $('search'), title: () => 'Find in Files', onShow: () => { searchInput.focus(); searchInput.select() } })
renderDocks()
setStatus('Ready. Open a folder to begin.')
;(async () => {
  const sess = await api.getState()
  setLayout(sess.layout)
  Object.assign(settings, sanitize(sess.settings))
  // One-time switch for profiles saved before the Omarchy look existed (both can be changed back in Settings > Appearance).
  if (sess.settings && sess.settings.uiStyle === undefined) { settings.uiStyle = 'omarchy'; settings.theme = 'tokyo-night' }
  applyAll()
  settingsSeen = sess.settings ? JSON.stringify({ ...settings, ...sanitize(sess.settings) }) : ''
  dbg.restore(sess.breakpoints)
  if (Array.isArray(sess.watches)) dbg.watches.push(...sess.watches.filter((w: unknown) => typeof w === 'string'))
  if (Array.isArray(sess.recents)) recents = sess.recents.filter((r: any) => r && typeof r.path === 'string').map((r: any) => ({ path: r.path, at: Number(r.at) || 0 }))
  if (sess.projectSessions && typeof sess.projectSessions === 'object') projectSessions = sess.projectSessions
  if (sess.newProjectPrefs && typeof sess.newProjectPrefs === 'object') newProjectPrefs = sess.newProjectPrefs
  if (sess.treeView === 'files' || sess.treeView === 'solution') treeView = sess.treeView
  scriptsOnly = sess.scriptsOnly === true
  if (sess.previewOpen) previewWanted = true
  if (typeof sess.previewRatio === 'number' && sess.previewRatio >= 0.15 && sess.previewRatio <= 0.85) previewRatio = sess.previewRatio
  renderDocks()
  if (sess.folder && !recents.some((r) => r.path === sess.folder)) recents.push({ path: sess.folder, at: 0 })
  // Launched with something to open (a solution, folder or file): go straight to it instead of the start screen.
  const launch = await api.launchPaths()
  api.onOpenPath((p) => void openLaunchPath(p))
  if (launch.length) {
    for (const p of launch) await openLaunchPath(p)
    if (root) return
  }
  // A second window does not reopen the project the first one already has.
  if (!sess.folder || settings.startup === 'welcome' || await api.openElsewhere(sess.folder, false)) { showStart(); return }
  restoring = true
  try {
    await api.readDir(sess.folder)
    await openFolderPath(sess.folder, sess)
  } catch { setStatus('Previous folder is no longer available') }
  finally { restoring = false; persist() }
})()
