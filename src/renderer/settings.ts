// User settings: schema (drives the settings page), validation and applying them to the editor.
import * as monaco from 'monaco-editor'
import { THEMES, applyTheme, themeById, termTheme } from './themes'
import { insertSpacesFor } from './lang'

export type Settings = {
  theme: string; accent: string; uiStyle: 'omarchy' | 'forge'; windowOpacity: number; windowBlur: boolean
  fontFamily: string; fontSize: number; lineHeight: number; fontLigatures: boolean
  tabSize: number; insertSpaces: boolean; wordWrap: boolean; minimap: boolean; lineNumbers: 'on' | 'off' | 'relative'
  renderWhitespace: 'none' | 'boundary' | 'all'; bracketPairs: boolean; indentGuides: boolean; folding: boolean; stickyScroll: boolean
  cursorStyle: 'line' | 'block' | 'underline'; cursorBlinking: 'blink' | 'smooth' | 'solid'; smoothScrolling: boolean; mouseWheelZoom: boolean
  autoSave: 'off' | 'focus' | 'delay'; autoSaveDelay: number; formatOnSave: boolean; trimTrailingWhitespace: boolean; insertFinalNewline: boolean
  termFontSize: number; termCursor: 'block' | 'bar' | 'underline'; termScrollback: number
  semanticColors: boolean; inlayHints: boolean; codeLens: boolean
  startup: 'welcome' | 'last'; gitGutter: boolean; gitColors: boolean; usageBar: boolean; checkUpdates: boolean
  headroom: boolean; headroomPath: string
  aiComplete: boolean; aiUrl: string; aiModel: string; aiAssist: boolean; aiChatModel: string
}
export const DEFAULTS: Settings = {
  theme: 'tokyo-night', accent: '', uiStyle: 'omarchy', windowOpacity: 100, windowBlur: true,
  fontFamily: "'JetBrains Mono', Menlo, Consolas, monospace", fontSize: 13, lineHeight: 1.7, fontLigatures: false,
  tabSize: 4, insertSpaces: true, wordWrap: false, minimap: false, lineNumbers: 'on',
  renderWhitespace: 'none', bracketPairs: true, indentGuides: true, folding: true, stickyScroll: false,
  cursorStyle: 'line', cursorBlinking: 'smooth', smoothScrolling: true, mouseWheelZoom: false,
  autoSave: 'off', autoSaveDelay: 1000, formatOnSave: false, trimTrailingWhitespace: false, insertFinalNewline: false,
  termFontSize: 12.5, termCursor: 'block', termScrollback: 5000,
  semanticColors: true, inlayHints: false, codeLens: false,
  startup: 'welcome', gitGutter: true, gitColors: true, usageBar: true, checkUpdates: true,
  headroom: false, headroomPath: '',
  aiComplete: true, aiUrl: 'http://localhost:11434', aiModel: 'qwen2.5-coder:1.5b',
  aiAssist: true, aiChatModel: 'qwen2.5-coder:3b'
}
export const settings: Settings = { ...DEFAULTS }

type Field = { key: keyof Settings; label: string; desc?: string; group: string } & (
  | { type: 'bool' } | { type: 'number' | 'range'; min: number; max: number; step?: number; unit?: string } | { type: 'text' }
  | { type: 'select'; options: [string, string][] }
)
// Order here is the order on the settings page.
export const SCHEMA: Field[] = [
  { group: 'Appearance', key: 'uiStyle', label: 'Interface style', desc: 'Omarchy: monospace text, square corners, gaps and an accent border on the focused panel. Forge: the original rounded look.', type: 'select', options: [['omarchy', 'Omarchy'], ['forge', 'Forge']] },
  { group: 'Appearance', key: 'windowOpacity', label: 'Window opacity', desc: 'Lower it to see the desktop through the window backgrounds. Text, menus and dialogs stay solid.', type: 'range', min: 30, max: 100, unit: '%' },
  { group: 'Appearance', key: 'windowBlur', label: 'Blur behind window', desc: 'Blurs whatever is behind a see-through window so code stays readable. Only applies below 100% opacity.', type: 'bool' },
  { group: 'Editor', key: 'fontFamily', label: 'Font family', desc: 'CSS font stack for the editor.', type: 'text' },
  { group: 'Editor', key: 'fontSize', label: 'Font size', type: 'number', min: 8, max: 32 },
  { group: 'Editor', key: 'lineHeight', label: 'Line height', desc: 'Multiple of the font size.', type: 'number', min: 1, max: 3, step: 0.1 },
  { group: 'Editor', key: 'fontLigatures', label: 'Font ligatures', type: 'bool' },
  { group: 'Editor', key: 'tabSize', label: 'Tab size', type: 'number', min: 1, max: 8 },
  { group: 'Editor', key: 'insertSpaces', label: 'Insert spaces for tabs', type: 'bool' },
  { group: 'Editor', key: 'wordWrap', label: 'Word wrap', type: 'bool' },
  { group: 'Editor', key: 'minimap', label: 'Minimap', type: 'bool' },
  { group: 'Editor', key: 'lineNumbers', label: 'Line numbers', type: 'select', options: [['on', 'On'], ['relative', 'Relative'], ['off', 'Off']] },
  { group: 'Editor', key: 'renderWhitespace', label: 'Show whitespace', type: 'select', options: [['none', 'Never'], ['boundary', 'Boundaries'], ['all', 'Always']] },
  { group: 'Editor', key: 'bracketPairs', label: 'Colorize bracket pairs', type: 'bool' },
  { group: 'Editor', key: 'indentGuides', label: 'Indent guides', type: 'bool' },
  { group: 'Editor', key: 'folding', label: 'Code folding', type: 'bool' },
  { group: 'Editor', key: 'stickyScroll', label: 'Sticky scroll', desc: 'Keep the enclosing scopes pinned at the top.', type: 'bool' },
  { group: 'Editor', key: 'cursorStyle', label: 'Cursor style', type: 'select', options: [['line', 'Line'], ['block', 'Block'], ['underline', 'Underline']] },
  { group: 'Editor', key: 'cursorBlinking', label: 'Cursor animation', type: 'select', options: [['smooth', 'Smooth'], ['blink', 'Blink'], ['solid', 'Solid']] },
  { group: 'Editor', key: 'smoothScrolling', label: 'Smooth scrolling', type: 'bool' },
  { group: 'Editor', key: 'mouseWheelZoom', label: 'Zoom with ⌘/Ctrl + mouse wheel', type: 'bool' },
  { group: 'Code', key: 'semanticColors', label: 'Colour code by meaning', desc: 'Types, methods, parameters and constants get their own colours, from the language server.', type: 'bool' },
  { group: 'Code', key: 'inlayHints', label: 'Inline hints', desc: 'Show parameter names and inferred types inside the code.', type: 'bool' },
  { group: 'Code', key: 'codeLens', label: 'Reference counts', desc: 'Show how many references each type and member has, above it. Can be slow in large projects.', type: 'bool' },
  { group: 'Files', key: 'autoSave', label: 'Auto save', type: 'select', options: [['off', 'Off'], ['focus', 'When the window loses focus'], ['delay', 'After a delay']] },
  { group: 'Files', key: 'autoSaveDelay', label: 'Auto save delay (ms)', type: 'number', min: 200, max: 30000, step: 100 },
  { group: 'Files', key: 'formatOnSave', label: 'Format on save', desc: 'Uses the language server, when one is running for the file.', type: 'bool' },
  { group: 'Files', key: 'trimTrailingWhitespace', label: 'Trim trailing whitespace on save', type: 'bool' },
  { group: 'Files', key: 'insertFinalNewline', label: 'Ensure a final newline on save', type: 'bool' },
  { group: 'Terminal', key: 'termFontSize', label: 'Font size', type: 'number', min: 8, max: 28, step: 0.5 },
  { group: 'Terminal', key: 'termCursor', label: 'Cursor style', type: 'select', options: [['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']] },
  { group: 'Terminal', key: 'termScrollback', label: 'Scrollback lines', type: 'number', min: 500, max: 100000, step: 500 },
  { group: 'Claude', key: 'usageBar', label: 'Show usage bar in Claude windows', desc: 'Session and weekly limits, as shown by /usage.', type: 'bool' },
  { group: 'Claude', key: 'headroom', label: 'Run Claude through Headroom', desc: 'Starts Claude with "headroom wrap claude", so requests go through Headroom\'s local proxy to save context. Needs Headroom installed. Applies to Claude windows opened from now on, and adds a dashboard button to the toolbar.', type: 'bool' },
  { group: 'Claude', key: 'headroomPath', label: 'Headroom executable', desc: 'Leave empty to find it automatically (PATH, ~/headroom-env, ~/.local/bin).', type: 'text' },
  { group: 'Local AI', key: 'aiComplete', label: 'Suggest code as you type', desc: 'Grey suggestions from a model running on this machine with Ollama. Tab accepts, Esc dismisses. Nothing leaves your computer.', type: 'bool' },
  { group: 'Local AI', key: 'aiModel', label: 'Model for suggestions', desc: 'An Ollama model that can fill in the middle of code, such as qwen2.5-coder:1.5b or qwen2.5-coder:3b.', type: 'text' },
  { group: 'Local AI', key: 'aiAssist', label: 'Commit messages, explanations and edits', desc: 'Adds "Write commit message" to the Git window, "Explain with Local AI" to problems, build output and failed tests, and "Edit Selection with Local AI" to the editor.', type: 'bool' },
  { group: 'Local AI', key: 'aiChatModel', label: 'Model for these actions', desc: 'An Ollama model that follows instructions, such as qwen2.5-coder:3b (answers in a few seconds). Models that reason first, such as qwen3:4b, also work and can be more accurate, but take around 20 seconds.', type: 'text' },
  { group: 'Local AI', key: 'aiUrl', label: 'Ollama address', desc: 'Must be on this machine (localhost or 127.0.0.1).', type: 'text' },
  { group: 'Git', key: 'gitGutter', label: 'Show changes in the editor gutter', type: 'bool' },
  { group: 'Git', key: 'gitColors', label: 'Colour changed files in the explorer', type: 'bool' },
  { group: 'General', key: 'startup', label: 'On startup', type: 'select', options: [['welcome', 'Show the start screen'], ['last', 'Reopen the last project']] },
  { group: 'Updates', key: 'checkUpdates', label: 'Check for updates', desc: 'Asks GitHub for the newest Forge release a few seconds after launch, and shows it in the status bar when there is one.', type: 'bool' }
]

export const TERM_FONT = "'JetBrains Mono', Menlo, Consolas, monospace"

export function sanitize(raw: any): Partial<Settings> {
  const o: any = {}
  if (!raw || typeof raw !== 'object') return o
  if (typeof raw.theme === 'string' && THEMES.some((t) => t.id === raw.theme)) o.theme = raw.theme
  if (raw.accent === '' || (typeof raw.accent === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accent))) o.accent = raw.accent
  // Legacy values: lineNumbers and autoSave used to be booleans.
  if (typeof raw.lineNumbers === 'boolean') raw = { ...raw, lineNumbers: raw.lineNumbers ? 'on' : 'off' }
  if (typeof raw.autoSave === 'boolean') raw = { ...raw, autoSave: raw.autoSave ? 'focus' : 'off' }
  if (typeof raw.fontFamily === 'string' && raw.fontFamily.trim().length > 0 && raw.fontFamily.length < 300) o.fontFamily = raw.fontFamily.trim()
  for (const f of SCHEMA) {
    const v = raw[f.key]
    if (f.key === 'fontFamily' || v === undefined) continue
    if (f.key === 'headroomPath') { if (typeof v === 'string' && v.length < 1000) o[f.key] = v.trim(); continue }
    if (f.key === 'aiModel' || f.key === 'aiChatModel') { if (typeof v === 'string' && /^[\w.:\/-]{0,200}$/.test(v.trim())) o[f.key] = v.trim(); continue }
    // The page may only connect to this machine (see the Content-Security-Policy in index.html).
    if (f.key === 'aiUrl') { if (typeof v === 'string' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/?$/.test(v.trim())) o[f.key] = v.trim().replace(/\/$/, ''); continue }
    if (f.type === 'bool' && typeof v === 'boolean') o[f.key] = v
    else if ((f.type === 'number' || f.type === 'range') && Number.isFinite(v)) o[f.key] = Math.min(f.max, Math.max(f.min, f.step && f.step < 1 ? Math.round(v / f.step) * f.step : Math.round(v)))
    else if (f.type === 'select' && f.options.some(([val]) => val === v)) o[f.key] = v
  }
  return o
}

let formatHook: (() => void) | null = null
export const onSettingsApplied = (cb: () => void) => { formatHook = cb }

export function applySettings(editor: monaco.editor.IStandaloneCodeEditor, extra?: (s: Settings) => void): void {
  const t = applyTheme(settings.theme, settings.accent, settings.windowOpacity / 100)
  document.documentElement.dataset.ui = settings.uiStyle
  editor.updateOptions({
    fontFamily: settings.fontFamily, fontSize: settings.fontSize, lineHeight: Math.round(settings.fontSize * settings.lineHeight),
    fontLigatures: settings.fontLigatures, wordWrap: settings.wordWrap ? 'on' : 'off', minimap: { enabled: settings.minimap },
    lineNumbers: settings.lineNumbers, renderWhitespace: settings.renderWhitespace,
    bracketPairColorization: { enabled: settings.bracketPairs }, guides: { indentation: settings.indentGuides, bracketPairs: settings.bracketPairs },
    folding: settings.folding, stickyScroll: { enabled: settings.stickyScroll }, cursorStyle: settings.cursorStyle,
    cursorBlinking: settings.cursorBlinking, smoothScrolling: settings.smoothScrolling, mouseWheelZoom: settings.mouseWheelZoom,
    'semanticHighlighting.enabled': settings.semanticColors, inlayHints: { enabled: settings.inlayHints ? 'on' : 'off' }, codeLens: settings.codeLens
  })
  monaco.editor.getModels().forEach((m) => m.updateOptions({ tabSize: settings.tabSize, insertSpaces: insertSpacesFor(m.getLanguageId(), settings.insertSpaces) }))
  extra?.(settings)
  formatHook?.()
  void t
}
export const currentTermTheme = () => termTheme(themeById(settings.theme), settings.windowOpacity < 100)
