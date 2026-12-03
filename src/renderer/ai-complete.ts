// Local AI code completion: grey inline suggestions from a model served by Ollama on this machine (Tab accepts).
// The page talks to Ollama directly (its fill-in-the-middle API), so requests can be cancelled the moment you keep typing.
import * as monaco from 'monaco-editor'
import { settings } from './settings'
import { CONTEXT_TOKENS } from './ai-chat'

const DEBOUNCE_MS = 300
const PREFIX_CHARS = 3000, SUFFIX_CHARS = 800
const COMMENT_SUFFIX_CHARS = 2400 // a comment describes the code below it, so let the model see more of that
const RETRY_AFTER_MS = 30000 // after a failed request, stay quiet this long instead of failing on every keystroke

type Last = { uri: string; line: number; before: string; text: string }
let last: Last | null = null // the suggestion on screen: typing along it re-uses it instead of asking again
let inFlight: AbortController | null = null
let quietUntil = 0
let lastError = ''

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Drops what the model repeats from the code that already follows the cursor (usually a closing brace). */
function trimToSuffix(text: string, suffix: string): string {
  // Compared with its indentation, so the closing brace of an inner block is not mistaken for the outer one that follows.
  const next = suffix.split('\n').map((l) => l.trimEnd()).find((l) => l.trim().length > 0)
  if (!next) return text
  const lines = text.split('\n')
  for (let i = 1; i < lines.length; i++) if (lines[i].trimEnd() === next) return lines.slice(0, i).join('\n')
  return text
}

// What to ask for. line: the rest of this line. block: a few lines of code. doc: a whole documentation comment.
type Mode = 'line' | 'block' | 'doc'
const LIMITS: Record<Mode, { tokens: number; stop: string[] }> = {
  line: { tokens: 48, stop: ['\n'] }, block: { tokens: 96, stop: ['\n\n'] }, doc: { tokens: 220, stop: [] }
}
const DOC_START = /^(\/\/\/|\/\/!|\/\*\*|\*(?!\/))/ // "///", "//!", "/**", or a " * " continuation line
const COMMENT_START = /^(\/\/|\/\*|\*|#(?!\s*(include|define|if|ifdef|ifndef|else|elif|endif|pragma|region|endregion|nullable)\b)|--)/

/** Keeps only the comment: the model tends to carry on into the code below it. */
function keepDocComment(text: string, marker: string): string {
  const slashes = marker.startsWith('//')
  const lines = text.split('\n'), out = [lines[0]]
  if (!slashes && lines[0].includes('*/')) return lines[0].slice(0, lines[0].indexOf('*/') + 2)
  for (const l of lines.slice(1)) {
    const t = l.trimStart()
    if (!(slashes ? t.startsWith(marker) : t.startsWith('*'))) break
    out.push(l)
    if (!slashes && t.includes('*/')) break
  }
  return out.join('\n')
}

// Comment syntax for "Write Documentation Comment".
const DOC_PREFIX: Record<string, string> = {
  csharp: '/// ', cpp: '/// ', c: '/// ', rust: '/// ', swift: '/// ', fsharp: '/// ',
  javascript: '/**', typescript: '/**', java: '/**', kotlin: '/**', php: '/**', scala: '/**',
  python: '# ', ruby: '# ', shell: '# ', yaml: '# ', powershell: '# ', r: '# ', lua: '-- ', sql: '-- '
}

async function ask(prefix: string, suffix: string, mode: Mode, signal: AbortSignal): Promise<string> {
  const res = await fetch(settings.aiUrl.replace(/\/+$/, '') + '/api/generate', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: settings.aiModel, prompt: prefix, suffix, stream: false, keep_alive: '15m',
      options: { temperature: 0.1, num_predict: LIMITS[mode].tokens, stop: LIMITS[mode].stop, num_ctx: CONTEXT_TOKENS }
    })
  })
  if (!res.ok) {
    const detail = await res.json().then((j) => String(j?.error ?? ''), () => '')
    if (res.status === 404) throw new Error(`model "${settings.aiModel}" is not installed (run: ollama pull ${settings.aiModel})`)
    if (/does not support (insert|suffix)/i.test(detail)) throw new Error(`model "${settings.aiModel}" cannot complete in the middle of code; use a coder model such as qwen2.5-coder`)
    throw new Error(detail || `Ollama answered ${res.status}`)
  }
  const j = await res.json()
  const text = String(j.response ?? '')
  // Ran into the length limit: the last line is probably cut off mid-statement, so leave it out.
  return j.done_reason === 'length' && text.includes('\n') ? text.slice(0, text.lastIndexOf('\n')) : text
}

export function initAiComplete(editor: monaco.editor.IStandaloneCodeEditor, setStatus: (s: string) => void): void {
  monaco.languages.registerInlineCompletionsProvider({ pattern: '**' }, {
    async provideInlineCompletions(model, position, _context, token) {
      const none = { items: [] }
      if (!settings.aiComplete || !settings.aiModel || model.getLanguageId() === 'plaintext') return none
      const lineText = model.getLineContent(position.lineNumber)
      const before = lineText.slice(0, position.column - 1), after = lineText.slice(position.column - 1)
      // Only at the end of a line, or just before closing punctuation: suggestions in the middle of a line get in the way.
      if (/[^\s)\]}>"'`;,]/.test(after)) return none
      const uri = model.uri.toString()
      const item = (text: string) => ({ items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] })

      // Still typing along the suggestion that is showing: keep the rest of it.
      if (last && last.uri === uri && last.line === position.lineNumber && before.startsWith(last.before)) {
        const typed = before.slice(last.before.length)
        if (typed.length < last.text.length && last.text.startsWith(typed)) return item(last.text.slice(typed.length))
      }
      if (Date.now() < quietUntil) return none
      await sleep(DEBOUNCE_MS)
      if (token.isCancellationRequested) return none

      const start = model.getOffsetAt(position), full = model.getValue()
      const prefix = full.slice(Math.max(0, start - PREFIX_CHARS), start)
      if (!prefix.trim()) return none
      // A blank line gets a few lines of code; anywhere else just the rest of the line, which is quicker and rambles less.
      // A documentation comment ("///", "/**") is written out in full: summary, parameters, return value.
      const lead = before.trim()
      const docMarker = DOC_START.exec(lead)?.[1]
      const mode: Mode = !lead ? 'block' : docMarker ? 'doc' : 'line'
      const suffix = full.slice(start, start + (COMMENT_START.test(lead) ? COMMENT_SUFFIX_CHARS : SUFFIX_CHARS))
      inFlight?.abort()
      const ctl = (inFlight = new AbortController())
      const sub = token.onCancellationRequested(() => ctl.abort())
      try {
        let text = (await ask(prefix, suffix, mode, ctl.signal)).replace(/\r/g, '')
        if (lastError) { lastError = ''; setStatus('Local AI: connected') }
        if (docMarker) text = keepDocComment(text, docMarker)
        text = trimToSuffix(text, suffix).replace(/\s+$/, '')
        // The rest of the line is replaced by nothing, so do not repeat it.
        const tail = after.trim()
        if (tail && text.endsWith(tail)) text = text.slice(0, -tail.length)
        if (!text.trim() || token.isCancellationRequested) return none
        last = { uri, line: position.lineNumber, before, text }
        return item(text)
      } catch (e) {
        if (ctl.signal.aborted) return none
        quietUntil = Date.now() + RETRY_AFTER_MS
        const msg = e instanceof TypeError ? `Ollama is not reachable at ${settings.aiUrl}` : (e as Error).message
        if (msg !== lastError) { lastError = msg; setStatus('Local AI: ' + msg) }
        return none
      } finally { sub.dispose(); if (inFlight === ctl) inFlight = null }
    },
    disposeInlineCompletions() { /* nothing to free */ }
  })

  // Starts a documentation comment above the line the cursor is on and asks for a suggestion to fill it (Tab accepts).
  editor.addAction({
    id: 'forge.aiDocComment', label: 'Write Documentation Comment (Local AI)',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyD],
    contextMenuGroupId: '1_modification', contextMenuOrder: 3,
    run: (ed) => {
      const model = ed.getModel(), pos = ed.getPosition()
      if (!model || !pos) return
      if (!settings.aiComplete) { setStatus('Local AI is off (Settings > Local AI)'); return }
      // Use the next line with code on it, so the cursor may also sit on the blank line above a function.
      let line = pos.lineNumber
      while (line < model.getLineCount() && !model.getLineContent(line).trim()) line++
      const indent = /^\s*/.exec(model.getLineContent(line))![0]
      const prefix = DOC_PREFIX[model.getLanguageId()] ?? '// '
      // "/**" comments are opened and closed up front, with the cursor on a " * " line between: the model then writes
      // the description and tags. Left to close the comment itself it stops after a few words.
      const block = prefix === '/**'
      const start = indent + (block ? ' * ' : prefix)
      const text = block ? `${indent}/**\n${start}\n${indent} */\n` : start + '\n'
      ed.pushUndoStop()
      ed.executeEdits('forge.aiDocComment', [{ range: new monaco.Range(line, 1, line, 1), text }])
      ed.pushUndoStop()
      ed.setPosition({ lineNumber: block ? line + 1 : line, column: start.length + 1 })
      ed.focus()
      ed.trigger('forge.aiDocComment', 'editor.action.inlineSuggest.trigger', {})
    }
  })
}
/** Settings changed: forget the back-off so a corrected address or model is tried straight away. */
export function aiSettingsChanged(): void { quietUntil = 0; lastError = ''; last = null }
