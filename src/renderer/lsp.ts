import * as monaco from 'monaco-editor'
import type { Api } from '../preload'

const api = (): Api => (window as any).api

// monaco language id -> server key
const SERVER_FOR: Record<string, string> = { c: 'clangd', cpp: 'clangd', csharp: 'csharp' }
const LANGS_FOR: Record<string, string[]> = { clangd: ['c', 'cpp'], csharp: ['csharp'] }
// Files each server wants to hear about when they change on disk outside the editor.
const WATCHED: Record<string, RegExp> = { clangd: /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/i, csharp: /\.(cs|csproj|slnx?|props|targets)$/i }

export type Problem = { uri: string; path: string; severity: number; message: string; line: number; col: number; source?: string }

type Session = { id: number; key: string; caps: any; opened: Set<string> }
const sessions = new Map<string, Promise<Session | null>>()
const byId = new Map<number, Session>()
const diagnostics = new Map<string, Problem[]>()
const rawDiagnostics = new Map<string, any[]>() // as the server sent them, to hand back when asking for quick fixes
let onProblems: (all: Problem[]) => void = () => {}
let onStatus: (msg: string) => void = () => {}
let root = ''

const norm = (uri: string) => monaco.Uri.parse(uri).toString()
const toPos = (p: monaco.IPosition) => ({ line: p.lineNumber - 1, character: p.column - 1 })
const toRange = (r: any): monaco.IRange => ({
  startLineNumber: r.start.line + 1, startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1, endColumn: r.end.character + 1
})
const fromRange = (r: monaco.IRange) => ({
  start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
  end: { line: r.endLineNumber - 1, character: r.endColumn - 1 }
})
const md = (v: any): monaco.IMarkdownString[] => {
  if (!v) return []
  if (Array.isArray(v)) return v.flatMap(md)
  if (typeof v === 'string') return [{ value: v }]
  if (v.kind) return [{ value: v.value }]
  if (v.language) return [{ value: '```' + v.language + '\n' + v.value + '\n```' }]
  return []
}

export function initLsp(opts: { onProblems: (all: Problem[]) => void; onStatus: (m: string) => void }): void {
  onProblems = opts.onProblems
  onStatus = opts.onStatus
  api().onLspNotification((id, method, params) => {
    if (method === 'workspace/applyEdit') { void applyWorkspaceEdit(params?.edit); return }
    if (method !== 'textDocument/publishDiagnostics') return
    // Without the project's referenced assemblies every C# error is noise ("String is not defined"): show the one real cause instead.
    if (missingRefs && byId.get(id)?.key === 'csharp') params = { ...params, diagnostics: [] }
    const key = norm(params.uri)
    rawDiagnostics.set(key, params.diagnostics ?? [])
    const model = monaco.editor.getModel(monaco.Uri.parse(params.uri))
    const path = monaco.Uri.parse(params.uri).fsPath
    const list: Problem[] = params.diagnostics.map((d: any) => ({
      uri: key, path, severity: d.severity ?? 1, message: d.message, source: d.source,
      line: d.range.start.line + 1, col: d.range.start.character + 1
    }))
    if (list.length) diagnostics.set(key, list); else diagnostics.delete(key)
    if (model) {
      monaco.editor.setModelMarkers(model, 'lsp', params.diagnostics.map((d: any) => ({
        ...toRange(d.range), message: d.message, source: d.source, code: d.code === undefined ? undefined : String(d.code),
        tags: d.tags,
        severity: ({ 1: monaco.MarkerSeverity.Error, 2: monaco.MarkerSeverity.Warning,
          3: monaco.MarkerSeverity.Info, 4: monaco.MarkerSeverity.Hint } as any)[d.severity ?? 1]
      })))
    }
    onProblems([...diagnostics.values()].flat())
  })
  // Edits made outside the editor (Claude in the terminal, Unity, git) to files that aren't open: without this the
  // server keeps its startup copy of them and reports names they now define as missing.
  api().onTreeChanged((changes) => {
    if (changes.some((c) => /\.csproj$/i.test(c.path))) void checkCSharpRefs(root)
    for (const p of sessions.values()) void p.then((s) => {
      if (!s) return
      const list = changes.filter((c) => WATCHED[s.key]?.test(c.path))
        .map((c) => ({ uri: monaco.Uri.file(c.path).toString(), type: c.type }))
        .filter((c) => !s.opened.has(c.uri)) // open files are kept in sync through the editor
      if (list.length) api().lspNotify(s.id, 'workspace/didChangeWatchedFiles', { changes: list })
    })
  })
}

export function setLspRoot(dir: string): void {
  if (root && root !== dir) { api().lspStopAll(); sessions.clear(); byId.clear(); diagnostics.clear(); rawDiagnostics.clear(); onProblems([]) }
  if (root !== dir) api().watchTree(dir)
  root = dir
  void checkCSharpRefs(dir)
}

// ---- C# projects whose referenced assemblies are missing (typically a Unity project whose editor version is not installed) ----
const REFS_KEY = 'forge:missing-references'
let missingRefs = false
async function checkCSharpRefs(dir: string): Promise<void> {
  let message = '', at = dir
  try {
    const entries = await api().readDir(dir)
    const projects = entries.filter((e) => !e.isDir && /\.csproj$/i.test(e.name))
    const unity = await api().pathExists(`${dir}/ProjectSettings/ProjectVersion.txt`)
    if (unity && !projects.length) message = 'C# error checking is off: this Unity project has no project files yet. Open it in Unity and choose Settings > External Tools > Regenerate project files, then reopen the folder.'
    for (const p of projects.slice(0, 4)) {
      if (message) break
      const text = await api().readFile(p.path)
      const hints = [...text.matchAll(/<HintPath>([^<]+)<\/HintPath>/g)].map((m) => m[1].trim())
      // One file per folder is enough to tell whether an install is there.
      const perDir = new Map<string, string>()
      for (const h of hints) { const d = h.replace(/[\\/][^\\/]*$/, ''); if (!perDir.has(d)) perDir.set(d, h) }
      const abs = (h: string) => (/^([a-zA-Z]:|[\\/])/.test(h) ? h : `${dir}/${h}`)
      const missing: string[] = []
      await Promise.all([...perDir.values()].map(async (h) => { if (!(await api().pathExists(abs(h)))) missing.push(h) }))
      if (!missing.length) continue
      at = p.path
      const editor = /^(.*?[\\/]Editor[\\/][^\\/]+)[\\/]/.exec(missing.find((m) => /Unity/i.test(m)) ?? '')?.[1]
      message = editor
        ? `C# error checking is off: this project is set up for the Unity editor at ${editor}, which is not installed. Install that version in Unity Hub (or open the project in the version you have, so Unity rewrites the project files), then reopen the folder.`
        : `C# error checking is off: ${p.name} references assemblies that do not exist (for example ${missing[0]}). Restore or rebuild the project, then reopen the folder.`
    }
  } catch { /* unreadable project: leave checking on */ }
  if (dir !== root) return
  const was = missingRefs
  missingRefs = !!message
  if (message) {
    // Drop anything the server already reported and leave a single explanation in the Problems list.
    for (const k of [...diagnostics.keys()]) if (/\.cs$/i.test(k)) { diagnostics.delete(k); const m = monaco.editor.getModel(monaco.Uri.parse(k)); if (m) monaco.editor.setModelMarkers(m, 'lsp', []) }
    diagnostics.set(REFS_KEY, [{ uri: REFS_KEY, path: at, severity: 2, message, line: 1, col: 1, source: 'Forge' }])
    onStatus(message)
  } else {
    diagnostics.delete(REFS_KEY)
    if (was) onStatus('Project references found again. Reopen the folder to turn C# error checking back on.')
  }
  onProblems([...diagnostics.values()].flat())
}

function syncKind(caps: any): number {
  const s = caps?.textDocumentSync
  return typeof s === 'number' ? s : s?.change ?? 1
}

async function startSession(key: string): Promise<Session | null> {
  const r = await api().lspStart(key, root)
  if (r.error || r.id === undefined) { onStatus(`${key}: ${r.error}`); return null }
  onStatus(`${key}: starting…`)
  const init = await api().lspRequest(r.id, 'initialize', {
    processId: null,
    rootUri: monaco.Uri.file(root).toString(),
    workspaceFolders: [{ uri: monaco.Uri.file(root).toString(), name: root.split(/[\\/]/).pop() }],
    capabilities: {
      textDocument: {
        synchronization: { didSave: true },
        completion: {
          contextSupport: true,
          completionItem: {
            snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], commitCharactersSupport: true, deprecatedSupport: true,
            preselectSupport: true, labelDetailsSupport: true, insertReplaceSupport: true, tagSupport: { valueSet: [1] },
            resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] }
          }
        },
        codeAction: {
          dataSupport: true, isPreferredSupport: true, resolveSupport: { properties: ['edit', 'command'] },
          codeActionLiteralSupport: { codeActionKind: { valueSet: ['', 'quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports', 'source.fixAll'] } }
        },
        semanticTokens: {
          requests: { full: true, range: false }, formats: ['relative'], multilineTokenSupport: false, overlappingTokenSupport: false,
          tokenTypes: ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator'],
          tokenModifiers: ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary']
        },
        inlayHint: {}, codeLens: {}, implementation: {}, typeDefinition: {}, documentHighlight: {},
        foldingRange: { lineFoldingOnly: true }, rangeFormatting: {}, onTypeFormatting: {},
        hover: { contentFormat: ['markdown', 'plaintext'] },
        signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'] } },
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        definition: {}, references: {}, formatting: {}, rename: { prepareSupport: false },
        publishDiagnostics: {}
      },
      workspace: { workspaceFolders: true, configuration: true, didChangeWatchedFiles: { dynamicRegistration: false }, applyEdit: true, workspaceEdit: { documentChanges: true }, executeCommand: {} }
    }
  }).catch((e) => { onStatus(`${key}: init failed (${e.message})`); return null })
  if (!init) return null
  api().lspNotify(r.id, 'initialized', {})
  const s: Session = { id: r.id, key, caps: init.capabilities, opened: new Set() }
  byId.set(r.id, s)
  registerProviders(s)
  onStatus(`${key}: ready`)
  return s
}

function sessionFor(lang: string): Promise<Session | null> | null {
  const key = SERVER_FOR[lang]
  if (!key || !root) return null
  if (!sessions.has(key)) sessions.set(key, startSession(key))
  return sessions.get(key)!
}

function textDocId(m: monaco.editor.ITextModel) { return { uri: m.uri.toString() } }

// ---- document sync ----
export async function attachModel(model: monaco.editor.ITextModel): Promise<void> {
  const p = sessionFor(model.getLanguageId())
  if (!p) return
  const s = await p
  if (!s) return
  const uri = model.uri.toString()
  const open = () => {
    if (s.opened.has(uri) || model.isDisposed()) return
    s.opened.add(uri)
    api().lspNotify(s.id, 'textDocument/didOpen', {
      textDocument: { uri, languageId: model.getLanguageId(), version: model.getVersionId(), text: model.getValue() }
    })
  }
  open()
  model.onDidChangeContent((e) => {
    if (!s.opened.has(uri)) return
    const full = syncKind(s.caps) === 1
    api().lspNotify(s.id, 'textDocument/didChange', {
      textDocument: { uri, version: model.getVersionId() },
      contentChanges: full
        ? [{ text: model.getValue() }]
        : e.changes.map((c) => ({ range: fromRange(c.range), rangeLength: c.rangeLength, text: c.text }))
    })
  })
  model.onWillDispose(() => {
    if (s.opened.delete(uri)) api().lspNotify(s.id, 'textDocument/didClose', { textDocument: { uri } })
    diagnostics.delete(norm(uri)); rawDiagnostics.delete(norm(uri))
    onProblems([...diagnostics.values()].flat())
  })
}

export function didSave(model: monaco.editor.ITextModel): void {
  const p = sessionFor(model.getLanguageId())
  p?.then((s) => s && api().lspNotify(s.id, 'textDocument/didSave', { textDocument: textDocId(model), text: model.getValue() }))
}

// ---- providers ----
const KIND: Record<number, monaco.languages.CompletionItemKind> = (() => {
  const K = monaco.languages.CompletionItemKind
  return { 1: K.Text, 2: K.Method, 3: K.Function, 4: K.Constructor, 5: K.Field, 6: K.Variable, 7: K.Class,
    8: K.Interface, 9: K.Module, 10: K.Property, 11: K.Unit, 12: K.Value, 13: K.Enum, 14: K.Keyword,
    15: K.Snippet, 16: K.Color, 17: K.File, 18: K.Reference, 19: K.Folder, 20: K.EnumMember, 21: K.Constant,
    22: K.Struct, 23: K.Event, 24: K.Operator, 25: K.TypeParameter }
})()

// ---- document symbols (outline / Go to Symbol) ----
export type Sym = { name: string; detail?: string; kind: number; line: number; col: number; children: Sym[] }
const symbolReq = new Map<string, (m: monaco.editor.ITextModel) => Promise<any>>()
const SYMKIND = monaco.languages.SymbolKind
const toSym = (x: any): Sym => {
  const r = x.selectionRange ?? x.range ?? x.location?.range
  return { name: x.name, detail: x.detail, kind: x.kind, line: (r?.start.line ?? 0) + 1, col: (r?.start.character ?? 0) + 1, children: (x.children ?? []).map(toSym) }
}
export async function documentSymbols(model: monaco.editor.ITextModel): Promise<Sym[]> {
  const f = symbolReq.get(model.getLanguageId())
  const res = f ? await f(model) : null
  return Array.isArray(res) ? res.map(toSym).sort((a, b) => a.line - b.line) : []
}
export const symbolKindLabel = (k: number): string => ({ 5: 'class', 6: 'method', 7: 'property', 8: 'field', 9: 'constructor', 10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 22: 'enum member', 23: 'struct', 3: 'namespace', 2: 'module' } as Record<number, string>)[k] ?? 'symbol'
void SYMKIND

const registered = new Set<string>()
function registerProviders(s: Session): void {
  const req = (method: string, params: unknown) => api().lspRequest(s.id, method, params).catch(() => null)
  for (const lang of LANGS_FOR[s.key]) {
    if (registered.has(lang)) continue
    registered.add(lang)
    const pos = (m: monaco.editor.ITextModel, p: monaco.Position) => ({ textDocument: textDocId(m), position: toPos(p) })

    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: s.caps.completionProvider?.triggerCharacters ?? ['.', ':', '>'],
      async provideCompletionItems(model, position, context) {
        const res = await req('textDocument/completion', { ...pos(model, position), context: { triggerKind: context.triggerKind + 1, triggerCharacter: context.triggerCharacter } })
        const items: any[] = Array.isArray(res) ? res : res?.items ?? []
        const w = model.getWordUntilPosition(position)
        const def: monaco.IRange = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn }
        return {
          incomplete: !!res?.isIncomplete,
          suggestions: items.map((i) => {
            const te = i.textEdit
            const range = te ? toRange(te.range ?? te.replace ?? te.insert) : def
            return {
              label: i.labelDetails ? { label: i.label, detail: i.labelDetails.detail, description: i.labelDetails.description } : i.label,
              kind: KIND[i.kind] ?? monaco.languages.CompletionItemKind.Text,
              preselect: i.preselect, commitCharacters: i.commitCharacters,
              tags: i.deprecated || i.tags?.includes(1) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
              _lsp: i,
              insertText: te?.newText ?? i.insertText ?? i.label,
              insertTextRules: i.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              range, detail: i.detail, sortText: i.sortText, filterText: i.filterText,
              documentation: i.documentation ? md(i.documentation)[0] : undefined,
              additionalTextEdits: i.additionalTextEdits?.map((e: any) => ({ range: toRange(e.range), text: e.newText }))
            } as monaco.languages.CompletionItem
          })
        }
      },
      // Fetched for the highlighted item only: its documentation, full signature and any `using` it needs to add.
      async resolveCompletionItem(item) {
        const raw = (item as any)._lsp
        if (!raw || !s.caps.completionProvider?.resolveProvider) return item
        const r = await req('completionItem/resolve', raw)
        if (!r) return item
        if (r.detail) item.detail = r.detail
        if (r.documentation) item.documentation = md(r.documentation)[0]
        if (r.additionalTextEdits?.length) item.additionalTextEdits = r.additionalTextEdits.map((e: any) => ({ range: toRange(e.range), text: e.newText }))
        return item
      }
    })
    monaco.languages.registerHoverProvider(lang, {
      async provideHover(model, position) {
        const h = await req('textDocument/hover', pos(model, position))
        return h?.contents ? { contents: md(h.contents), range: h.range ? toRange(h.range) : undefined } : null
      }
    })
    const locs = (res: any): monaco.languages.Location[] =>
      (Array.isArray(res) ? res : res ? [res] : []).map((l: any) => ({
        uri: monaco.Uri.parse(l.uri ?? l.targetUri), range: toRange(l.range ?? l.targetSelectionRange)
      }))
    monaco.languages.registerDefinitionProvider(lang, {
      async provideDefinition(model, position) { return locs(await req('textDocument/definition', pos(model, position))) }
    })
    monaco.languages.registerReferenceProvider(lang, {
      async provideReferences(model, position, context) {
        return locs(await req('textDocument/references', { ...pos(model, position), context }))
      }
    })
    symbolReq.set(lang, (m) => req('textDocument/documentSymbol', { textDocument: textDocId(m) }))
    monaco.languages.registerDocumentSymbolProvider(lang, {
      async provideDocumentSymbols(model) {
        const conv = (x: any): monaco.languages.DocumentSymbol => ({
          name: x.name, detail: x.detail ?? '', kind: (x.kind ?? 1) - 1 as monaco.languages.SymbolKind, tags: [],
          range: toRange(x.range ?? x.location.range), selectionRange: toRange(x.selectionRange ?? x.range ?? x.location.range),
          children: (x.children ?? []).map(conv)
        })
        const res = await symbolReq.get(lang)!(model)
        return Array.isArray(res) ? res.map(conv) : []
      }
    })
    monaco.languages.registerSignatureHelpProvider(lang, {
      signatureHelpTriggerCharacters: s.caps.signatureHelpProvider?.triggerCharacters ?? ['(', ','],
      async provideSignatureHelp(model, position) {
        const r = await req('textDocument/signatureHelp', pos(model, position))
        if (!r) return null
        return {
          value: {
            activeSignature: r.activeSignature ?? 0, activeParameter: r.activeParameter ?? 0,
            signatures: r.signatures.map((sig: any) => ({
              label: sig.label, documentation: md(sig.documentation)[0],
              parameters: (sig.parameters ?? []).map((p: any) => ({ label: p.label, documentation: md(p.documentation)[0] }))
            }))
          },
          dispose() {}
        }
      }
    })
    monaco.languages.registerDocumentFormattingEditProvider(lang, {
      async provideDocumentFormattingEdits(model, options) {
        const edits = await req('textDocument/formatting', {
          textDocument: textDocId(model), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces }
        })
        return (edits ?? []).map((e: any) => ({ range: toRange(e.range), text: e.newText }))
      }
    })
    if (s.caps.implementationProvider) monaco.languages.registerImplementationProvider(lang, {
      async provideImplementation(model, position) { return locs(await req('textDocument/implementation', pos(model, position))) }
    })
    if (s.caps.typeDefinitionProvider) monaco.languages.registerTypeDefinitionProvider(lang, {
      async provideTypeDefinition(model, position) { return locs(await req('textDocument/typeDefinition', pos(model, position))) }
    })
    if (s.caps.documentHighlightProvider) monaco.languages.registerDocumentHighlightProvider(lang, {
      async provideDocumentHighlights(model, position) {
        const r = await req('textDocument/documentHighlight', pos(model, position))
        return (r ?? []).map((h: any) => ({ range: toRange(h.range), kind: (h.kind ?? 1) - 1 }))
      }
    })
    if (s.caps.foldingRangeProvider) monaco.languages.registerFoldingRangeProvider(lang, {
      async provideFoldingRanges(model) {
        const r = await req('textDocument/foldingRange', { textDocument: textDocId(model) })
        return (r ?? []).filter((f: any) => f.endLine > f.startLine).map((f: any) => ({
          start: f.startLine + 1, end: f.endLine + 1,
          kind: f.kind === 'comment' ? monaco.languages.FoldingRangeKind.Comment : f.kind === 'imports' ? monaco.languages.FoldingRangeKind.Imports : f.kind === 'region' ? monaco.languages.FoldingRangeKind.Region : undefined
        }))
      }
    })
    if (s.caps.documentRangeFormattingProvider) monaco.languages.registerDocumentRangeFormattingEditProvider(lang, {
      async provideDocumentRangeFormattingEdits(model, range, options) {
        const edits = await req('textDocument/rangeFormatting', { textDocument: textDocId(model), range: fromRange(range), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } })
        return (edits ?? []).map((e: any) => ({ range: toRange(e.range), text: e.newText }))
      }
    })
    const otf = s.caps.documentOnTypeFormattingProvider
    if (otf) monaco.languages.registerOnTypeFormattingEditProvider(lang, {
      autoFormatTriggerCharacters: [otf.firstTriggerCharacter, ...(otf.moreTriggerCharacter ?? [])],
      async provideOnTypeFormattingEdits(model, position, ch, options) {
        const edits = await req('textDocument/onTypeFormatting', { ...pos(model, position), ch, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } })
        return (edits ?? []).map((e: any) => ({ range: toRange(e.range), text: e.newText }))
      }
    })
    // Quick fixes and refactorings (the lightbulb, Cmd/Ctrl+.).
    if (s.caps.codeActionProvider) monaco.languages.registerCodeActionProvider(lang, {
      async provideCodeActions(model, range, context) {
        const want = fromRange(range)
        const overlaps = (r: any) => !(r.end.line < want.start.line || r.start.line > want.end.line)
        const res = await req('textDocument/codeAction', {
          textDocument: textDocId(model), range: want,
          context: { diagnostics: (rawDiagnostics.get(norm(model.uri.toString())) ?? []).filter((d) => overlaps(d.range)), only: context.only ? [context.only] : undefined, triggerKind: context.trigger === 1 ? 1 : 2 }
        })
        const actions: monaco.languages.CodeAction[] = (res ?? []).map((a: any) => ({
          title: a.title, kind: a.kind ?? (typeof a.command === 'string' ? 'quickfix' : undefined), isPreferred: a.isPreferred,
          disabled: a.disabled?.reason,
          command: { id: APPLY_ACTION, title: a.title, arguments: [s.id, a] }
        }))
        return { actions, dispose() {} }
      }
    })
    // Colours identifiers by what they are (type, method, parameter…), which the regex highlighter cannot know.
    const st = s.caps.semanticTokensProvider
    if (st?.legend && st.full) monaco.languages.registerDocumentSemanticTokensProvider(lang, {
      getLegend: () => ({ tokenTypes: st.legend.tokenTypes, tokenModifiers: st.legend.tokenModifiers ?? [] }),
      async provideDocumentSemanticTokens(model) {
        const r = await req('textDocument/semanticTokens/full', { textDocument: textDocId(model) })
        return r?.data ? { data: new Uint32Array(r.data) } : null
      },
      releaseDocumentSemanticTokens() {}
    })
    if (s.caps.inlayHintProvider) monaco.languages.registerInlayHintsProvider(lang, {
      async provideInlayHints(model, range) {
        const r = await req('textDocument/inlayHint', { textDocument: textDocId(model), range: fromRange(range) })
        return {
          hints: (r ?? []).map((h: any) => ({
            position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
            label: typeof h.label === 'string' ? h.label : (h.label ?? []).map((p: any) => p.value).join(''),
            kind: h.kind, paddingLeft: h.paddingLeft, paddingRight: h.paddingRight
          })),
          dispose() {}
        }
      }
    })
    // Reference counts above types and members (off unless enabled in settings).
    if (s.caps.codeLensProvider) monaco.languages.registerCodeLensProvider(lang, {
      async provideCodeLenses(model) {
        const r = await req('textDocument/codeLens', { textDocument: textDocId(model) })
        return { lenses: (r ?? []).map((l: any) => ({ range: toRange(l.range), _lsp: l, command: l.command ? lensCommand(model, l) : undefined })), dispose() {} }
      },
      async resolveCodeLens(model, lens) {
        const raw = (lens as any)._lsp
        const r = s.caps.codeLensProvider?.resolveProvider ? await req('codeLens/resolve', raw) : raw
        return { ...lens, command: lensCommand(model, r ?? raw) }
      }
    })
    monaco.languages.registerRenameProvider(lang, {
      async provideRenameEdits(model, position, newName) {
        const we = await req('textDocument/rename', { ...pos(model, position), newName })
        const edits: monaco.languages.IWorkspaceTextEdit[] = []
        const changes = we?.changes ?? {}
        for (const uri of Object.keys(changes))
          for (const e of changes[uri]) edits.push({ resource: monaco.Uri.parse(uri), versionId: undefined, textEdit: { range: toRange(e.range), text: e.newText } })
        for (const dc of we?.documentChanges ?? [])
          for (const e of dc.edits ?? []) edits.push({ resource: monaco.Uri.parse(dc.textDocument.uri), versionId: undefined, textEdit: { range: toRange(e.range), text: e.newText } })
        return { edits }
      }
    })
  }
}

// ---- applying edits the server asks for (quick fixes, refactorings) ----
const APPLY_ACTION = 'forge.lsp.applyCodeAction'
const SHOW_REFS = 'forge.lsp.showReferences'
function lensCommand(model: monaco.editor.ITextModel, l: any): monaco.languages.Command {
  const title = l.command?.title ?? ''
  return { id: title ? SHOW_REFS : '', title, arguments: [model.uri.toString(), l.range.start.line + 1, l.range.start.character + 1] }
}
function editsByUri(we: any): Map<string, any[]> {
  const out = new Map<string, any[]>()
  const add = (uri: string, edits: any[]) => out.set(uri, [...(out.get(uri) ?? []), ...edits])
  for (const uri of Object.keys(we?.changes ?? {})) add(uri, we.changes[uri])
  for (const dc of we?.documentChanges ?? []) if (dc.textDocument && dc.edits) add(dc.textDocument.uri, dc.edits)
  return out
}
// Apply text edits to plain text (for files that are not open in the editor). Edits are applied back to front so offsets stay valid.
function applyToText(text: string, edits: any[]): string {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  const off = (p: any) => Math.min(text.length, (starts[p.line] ?? text.length) + p.character)
  const sorted = [...edits].sort((a, b) => off(b.range.start) - off(a.range.start))
  for (const e of sorted) text = text.slice(0, off(e.range.start)) + e.newText + text.slice(off(e.range.end))
  return text
}
export async function applyWorkspaceEdit(we: any): Promise<void> {
  for (const [uri, edits] of editsByUri(we)) {
    if (!edits.length) continue
    const model = monaco.editor.getModel(monaco.Uri.parse(uri))
    if (model) {
      // Through the editor so the change can be undone and the server hears about it.
      model.pushStackElement()
      model.pushEditOperations(null, edits.map((e: any) => ({ range: toRange(e.range), text: e.newText })), () => null)
      model.pushStackElement()
    } else {
      const path = monaco.Uri.parse(uri).fsPath
      try { await api().writeFile(path, applyToText(await api().readFile(path), edits)) } catch (e) { onStatus(`Could not edit ${path}: ${(e as Error).message}`) }
    }
  }
}
monaco.editor.registerCommand(APPLY_ACTION, async (_accessor, sessionId: number, action: any) => {
  const s = byId.get(sessionId)
  if (!s) return
  let a = action
  try {
    // csharp-ls sends actions without their edit and expects a resolve, though it does not advertise resolveProvider.
    if (!a.edit && !a.command && (a.data !== undefined || s.caps.codeActionProvider?.resolveProvider)) a = (await api().lspRequest(s.id, 'codeAction/resolve', a)) ?? a
    if (a.edit) await applyWorkspaceEdit(a.edit)
    const cmd = typeof a.command === 'string' ? a : a.command
    // The server answers a command by sending workspace/applyEdit, which is handled in initLsp.
    if (cmd?.command) await api().lspRequest(s.id, 'workspace/executeCommand', { command: cmd.command, arguments: cmd.arguments })
  } catch (e) { onStatus(`Quick fix failed: ${(e as Error).message}`) }
})
monaco.editor.registerCommand(SHOW_REFS, (_accessor, uri: string, line: number, column: number) => {
  const ed = monaco.editor.getEditors().find((e) => e.getModel()?.uri.toString() === uri)
  if (!ed) return
  ed.setPosition({ lineNumber: line, column }); ed.focus()
  ed.trigger('codelens', 'editor.action.referenceSearch.trigger', {})
})
