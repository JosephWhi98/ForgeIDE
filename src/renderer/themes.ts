// Colour themes: each one drives the UI chrome (CSS variables), the Monaco editor and the terminal.
import * as monaco from 'monaco-editor'

export type Theme = {
  id: string; name: string; type: 'dark' | 'light'
  ui: { window: string; card: string; tab: string; hover: string; sel: string; border: string; fg: string; dim: string; accent: string; green: string; red: string; amber: string }
  ed: { comment: string; keyword: string; string: string; number: string; type: string; selection: string; lineHl: string; lineNo: string }
}

export const THEMES: Theme[] = [
  { id: 'dark', name: 'Forge Dark', type: 'dark',
    ui: { window: '#17181b', card: '#1f2023', tab: '#1b1c1f', hover: '#2a2b2f', sel: '#34363b', border: '#2e3035', fg: '#dfe1e5', dim: '#9da0a8', accent: '#3574f0', green: '#5fb865', red: '#f26b6b', amber: '#e0b04f' },
    ed: { comment: '7c9a5f', keyword: 'b38cf4', string: 'e5b567', number: 'f280b8', type: '7fd3c0', selection: '#2f4a85', lineHl: '#25272b', lineNo: '#575a63' } },
  // Palettes of the themes Omarchy ships with (Matte Black is an approximation).
  { id: 'tokyo-night', name: 'Tokyo Night', type: 'dark',
    ui: { window: '#16161e', card: '#1a1b26', tab: '#1f2335', hover: '#24283b', sel: '#2f3549', border: '#33384f', fg: '#c0caf5', dim: '#7a84ad', accent: '#7aa2f7', green: '#9ece6a', red: '#f7768e', amber: '#e0af68' },
    ed: { comment: '565f89', keyword: 'bb9af7', string: '9ece6a', number: 'ff9e64', type: '2ac3de', selection: '#283457', lineHl: '#1f2335', lineNo: '#3b4261' } },
  { id: 'catppuccin', name: 'Catppuccin', type: 'dark',
    ui: { window: '#181825', card: '#1e1e2e', tab: '#232336', hover: '#313244', sel: '#45475a', border: '#3a3c50', fg: '#cdd6f4', dim: '#a6adc8', accent: '#89b4fa', green: '#a6e3a1', red: '#f38ba8', amber: '#f9e2af' },
    ed: { comment: '6c7086', keyword: 'cba6f7', string: 'a6e3a1', number: 'fab387', type: '94e2d5', selection: '#45475a', lineHl: '#262637', lineNo: '#585b70' } },
  { id: 'catppuccin-latte', name: 'Catppuccin Latte', type: 'light',
    ui: { window: '#e6e9ef', card: '#eff1f5', tab: '#e6e9ef', hover: '#dce0e8', sel: '#ccd0da', border: '#ccd0da', fg: '#4c4f69', dim: '#6c6f85', accent: '#1e66f5', green: '#40a02b', red: '#d20f39', amber: '#df8e1d' },
    ed: { comment: '9ca0b0', keyword: '8839ef', string: '40a02b', number: 'fe640b', type: '179299', selection: '#ccd0da', lineHl: '#e6e9ef', lineNo: '#9ca0b0' } },
  { id: 'gruvbox', name: 'Gruvbox', type: 'dark',
    ui: { window: '#1d2021', card: '#282828', tab: '#32302f', hover: '#3c3836', sel: '#504945', border: '#45403d', fg: '#ebdbb2', dim: '#a89984', accent: '#fabd2f', green: '#b8bb26', red: '#fb4934', amber: '#fe8019' },
    ed: { comment: '928374', keyword: 'fb4934', string: 'b8bb26', number: 'd3869b', type: '8ec07c', selection: '#504945', lineHl: '#32302f', lineNo: '#7c6f64' } },
  { id: 'everforest', name: 'Everforest', type: 'dark',
    ui: { window: '#232a2e', card: '#2d353b', tab: '#343f44', hover: '#3d484d', sel: '#475258', border: '#414b50', fg: '#d3c6aa', dim: '#859289', accent: '#a7c080', green: '#a7c080', red: '#e67e80', amber: '#dbbc7f' },
    ed: { comment: '7a8478', keyword: 'e67e80', string: 'a7c080', number: 'd699b6', type: '7fbbb3', selection: '#475258', lineHl: '#343f44', lineNo: '#5d6b66' } },
  { id: 'kanagawa', name: 'Kanagawa', type: 'dark',
    ui: { window: '#16161d', card: '#1f1f28', tab: '#2a2a37', hover: '#2a2a37', sel: '#363646', border: '#363646', fg: '#dcd7ba', dim: '#9a9785', accent: '#7e9cd8', green: '#98bb6c', red: '#e46876', amber: '#e6c384' },
    ed: { comment: '727169', keyword: '957fb8', string: '98bb6c', number: 'd27e99', type: '7aa89f', selection: '#223249', lineHl: '#2a2a37', lineNo: '#54546d' } },
  { id: 'rose-pine', name: 'Rosé Pine', type: 'light',
    ui: { window: '#f2e9e1', card: '#faf4ed', tab: '#f4ede8', hover: '#f2e9e1', sel: '#dfdad9', border: '#dfdad9', fg: '#575279', dim: '#797593', accent: '#286983', green: '#56949f', red: '#b4637a', amber: '#ea9d34' },
    ed: { comment: '9893a5', keyword: '286983', string: 'ea9d34', number: 'd7827e', type: '56949f', selection: '#dfdad9', lineHl: '#f4ede8', lineNo: '#9893a5' } },
  { id: 'matte-black', name: 'Matte Black', type: 'dark',
    ui: { window: '#0c0c0c', card: '#121212', tab: '#191919', hover: '#1f1f1f', sel: '#2b2b2b', border: '#333333', fg: '#bebebe', dim: '#8a8a8d', accent: '#e68e0d', green: '#8a9a7b', red: '#d35f5f', amber: '#ffc107' },
    ed: { comment: '5f5f5f', keyword: 'e68e0d', string: '8a9a7b', number: 'd35f5f', type: 'b0a070', selection: '#333333', lineHl: '#191919', lineNo: '#4a4a4a' } },
  { id: 'light', name: 'Forge Light', type: 'light',
    ui: { window: '#e9ebef', card: '#ffffff', tab: '#eef0f4', hover: '#eceef2', sel: '#dce6fb', border: '#d8dbe0', fg: '#1f2328', dim: '#6a6f78', accent: '#3574f0', green: '#2e9d4a', red: '#d6403f', amber: '#b57a10' },
    ed: { comment: '6a8a4a', keyword: '7a3fd1', string: 'a35a00', number: 'c2185b', type: '117a6a', selection: '#cfe0ff', lineHl: '#f4f6fa', lineNo: '#a0a4ad' } },
  { id: 'midnight', name: 'Midnight', type: 'dark',
    ui: { window: '#0b0f1a', card: '#10162a', tab: '#0d1324', hover: '#192040', sel: '#222c57', border: '#1d2547', fg: '#d6def5', dim: '#8793b8', accent: '#5b8cff', green: '#5fd59a', red: '#ff6b81', amber: '#f5c76b' },
    ed: { comment: '5c6a9a', keyword: '82aaff', string: 'c3e88d', number: 'f78c6c', type: '89ddff', selection: '#26356b', lineHl: '#141b34', lineNo: '#4a557f' } },
  { id: 'dracula', name: 'Dracula', type: 'dark',
    ui: { window: '#21222c', card: '#282a36', tab: '#232530', hover: '#343746', sel: '#44475a', border: '#3a3d4d', fg: '#f8f8f2', dim: '#9aa0bd', accent: '#bd93f9', green: '#50fa7b', red: '#ff5555', amber: '#f1fa8c' },
    ed: { comment: '6272a4', keyword: 'ff79c6', string: 'f1fa8c', number: 'bd93f9', type: '8be9fd', selection: '#44475a', lineHl: '#2f3140', lineNo: '#5a5f7a' } },
  { id: 'nord', name: 'Nord', type: 'dark',
    ui: { window: '#2b303b', card: '#2e3440', tab: '#2a303b', hover: '#3b4252', sel: '#434c5e', border: '#3b4252', fg: '#e5e9f0', dim: '#98a2b8', accent: '#88c0d0', green: '#a3be8c', red: '#bf616a', amber: '#ebcb8b' },
    ed: { comment: '616e88', keyword: '81a1c1', string: 'a3be8c', number: 'b48ead', type: '8fbcbb', selection: '#434c5e', lineHl: '#333a47', lineNo: '#5b6577' } },
  { id: 'monokai', name: 'Monokai', type: 'dark',
    ui: { window: '#1e1f1c', card: '#272822', tab: '#222320', hover: '#33342d', sel: '#49483e', border: '#3a3b33', fg: '#f8f8f2', dim: '#a6a68f', accent: '#a6e22e', green: '#a6e22e', red: '#f92672', amber: '#e6db74' },
    ed: { comment: '75715e', keyword: 'f92672', string: 'e6db74', number: 'ae81ff', type: '66d9ef', selection: '#49483e', lineHl: '#2f302a', lineNo: '#75715e' } },
  { id: 'solarized-dark', name: 'Solarized Dark', type: 'dark',
    ui: { window: '#00212b', card: '#002b36', tab: '#00252f', hover: '#073642', sel: '#0d4452', border: '#0d3b47', fg: '#93a1a1', dim: '#6c8288', accent: '#268bd2', green: '#859900', red: '#dc322f', amber: '#b58900' },
    ed: { comment: '586e75', keyword: '859900', string: '2aa198', number: 'd33682', type: 'b58900', selection: '#0d4452', lineHl: '#073642', lineNo: '#586e75' } },
  { id: 'solarized-light', name: 'Solarized Light', type: 'light',
    ui: { window: '#eee8d5', card: '#fdf6e3', tab: '#f5eedb', hover: '#eee8d5', sel: '#e0dac4', border: '#ddd6c1', fg: '#586e75', dim: '#93a1a1', accent: '#268bd2', green: '#859900', red: '#dc322f', amber: '#b58900' },
    ed: { comment: '93a1a1', keyword: '859900', string: '2aa198', number: 'd33682', type: 'b58900', selection: '#e0dac4', lineHl: '#f2ecd8', lineNo: '#93a1a1' } },
  // Warm umber, cream and lamplight amber with sage strings: sampled from an oil-painting desktop palette.
  { id: 'phaedo', name: 'Phaedo', type: 'dark',
    ui: { window: '#181611', card: '#1e1b16', tab: '#1b1914', hover: '#2a2620', sel: '#3a342b', border: '#322d25', fg: '#dcd5c4', dim: '#8c867b', accent: '#d9a55b', green: '#8fa889', red: '#c4706a', amber: '#e0b36a' },
    ed: { comment: 'c49d6e', keyword: 'bcb2b6', string: '92a899', number: 'd4935e', type: 'e3b56c', selection: '#3b4245', lineHl: '#25221c', lineNo: '#6f6a60' } },
  // Northern lights over a dark sea: blue-green blacks, an aurora-green accent, violet keywords and ice-cyan types.
  { id: 'aurora', name: 'Aurora', type: 'dark',
    ui: { window: '#0c1317', card: '#111a1f', tab: '#0e161a', hover: '#1b282f', sel: '#243740', border: '#1f2e35', fg: '#d5e2e1', dim: '#8299a0', accent: '#2fb58a', green: '#7fd68a', red: '#ef7a85', amber: '#e6c275' },
    ed: { comment: '63808a', keyword: 'b79cf5', string: 'a3dc8f', number: 'f2a272', type: '62cfdb', selection: '#1e444d', lineHl: '#172228', lineNo: '#465c63' } }
]
export const ACCENTS = ['#3574f0', '#7c5cff', '#d6409f', '#e5484d', '#f08c3a', '#e0b04f', '#30a46c', '#12a5b4']

export const themeById = (id: string): Theme => THEMES.find((t) => t.id === id) ?? THEMES[0]
const monacoId = (t: Theme) => 'ide-' + t.id

// `clear`: a variant with no editor background, for a see-through window (the panel behind the editor paints it instead).
function defineMonacoTheme(t: Theme, clear: boolean): void {
  const light = t.type === 'light'
  monaco.editor.defineTheme(monacoId(t) + (clear ? '-clear' : ''), {
    base: light ? 'vs' : 'vs-dark', inherit: true,
    rules: [
      { token: 'comment', foreground: t.ed.comment, fontStyle: 'italic' }, { token: 'keyword', foreground: t.ed.keyword },
      { token: 'string', foreground: t.ed.string }, { token: 'number', foreground: t.ed.number },
      { token: 'type', foreground: t.ed.type }, { token: 'type.identifier', foreground: t.ed.type },
      { token: 'tag', foreground: t.ed.keyword }, { token: 'attribute.name', foreground: t.ed.string },
      // Semantic tokens from the language server (names follow the LSP standard, plus the ones csharp-ls and clangd use).
      ...['class', 'struct', 'interface', 'enum', 'typeParameter', 'concept'].map((token) => ({ token, foreground: t.ed.type })),
      ...['method', 'function', 'member'].map((token) => ({ token, foreground: t.ui.accent.slice(1) })),
      ...['enumMember', 'enumConstant', 'constant', 'macro'].map((token) => ({ token, foreground: t.ed.number })),
      { token: 'parameter', fontStyle: 'italic' }, { token: 'namespace', foreground: t.ui.dim.slice(1) },
      { token: 'event', foreground: t.ui.amber.slice(1) }, { token: 'stringEscapeCharacter', foreground: t.ed.number },
      // Extra token types rust-analyzer and typescript-language-server send.
      ...['builtinType', 'typeAlias', 'selfTypeKeyword', 'trait'].map((token) => ({ token, foreground: t.ed.type })),
      ...['selfKeyword', 'lifetime', 'boolean', 'builtinAttribute'].map((token) => ({ token, foreground: t.ed.keyword })),
      { token: 'decorator', foreground: t.ui.amber.slice(1) }
    ],
    colors: {
      'editor.background': t.ui.card, 'editor.foreground': t.ui.fg, 'editorGutter.background': t.ui.card,
      'editor.lineHighlightBackground': t.ed.lineHl, 'editor.selectionBackground': t.ed.selection,
      'editor.inactiveSelectionBackground': t.ed.selection + '99', 'editorCursor.foreground': t.ui.fg,
      'editorLineNumber.foreground': t.ed.lineNo, 'editorLineNumber.activeForeground': t.ui.dim,
      'editorWidget.background': t.ui.hover, 'editorWidget.border': t.ui.border,
      'editorSuggestWidget.background': t.ui.hover, 'editorSuggestWidget.border': t.ui.border, 'editorSuggestWidget.selectedBackground': t.ui.sel,
      'editorHoverWidget.background': t.ui.hover, 'editorHoverWidget.border': t.ui.border,
      'menu.background': t.ui.hover, 'menu.foreground': t.ui.fg, 'menu.selectionBackground': t.ui.sel, 'menu.selectionForeground': t.ui.fg,
      'menu.separatorBackground': t.ui.border, 'menu.border': t.ui.border,
      'editorIndentGuide.background1': t.ui.border, 'editorIndentGuide.activeBackground1': t.ui.dim + '88',
      ...(clear ? {
        'editor.background': '#00000000', 'editorGutter.background': '#00000000', 'editor.lineHighlightBackground': t.ed.lineHl + '99',
        'editorStickyScroll.background': t.ui.card, 'minimap.background': t.ui.card + '00',
        // Without its own colour the overview ruler falls back to the token colour map's background, which has no alpha (black).
        'editorOverviewRuler.background': '#00000000'
      } : {})
    }
  })
}
for (const t of THEMES) defineMonacoTheme(t, false)
const clearDefined = new Set<string>()

export function termTheme(t: Theme, clear = false): { background: string; foreground: string; cursor: string; selectionBackground: string } {
  return { background: clear ? '#00000000' : t.ui.card, foreground: t.ui.fg, cursor: t.ui.fg, selectionBackground: t.ed.selection }
}

const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16)
  return a >= 1 ? hex : `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${+a.toFixed(3)})`
}

// Applies chrome colours + editor theme. `accent` overrides the theme's accent when it is a valid colour.
// `opacity` (0.3–1) is how opaque the panels look over the desktop. Panels sit on the window background, so each
// layer gets 1 - sqrt(1 - opacity): stacked, the panels come out at exactly `opacity` and the gaps between them clearer.
// Menus and dialogs use the --solid-* colours so they stay readable.
export function applyTheme(id: string, accent: string, opacity = 1): Theme {
  const t = themeById(id)
  const r = document.documentElement
  const set = (k: string, v: string) => r.style.setProperty(k, v)
  const a = opacity >= 1 ? 1 : 1 - Math.sqrt(1 - Math.max(0, opacity))
  set('--bg-window', rgba(t.ui.window, a)); set('--bg-card', rgba(t.ui.card, a)); set('--bg-tab', rgba(t.ui.tab, a))
  set('--bg-hover', rgba(t.ui.hover, a)); set('--bg-sel', rgba(t.ui.sel, a))
  set('--solid-window', t.ui.window); set('--solid-card', t.ui.card); set('--solid-hover', t.ui.hover)
  set('--border', t.ui.border); set('--fg', t.ui.fg); set('--dim', t.ui.dim)
  set('--accent', /^#[0-9a-f]{6}$/i.test(accent) ? accent : t.ui.accent)
  set('--green', t.ui.green); set('--red', t.ui.red); set('--amber', t.ui.amber)
  r.dataset.theme = t.type
  r.dataset.clear = String(a < 1)
  r.style.colorScheme = t.type
  if (a < 1 && !clearDefined.has(t.id)) { defineMonacoTheme(t, true); clearDefined.add(t.id) }
  monaco.editor.setTheme(monacoId(t) + (a < 1 ? '-clear' : ''))
  return t
}
