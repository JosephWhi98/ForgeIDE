// Source control: Git tool window, status-bar branch menu, editor gutter marks, explorer colours and a diff viewer.
import * as monaco from 'monaco-editor'
import type { WinAction } from './dock'
import { ICONS } from './icons'
import { showMenu, promptText, confirmBox } from './ui'
import { settings } from './settings'
import { writeCommitMessage } from './ai-assist'
import type { GitStatus, GitRes, Api } from '../preload/index'

const api = (window as unknown as { api: Api }).api

type Ctx = {
  editor: monaco.editor.IStandaloneCodeEditor
  getRoot: () => string | null
  getActivePath: () => string | null
  openFile: (p: string) => Promise<void>
  setStatus: (s: string) => void
  baseName: (p: string) => string
  langFor: (p: string) => string
  refreshUi: () => void
}
type GFile = GitStatus['files'][number]

const LETTER: Record<string, string> = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', T: 'M', '?': 'U' }
const isConflict = (f: GFile) => f.x === 'U' || f.y === 'U' || (f.x === 'A' && f.y === 'A') || (f.x === 'D' && f.y === 'D')
const colorClass = (l: string) => (l === 'A' || l === 'U' ? 'git-a' : l === 'D' || l === '!' ? 'git-d' : 'git-m')

export function initGit(ctx: Ctx) {
  const el = document.createElement('div'); el.id = 'git'
  let st: GitStatus | null = null
  let busy = false
  let history: { hash: string; author: string; when: string; subject: string }[] = []
  let message = ''
  let amend = false
  let lastSig = ''
  let writing: AbortController | null = null // Local AI is writing the commit message

  const top = () => st?.top ?? ctx.getRoot() ?? ''
  async function run(label: string, f: () => Promise<GitRes>, quiet = false): Promise<boolean> {
    if (busy) return false
    busy = true; render(); ctx.setStatus(label + '…')
    const r = await f()
    busy = false; lastSig = ''
    ctx.setStatus(r.ok ? (quiet ? '' : `${label} done`) : `${label} failed`)
    if (!r.ok) await confirmBox(`${label} failed`, r.err || r.out || 'Unknown error', 'OK')
    await refresh()
    return r.ok
  }

  // ----- status + decorations -----
  async function refresh(): Promise<void> {
    const root = ctx.getRoot()
    if (!root) { st = null; render(); updateStatusBar(); return }
    const next = await api.gitStatus(root)
    const hist = next.isRepo && next.top ? await api.gitLog(next.top) : []
    const sig = JSON.stringify([next, hist])
    const changed = sig !== lastSig
    lastSig = sig; st = next; history = hist
    // Only rebuild the DOM when something changed, so typing a commit message isn't interrupted by the 5s poll.
    if (changed) { render(); updateStatusBar() }
    colorTree()
    void decorate()
  }

  const byAbs = (): Map<string, string> => {
    const m = new Map<string, string>()
    for (const f of st?.files ?? []) m.set(f.abs.split('\\').join('/'), isConflict(f) ? '!' : LETTER[f.x === ' ' || f.x === '?' ? f.y : f.x] ?? 'M')
    return m
  }
  function colorTree(): void {
    const nodes = document.querySelectorAll<HTMLElement>('#tree .node[data-path]')
    const m = settings.gitColors ? byAbs() : new Map<string, string>()
    const dirs = new Set<string>()
    for (const p of m.keys()) { let d = p; for (;;) { const i = d.lastIndexOf('/'); if (i <= 0) break; d = d.slice(0, i); if (dirs.has(d)) break; dirs.add(d) } }
    nodes.forEach((n) => {
      n.classList.remove('git-m', 'git-a', 'git-d', 'git-dir')
      const p = (n.dataset.path ?? '').split('\\').join('/')
      const l = m.get(p)
      if (l) n.classList.add(colorClass(l))
      else if (n.dataset.dir && dirs.has(p)) n.classList.add('git-dir')
    })
  }

  let marks: monaco.editor.IEditorDecorationsCollection | null = null
  let decoSeq = 0
  async function decorate(): Promise<void> {
    const path = ctx.getActivePath()
    const seq = ++decoSeq
    if (!path || !st?.isRepo || !settings.gitGutter) { marks?.clear(); return }
    const hunks = await api.gitDiffLines(path)
    if (seq !== decoSeq || ctx.getActivePath() !== path) return
    const decos = hunks.map((h) => ({
      range: new monaco.Range(h.start, 1, h.end, 1),
      options: { isWholeLine: true, linesDecorationsClassName: 'git-gutter git-gutter-' + h.kind }
    }))
    if (!marks) marks = ctx.editor.createDecorationsCollection(decos)
    else marks.set(decos)
  }

  // ----- status bar -----
  function updateStatusBar(): void {
    const sb = document.getElementById('sb-git')!
    if (!st?.isRepo) { sb.innerHTML = ''; sb.onclick = null; sb.style.display = ctx.getRoot() ? '' : 'none'; if (ctx.getRoot()) { sb.textContent = 'No git'; sb.title = 'Not a git repository'; sb.style.cursor = 'pointer'; sb.onclick = () => ctx.refreshUi() } return }
    sb.style.display = ''
    sb.innerHTML = `<span class="ico">${ICONS.branch}</span><span></span>`
    ;(sb.lastChild as HTMLElement).textContent = (st.branch ?? '') + (st.ahead ? ` ↑${st.ahead}` : '') + (st.behind ? ` ↓${st.behind}` : '')
    sb.title = 'Branches'; sb.style.cursor = 'pointer'
    sb.onclick = (e) => branchMenu(e.clientX, (e.currentTarget as HTMLElement).getBoundingClientRect().top)
  }
  async function branchMenu(x: number, y: number): Promise<void> {
    if (!st?.isRepo) return
    const list = await api.gitBranches(top())
    const local = list.filter((b) => !b.remote), remote = list.filter((b) => b.remote && !local.some((l) => b.name.endsWith('/' + l.name)))
    const items = [
      { label: 'New Branch…', run: () => void newBranch() }, { sep: true, label: '' },
      ...local.map((b) => ({ label: (b.current ? '✓ ' : '    ') + b.name, disabled: b.current, run: () => void checkout(b.name) })),
      ...(remote.length ? [{ sep: true, label: '' }, ...remote.map((b) => ({ label: '    ' + b.name, run: () => void checkout(b.name.replace(/^[^/]+\//, '')) }))] : [])
    ]
    showMenu(x, Math.max(8, y - items.length * 28 - 14), items)
  }
  async function newBranch(): Promise<void> {
    const name = await promptText('New branch name', '', { confirm: 'Create' })
    if (name?.trim()) await run('Create branch', () => api.gitCheckout(top(), name.trim(), true))
  }
  async function checkout(name: string): Promise<void> { if (await run('Checkout ' + name, () => api.gitCheckout(top(), name, false))) ctx.setStatus('On branch ' + name) }

  // ----- diff viewer -----
  async function showDiff(f: GFile): Promise<void> {
    const t = top()
    const orig = f.x === 'A' || f.x === '?' ? '' : await api.gitShow(t, f.orig ?? f.path)
    let cur = ''
    if (f.y !== 'D' && f.x !== 'D') { try { cur = await api.readFile(f.abs) } catch { /* deleted */ } }
    const back = document.createElement('div'); back.className = 'modal-back diff-back'
    back.innerHTML = `<div class="diff-modal" tabindex="-1"><div class="diff-head"><span class="diff-title"></span><span class="dim">HEAD ↔ working copy</span><div class="spacer"></div><button class="icon-btn" title="Close (Esc)">✕</button></div><div class="diff-host"></div></div>`
    ;(back.querySelector('.diff-title') as HTMLElement).textContent = f.path
    document.body.appendChild(back)
    const lang = ctx.langFor(f.path)
    const o = monaco.editor.createModel(orig, lang), m = monaco.editor.createModel(cur, lang)
    const de = monaco.editor.createDiffEditor(back.querySelector('.diff-host') as HTMLElement, {
      automaticLayout: true, readOnly: true, renderSideBySide: innerWidth > 1100, originalEditable: false,
      fontFamily: settings.fontFamily, fontSize: settings.fontSize, minimap: { enabled: false }, scrollBeyondLastLine: false, fixedOverflowWidgets: true
    })
    de.setModel({ original: o, modified: m })
    const close = () => { de.dispose(); o.dispose(); m.dispose(); back.remove() }
    ;(back.querySelector('.icon-btn') as HTMLElement).onclick = close
    back.onmousedown = (e) => { if (e.target === back) close() }
    back.onkeydown = (e) => { if (e.key === 'Escape') close() }
    ;(back.querySelector('.diff-modal') as HTMLElement).focus()
    ;(window as any).__ide.diff = de
  }

  // ----- commit message from the staged changes (Local AI) -----
  async function writeMessage(): Promise<void> {
    if (writing) { writing.abort(); return }
    const current = el.querySelector<HTMLTextAreaElement>('.git-msg')?.value ?? message
    if (current.trim() && !(await confirmBox('Replace the commit message?', 'Local AI will write a new one from the staged changes.', 'Replace'))) return
    const ctl = (writing = new AbortController())
    // The window is rebuilt whenever git status changes, so always write into the box that is there now.
    const show = (text: string) => { message = text; const ta = el.querySelector<HTMLTextAreaElement>('.git-msg'); if (ta) ta.value = text }
    show(''); render(); ctx.setStatus('Local AI is writing the commit message…')
    try {
      let told = false
      show(await writeCommitMessage(top(), ctl.signal, show, () => { if (!told) { told = true; ctx.setStatus('Local AI is thinking before it writes the commit message…') } }))
      ctx.setStatus('Commit message written by Local AI: check it before committing')
    } catch (e) {
      ctx.setStatus(ctl.signal.aborted ? 'Stopped' : 'Local AI: ' + (e as Error).message)
    } finally {
      writing = null; render()
      el.querySelector<HTMLTextAreaElement>('.git-msg')?.focus()
    }
  }

  // ----- tool window -----
  const btn = (ic: string, title: string, f: () => void) => {
    const b = document.createElement('button'); b.className = 'icon-btn small'; b.title = title; b.innerHTML = ICONS[ic]; b.onclick = (e) => { e.stopPropagation(); f() }; return b
  }
  function fileRow(f: GFile, staged: boolean): HTMLElement {
    const r = document.createElement('div'); r.className = 'node git-row'
    const l = staged ? LETTER[f.x] ?? 'M' : isConflict(f) ? '!' : LETTER[f.y === ' ' ? f.x : f.y] ?? 'M'
    const badge = document.createElement('span'); badge.className = 'git-letter ' + colorClass(l); badge.textContent = l
    const name = document.createElement('span'); name.className = 'git-name'; name.textContent = ctx.baseName(f.path)
    const dir = document.createElement('span'); dir.className = 'dim git-dir-name'; dir.textContent = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''
    const tools = document.createElement('span'); tools.className = 'git-tools'
    if (!staged) {
      tools.append(btn('undo', 'Discard changes', async () => {
        const untracked = f.x === '?'
        if (await confirmBox('Discard changes?', `${f.path}\n${untracked ? 'This file is untracked and will be moved to the trash.' : 'Local changes will be lost.'}`, 'Discard'))
          await run('Discard', () => api.gitDiscard(top(), [{ path: f.path, untracked }]), true)
      }))
    }
    tools.append(btn(staged ? 'minus' : 'plus', staged ? 'Unstage' : 'Stage', () => void run(staged ? 'Unstage' : 'Stage', () => (staged ? api.gitUnstage : api.gitStage)(top(), [f.path]), true)))
    r.append(badge, name, dir, tools)
    r.title = f.path
    r.onclick = () => void showDiff(f)
    r.ondblclick = () => void ctx.openFile(f.abs)
    r.oncontextmenu = (e) => {
      e.preventDefault()
      showMenu(e.clientX, e.clientY, [
        { label: 'Show Diff', run: () => void showDiff(f) }, { label: 'Open File', run: () => void ctx.openFile(f.abs), disabled: l === 'D' },
        { sep: true, label: '' }, { label: staged ? 'Unstage' : 'Stage', run: () => void run('Stage', () => (staged ? api.gitUnstage : api.gitStage)(top(), [f.path]), true) }
      ])
    }
    return r
  }
  function section(title: string, files: GFile[], staged: boolean, all: () => void, allTitle: string): HTMLElement {
    const s = document.createElement('div'); s.className = 'git-section'
    const h = document.createElement('div'); h.className = 'git-head'
    const t = document.createElement('span'); t.textContent = `${title} (${files.length})`
    h.append(t, document.createElement('span'), btn(staged ? 'minus' : 'plus', allTitle, all))
    h.children[1].className = 'spacer'
    s.appendChild(h)
    for (const f of files) s.appendChild(fileRow(f, staged))
    return s
  }
  function render(): void {
    const keepMsg = el.querySelector<HTMLTextAreaElement>('.git-msg')
    if (keepMsg) message = keepMsg.value
    el.innerHTML = ''
    if (!ctx.getRoot()) { el.innerHTML = '<div class="dbg-empty">Open a folder first.</div>'; return }
    if (!st) { el.innerHTML = '<div class="dbg-empty">Loading…</div>'; return }
    if (!st.isRepo) {
      el.innerHTML = '<div class="dbg-empty">This folder is not a git repository.<br><br><button class="chip accent git-init">Initialize Repository</button></div>'
      ;(el.querySelector('.git-init') as HTMLElement).onclick = () => void run('Init', () => api.gitInit(ctx.getRoot()!))
      return
    }
    const staged = st.files.filter((f) => f.x !== ' ' && f.x !== '?' && !isConflict(f))
    const changes = st.files.filter((f) => f.x === '?' || f.y !== ' ' || isConflict(f))
    const head = document.createElement('div'); head.className = 'git-branch'
    head.innerHTML = `<span class="ico">${ICONS.branch}</span><b></b><span class="dim"></span>`
    ;(head.querySelector('b') as HTMLElement).textContent = st.branch ?? ''
    ;(head.querySelector('.dim') as HTMLElement).textContent = st.upstream ? `→ ${st.upstream}${st.ahead ? ` · ${st.ahead} ahead` : ''}${st.behind ? ` · ${st.behind} behind` : ''}` : 'no upstream'
    head.style.cursor = 'pointer'; head.onclick = (e) => void branchMenu(e.clientX, e.clientY + 160)
    el.appendChild(head)

    const box = document.createElement('div'); box.className = 'git-commit'
    const ta = document.createElement('textarea'); ta.className = 'git-msg modal-input'; ta.placeholder = 'Commit message'; ta.rows = 3; ta.value = message
    const row = document.createElement('div'); row.className = 'git-commit-row'
    const am = document.createElement('label'); am.innerHTML = '<input type="checkbox"> Amend'; const amc = am.firstChild as HTMLInputElement; amc.checked = amend; amc.onchange = () => { amend = amc.checked; update() }
    const go = document.createElement('button'); go.className = 'chip accent git-go'
    const update = () => {
      const can = !busy && (staged.length > 0 || amend) && ta.value.trim().length > 0
      go.disabled = !can; go.textContent = amend ? 'Amend' : `Commit${staged.length ? ` (${staged.length})` : ''}`
    }
    ta.oninput = () => { message = ta.value; update() }
    ta.onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !go.disabled) go.click() }
    go.onclick = async () => { if (await run('Commit', () => api.gitCommit(top(), ta.value.trim(), amend), true)) { message = ''; amend = false; render() } }
    row.append(am, Object.assign(document.createElement('span'), { className: 'spacer' }))
    if (settings.aiAssist) {
      const ai = btn(writing ? 'stop' : 'sparkle', writing ? 'Stop writing' : staged.length ? 'Write the message from the staged changes (Local AI)' : 'Stage changes first: the message is written from what is staged', () => void writeMessage())
      ai.classList.add('git-ai'); ai.disabled = !writing && (busy || !staged.length)
      row.append(ai)
    }
    row.append(go)
    box.append(ta, row); el.appendChild(box); update()

    if (staged.length) el.appendChild(section('Staged', staged, true, () => void run('Unstage', () => api.gitUnstage(top(), staged.map((f) => f.path)), true), 'Unstage all'))
    if (changes.length) el.appendChild(section('Changes', changes, false, () => void run('Stage', () => api.gitStage(top(), changes.map((f) => f.path)), true), 'Stage all'))
    if (!staged.length && !changes.length) el.appendChild(Object.assign(document.createElement('div'), { className: 'dbg-empty', textContent: 'Working tree clean' }))

    if (history.length) {
      const h = document.createElement('div'); h.className = 'git-section'
      h.innerHTML = '<div class="git-head"><span>History</span></div>'
      for (const c of history) {
        const r = document.createElement('div'); r.className = 'node git-commit-line'
        r.title = `${c.hash} · ${c.author} · ${c.when}`
        r.innerHTML = '<span class="git-hash"></span><span class="git-subject"></span><span class="dim git-when"></span>'
        ;(r.children[0] as HTMLElement).textContent = c.hash; (r.children[1] as HTMLElement).textContent = c.subject; (r.children[2] as HTMLElement).textContent = c.when
        h.appendChild(r)
      }
      el.appendChild(h)
    }
  }

  const actions = (): WinAction[] => [
    { icon: 'refresh', title: 'Refresh', run: () => void refresh() },
    { icon: 'down', title: 'Pull', run: () => void run('Pull', () => api.gitPull(top())) },
    { icon: 'up', title: 'Push', run: () => void run('Push', () => api.gitPush(top())) }
  ]

  setInterval(() => { if (document.hasFocus() && ctx.getRoot() && !busy) void refresh() }, 5000)
  window.addEventListener('focus', () => { if (ctx.getRoot()) void refresh() })
  render()
  return {
    el, actions, refresh, decorate, colorTree, branchMenu, newBranch, updateStatusBar, writeMessage, render,
    get writing() { return !!writing },
    get isRepo() { return !!st?.isRepo },
    fetch: () => run('Fetch', () => api.gitFetch(top()))
  }
}
