// Local AI actions: write a commit message from the staged changes, explain a problem / build error / failed test,
// and rewrite the selected code from an instruction. All of them ask the model in Settings > Local AI > "Model for these actions".
import * as monaco from 'monaco-editor'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import type { Api } from '../preload/index'
import type { WinAction } from './dock'
import { ICONS } from './icons'
import { settings } from './settings'
import { chat } from './ai-chat'

const api = (): Api => (window as unknown as { api: Api }).api
const md = new MarkdownIt({ html: false })
const isMac = navigator.platform.toLowerCase().includes('mac')
const failure = (e: unknown) => 'Local AI: ' + (e as Error).message

// ---------- commit message ----------
const DIFF_CHARS = 6000 // read in about 10 s on an M1; the summary of changed files is sent in full on top of this
const DIFF_FILES = 40
// Files nobody writes by hand: named in the summary, their contents left out.
const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|packages\.lock\.json|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock)$|\.(min\.(js|css)|map|meta|snap)$/

/** Fits a patch into the budget: generated files are not shown, and long files are cut so that every file keeps a share. */
export function fitDiff(diff: string, budget = DIFF_CHARS): string {
  const all = diff.split(/^(?=diff --git )/m).filter((p) => p.trim())
  const parts = all.slice(0, DIFF_FILES).map((p) => {
    const path = /^diff --git a\/(.+?) b\//.exec(p)?.[1] ?? ''
    return GENERATED.test(path) ? p.split('\n', 1)[0] + '\n(generated file, changes not shown)\n' : p
  })
  // Smallest first, so what a short file does not need goes to the longer ones.
  const order = parts.map((_, i) => i).sort((a, b) => parts[a].length - parts[b].length)
  let left = budget
  order.forEach((idx, n) => {
    const share = Math.floor(left / (order.length - n)), p = parts[idx]
    left -= Math.min(p.length, share)
    if (p.length <= share) return
    const cut = p.slice(0, share)
    const keep = cut.includes('\n') ? cut.slice(0, cut.lastIndexOf('\n')) : p.split('\n', 1)[0]
    parts[idx] = `${keep}\n(${p.split('\n').length - keep.split('\n').length} more lines not shown)\n`
  })
  return parts.join('') + (all.length > DIFF_FILES ? `(${all.length - DIFF_FILES} more files not shown)\n` : '')
}

/** The model sometimes wraps the message in a code fence or quotes, or labels it. */
function cleanMessage(t: string): string {
  let s = t.replace(/^\s*```[a-z]*\n?/i, '').replace(/```\s*$/, '').trim().replace(/^(commit message|message|summary)\s*:\s*/i, '')
  const quoted = /^(["'`])([\s\S]*)\1$/.exec(s)
  if (quoted) s = quoted[2].trim()
  return s.replace(/^([^\n]*[^.\n])\.(?=\n|$)/, '$1') // no full stop after the summary line
}

export async function writeCommitMessage(top: string, signal: AbortSignal, onText: (message: string) => void, onThinking?: () => void): Promise<string> {
  const { stat, diff } = await api().gitDiffStaged(top)
  if (!diff.trim() && !stat.trim()) throw new Error('nothing is staged')
  return cleanMessage(await chat({
    system: 'You write git commit messages. Reply with the commit message only: no quotes, no code fences, no explanation.',
    // The rules come after the diff: a long diff otherwise pushes them too far back for a small model to follow.
    user: `Files changed:\n${stat}\nStaged diff:\n${fitDiff(diff)}\n\n` +
      'Write a git commit message for the staged change above.\n\nFormat:\n<summary>\n\n- <detail>\n- <detail>\n\nRules:\n' +
      '- <summary> is one line in the imperative mood ("Add", "Fix", "Rename"), at most 70 characters, no full stop at the end. It is required.\n' +
      '- The "- " detail lines are optional: use them only when the change does several separate things, one line each, four at most.\n' +
      '- Say what changed in behaviour, not which lines moved.',
    maxTokens: 160, signal, onText: (t) => onText(cleanMessage(t)), onThinking
  }))
}

// ---------- explain ----------
/** Something to explain. `path` + `line` add the code around it to the question. */
export type Trouble = {
  kind: 'problem' | 'output' | 'test'
  message: string
  path?: string; line?: number
  /** Failed test: its name and stack trace. */
  name?: string; stack?: string
}
type Ctx = {
  editor: monaco.editor.IStandaloneCodeEditor
  getRoot: () => string | null
  setStatus: (s: string) => void
  baseName: (p: string) => string
  langFor: (p: string) => string
  reveal: (path: string, line: number) => void
  /** Bring the Local AI window forward. */
  show: () => void
  refreshUi: () => void
}

async function readText(path: string): Promise<string | null> {
  const open = monaco.editor.getModel(monaco.Uri.file(path))
  if (open) return open.getValue()
  try { return await api().readFile(path) } catch { return null }
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '\n(cut)' : s)
function around(text: string, line: number, before: number, after: number): { code: string; at: string } {
  const lines = text.split(/\r?\n/)
  return { code: lines.slice(Math.max(0, line - 1 - before), line + after).map((l) => l.slice(0, 220)).join('\n'), at: (lines[line - 1] ?? '').slice(0, 220) }
}

const EXPLAIN_SYSTEM = 'You explain compiler errors, warnings and test failures inside a code editor. Be brief, concrete and correct. Look at the types and names in the code shown before answering.'

export function initAiAssist(ctx: Ctx) {
  const el = document.createElement('div'); el.id = 'ai'
  let subject: Trouble | null = null
  let answer = '', problem = ''
  let running: AbortController | null = null
  let paint = 0
  let thinkingSince = 0 // when the model started reasoning, for models that do that before answering

  // A failed test points at its own code through the stack trace: prefer a frame inside the project.
  function locate(t: Trouble): Trouble {
    if (t.path || !t.stack) return t
    const frames = [...t.stack.matchAll(/ in (.+?):line (\d+)/g)].map((m) => ({ path: m[1], line: Number(m[2]) }))
    const root = ctx.getRoot()
    const hit = frames.find((f) => root && f.path.startsWith(root)) ?? frames[0]
    return hit ? { ...t, ...hit } : t
  }
  async function question(t: Trouble): Promise<string> {
    const text = t.path && t.line ? await readText(t.path) : null
    const src = text ? around(text, t.line!, 14, 8) : null
    const lang = t.path ? ctx.langFor(t.path) : ''
    const code = src ? `\`\`\`${lang === 'plaintext' ? '' : lang}\n${src.code}\n\`\`\`` : ''
    if (t.kind === 'test') {
      return `A test failed: ${t.name ?? ''}\n\nMessage:\n${clip(t.message, 1500)}\n\n` + (t.stack ? `Stack trace:\n${clip(t.stack, 1500)}\n\n` : '') +
        (src ? `Code around ${ctx.baseName(t.path!)} line ${t.line}:\n${code}\n\n` : '') +
        'Reply in this form:\n1. Cause: one or two sentences on the most likely reason the test fails.\n2. Where to look: the method or line to check next, and what to check there.\nDo not invent code you have not been shown.'
    }
    if (!src) {
      return `This appeared in the build or program output:\n${clip(t.message, 3000)}\n\n` +
        'Reply in this form:\n1. Cause: one or two sentences on what it means and the most likely reason.\n2. Fix: what to change or check. Do not invent code you have not been shown.'
    }
    return `Problem in ${ctx.baseName(t.path!)}, line ${t.line}:\n${clip(t.message, 1500)}\n\nLine ${t.line} is:\n${src.at}\n\nCode around it:\n${code}\n\n` +
      `Reply in this form:\n1. Cause: one or two sentences naming the exact expression on line ${t.line} that is wrong and why.\n2. Fix: the corrected line or lines in a code block.\nKeep the fix minimal and do not change what the code is meant to do.`
  }

  function render(): void {
    el.innerHTML = ''
    if (!subject) {
      const d = document.createElement('div'); d.className = 'dbg-empty'
      d.textContent = settings.aiAssist
        ? 'Right-click a problem, a line of build output or a failed test and choose “Explain with Local AI”.'
        : 'Local AI actions are off (Settings > Local AI).'
      el.appendChild(d); return
    }
    const head = document.createElement('div'); head.className = 'ai-head'
    const what = document.createElement('span'); what.className = 'ai-what'
    const where = subject.path && subject.line ? `${ctx.baseName(subject.path)}:${subject.line}` : ''
    what.textContent = subject.kind === 'test' ? `Failed test ${subject.name ?? ''}` : where || 'Output'
    if (where) { const s = subject; what.classList.add('link'); what.title = 'Go to ' + where; what.onclick = () => ctx.reveal(s.path!, s.line!) }
    const msg = document.createElement('span'); msg.className = 'ai-msg dim'; msg.textContent = subject.message.split('\n', 1)[0]; msg.title = subject.message.slice(0, 1200)
    head.append(what, msg)
    const body = document.createElement('div'); body.className = 'ai-body'
    if (problem) { body.classList.add('ai-err'); body.textContent = problem }
    else if (answer) body.innerHTML = DOMPurify.sanitize(md.render(answer))
    else if (!running) { body.classList.add('dim'); body.textContent = 'Stopped.' }
    else { body.classList.add('dim'); body.textContent = thinkingSince ? `Thinking… ${Math.round((Date.now() - thinkingSince) / 1000)} s` : 'Waiting for the model…' }
    const note = document.createElement('div'); note.className = 'ai-note'
    note.textContent = `${settings.aiChatModel} on this machine. Small models make mistakes: check the fix first.`
    el.append(head, body, note)
  }

  async function explain(t: Trouble): Promise<void> {
    if (!settings.aiAssist) { ctx.setStatus('Local AI actions are off (Settings > Local AI)'); return }
    running?.abort()
    const ctl = (running = new AbortController())
    subject = locate(t); answer = ''; problem = ''; thinkingSince = 0
    render(); ctx.show(); ctx.refreshUi()
    const repaint = (ms: number) => { if (!paint) paint = window.setTimeout(() => { paint = 0; if (running === ctl) render() }, ms) }
    try {
      const user = await question(subject)
      if (ctl.signal.aborted) return
      answer = await chat({
        system: EXPLAIN_SYSTEM, user, maxTokens: 320, signal: ctl.signal,
        onText: (all) => { answer = all; repaint(90) },
        onThinking: () => { thinkingSince ||= Date.now(); repaint(500) }
      })
    } catch (e) {
      if (!ctl.signal.aborted) problem = failure(e)
    } finally {
      if (running === ctl) { running = null; render(); ctx.refreshUi() }
    }
  }
  function stop(): void { running?.abort(); running = null; render(); ctx.refreshUi() }
  const actions = (): WinAction[] =>
    running ? [{ icon: 'stop', title: 'Stop', run: stop }] : subject ? [{ icon: 'refresh', title: 'Ask again', run: () => void explain(subject!) }] : []

  /** The problem under the cursor, or else the most severe one on that line. */
  function problemAtCursor(): monaco.editor.IMarker | undefined {
    const model = ctx.editor.getModel(), pos = ctx.editor.getPosition()
    if (!model || !pos) return undefined
    const under = (m: monaco.editor.IMarker) => Number(m.startLineNumber === m.endLineNumber && pos.column >= m.startColumn && pos.column <= m.endColumn)
    return monaco.editor.getModelMarkers({ resource: model.uri })
      .filter((m) => m.severity >= monaco.MarkerSeverity.Warning && m.startLineNumber <= pos.lineNumber && pos.lineNumber <= m.endLineNumber)
      .sort((a, b) => under(b) - under(a) || b.severity - a.severity)[0]
  }
  function explainAtCursor(): void {
    const model = ctx.editor.getModel(), here = problemAtCursor()
    if (!model || !here) { ctx.setStatus('No problem on this line to explain'); return }
    const code = typeof here.code === 'string' ? here.code : here.code?.value
    void explain({ kind: 'problem', message: (code ? code + ': ' : '') + here.message, path: model.uri.fsPath, line: here.startLineNumber })
  }

  // ---------- edit selection ----------
  const EDIT_CHARS = 4000 // about 100 lines: longer rewrites take minutes and drift
  /** The code inside the first fence of the reply (which may still be arriving), or the reply itself when it has none. */
  function fenced(t: string): string {
    const open = /(`{3,})[^\n]*\n/.exec(t)
    if (!open) return t.trimStart().startsWith('`') ? '' : t
    const rest = t.slice(open.index + open[0].length)
    const close = rest.search(new RegExp('^[ \\t]*' + open[1], 'm'))
    return close >= 0 ? rest.slice(0, close) : rest
  }
  const indentOf = (s: string): string => {
    const lines = s.split('\n').filter((l) => l.trim())
    let p = lines.length ? /^[ \t]*/.exec(lines[0])![0] : ''
    for (const l of lines) while (!l.startsWith(p)) p = p.slice(0, -1)
    return p
  }
  /** Puts the reply back at the selection's indentation: models often shift a block to the left margin. */
  function reindent(out: string, original: string): string {
    const want = indentOf(original), have = indentOf(out)
    return want === have ? out : out.split('\n').map((l) => (l.trim() ? want + l.slice(have.length) : l)).join('\n')
  }

  function editSelection(): void {
    const ed = ctx.editor, model = ed.getModel(), sel = ed.getSelection()
    if (!model || !sel) return
    if (!settings.aiAssist) { ctx.setStatus('Local AI actions are off (Settings > Local AI)'); return }
    // Whole lines; a selection that ends at the start of a line does not include that line.
    const first = sel.startLineNumber, last = sel.endLineNumber > first && sel.endColumn === 1 ? sel.endLineNumber - 1 : sel.endLineNumber
    const range = new monaco.Range(first, 1, last, model.getLineMaxColumn(last))
    const LF = monaco.editor.EndOfLinePreference.LF
    const original = model.getValueInRange(range, LF)
    if (!original.trim()) { ctx.setStatus('Select the code to change first'); return }
    if (original.length > EDIT_CHARS) { ctx.setStatus(`Selection is too long for the local model (${last - first + 1} lines; about 100 is the limit). Use Claude for larger edits.`); return }
    const version = model.getVersionId()
    const lang = model.getLanguageId(), name = ctx.baseName(model.uri.fsPath)
    const whole = model.getValue(LF), startAt = model.getOffsetAt(range.getStartPosition()), endAt = model.getOffsetAt(range.getEndPosition())
    const before = whole.slice(Math.max(0, startAt - 1500), startAt).replace(/^[^\n]*\n/, ''), after = whole.slice(endAt, endAt + 600).replace(/\n[^\n]*$/, '')
    const fence = original.includes('```') || before.includes('```') || after.includes('```') ? '`````' : '```'
    const block = (s: string) => `${fence}\n${s.replace(/^\n+|\n+$/g, '')}\n${fence}`

    const back = document.createElement('div'); back.className = 'modal-back diff-back'
    back.innerHTML = `<div class="diff-modal" tabindex="-1"><div class="diff-head ai-edit-head"><span class="ico">${ICONS.sparkle}</span>
      <input class="modal-input ai-edit-input" spellcheck="false" autocomplete="off" placeholder="What should change? For example: return early when the list is empty">
      <button class="chip ai-edit-go"></button><button class="chip accent ai-edit-ok">Accept</button><button class="icon-btn ai-edit-close" title="Close (Esc)">✕</button></div>
      <div class="ai-edit-note dim"></div><div class="diff-host"></div></div>`
    const q = <T extends HTMLElement>(c: string) => back.querySelector(c) as T
    const input = q<HTMLInputElement>('.ai-edit-input'), go = q<HTMLButtonElement>('.ai-edit-go'), ok = q<HTMLButtonElement>('.ai-edit-ok'), noteEl = q('.ai-edit-note')
    document.body.appendChild(back)
    const o = monaco.editor.createModel(original, lang), m = monaco.editor.createModel(original, lang)
    const de = monaco.editor.createDiffEditor(q('.diff-host'), {
      automaticLayout: true, readOnly: false, originalEditable: false, renderSideBySide: innerWidth > 1100,
      fontFamily: settings.fontFamily, fontSize: settings.fontSize, minimap: { enabled: false }, scrollBeyondLastLine: false, fixedOverflowWidgets: true,
      renderValidationDecorations: 'off' // the selection is checked on its own here, so names defined elsewhere would all be flagged
    })
    de.setModel({ original: o, modified: m })
    let job: AbortController | null = null
    let ready = false // a finished rewrite is showing
    const lines = first === last ? `Line ${first}` : `Lines ${first}–${last}`
    const say = (s: string, bad = false) => { noteEl.textContent = `${lines} of ${name} · ${settings.aiChatModel} · ${s}`; noteEl.classList.toggle('ai-err', bad) }
    const sync = () => { go.textContent = job ? 'Stop' : ready ? 'Try Again' : 'Generate'; go.disabled = !job && !input.value.trim(); ok.disabled = !!job || !ready }
    const close = () => { job?.abort(); de.dispose(); o.dispose(); m.dispose(); back.remove(); ed.focus() }

    async function generate(): Promise<void> {
      const instruction = input.value.trim()
      if (!instruction || job) return
      const ctl = (job = new AbortController())
      ready = false; sync(); say('Writing…')
      let painted = 0, thinking = false
      try {
        const reply = await chat({
          system: 'You edit code inside a code editor. Reply with the rewritten code in one code block and nothing else.',
          user: `Language: ${lang}\n\n` + (before.trim() ? `Code before the selection, for context only:\n${block(before)}\n\n` : '') +
            (after.trim() ? `Code after the selection, for context only:\n${block(after)}\n\n` : '') +
            `Selected code to rewrite:\n${block(original)}\n\nInstruction: ${instruction}\n\n` +
            'Reply with the complete rewritten selection, keeping its indentation and style. Change only what the instruction asks for.',
          maxTokens: Math.ceil(original.length / 2.5) + 300, temperature: 0.1, signal: ctl.signal,
          onText: (all) => { const now = performance.now(); if (!painted) say('Writing…'); if (now - painted > 120) { painted = now; m.setValue(reindent(fenced(all), original)) } },
          onThinking: () => { if (!thinking) { thinking = true; say('Thinking before it writes…') } }
        })
        const result = reindent(fenced(reply).replace(/\s+$/, ''), original)
        m.setValue(result)
        ready = result.trim().length > 0 && result !== original
        say(!result.trim() ? 'The model returned nothing. Try again or reword the instruction.'
          : result === original ? 'The model returned the code unchanged. Try a more specific instruction.'
          : `Check the change (you can edit the right-hand side), then Accept (${isMac ? '⌘' : 'Ctrl+'}Enter).`, !ready)
      } catch (e) {
        if (ctl.signal.aborted) say('Stopped.'); else say(failure(e), true)
      } finally {
        if (job === ctl) { job = null; sync() }
      }
    }
    function accept(): void {
      if (job || !ready) return
      if (model!.isDisposed() || model!.getVersionId() !== version) { say('The file changed while this was open. Close it and try again.', true); return }
      const text = m.getValue(LF)
      close()
      ed.pushUndoStop(); ed.executeEdits('forge.aiEdit', [{ range, text }]); ed.pushUndoStop()
      ctx.setStatus(`Edit applied (${isMac ? '⌘Z' : 'Ctrl+Z'} undoes it)`)
    }
    go.onclick = () => { if (job) job.abort(); else void generate() }
    ok.onclick = accept
    q('.ai-edit-close').onclick = close
    input.oninput = sync
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); void generate() } }
    back.onmousedown = (e) => { if (e.target === back) close() }
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (job) job.abort(); else close() }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); accept() }
    }, true)
    sync(); say('Enter writes the change, Esc closes.')
    input.focus()
    ;(window as any).__ide.aiEdit = { input, generate, accept, close, diff: de, state: () => ({ busy: !!job, ready, note: noteEl.textContent, result: m.getValue() }) }
  }

  // Editor commands. Hidden from the context menu while the actions are switched off.
  const enabled = ctx.editor.createContextKey<boolean>('forgeAiAssist', settings.aiAssist)
  // "Explain Problem" is only offered on a line that has an error or warning (a right-click moves the cursor there first).
  const problemHere = ctx.editor.createContextKey<boolean>('forgeAiProblemHere', false)
  const track = () => problemHere.set(!!problemAtCursor())
  ctx.editor.onDidChangeCursorPosition(track); ctx.editor.onDidChangeModel(track); monaco.editor.onDidChangeMarkers(track)
  ctx.editor.addAction({
    id: 'forge.aiEdit', label: 'Edit Selection with Local AI…', precondition: 'forgeAiAssist',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyK],
    contextMenuGroupId: '1_modification', contextMenuOrder: 4, run: () => editSelection()
  })
  ctx.editor.addAction({
    id: 'forge.aiExplain', label: 'Explain Problem with Local AI', precondition: 'forgeAiAssist && forgeAiProblemHere',
    contextMenuGroupId: '1_modification', contextMenuOrder: 5, run: () => explainAtCursor()
  })

  render()
  return {
    el, actions, explain, editSelection, explainAtCursor,
    /** Settings changed. */
    refresh: () => { enabled.set(settings.aiAssist); if (!running) render() },
    state: () => ({ busy: !!running, answer, problem, subject })
  }
}
