// Paste in a terminal. xterm pastes plain text itself, but only when the web view raises a paste event, and only text:
// - Windows/Linux: Ctrl+V is a control character to a terminal, so xterm sent ^V and nothing was pasted. Ctrl+V,
//   Ctrl+Shift+V and Shift+Insert are left to the web view here, which turns them into a paste (as Windows Terminal does).
// - Copied files and pictures carry no text. They are pasted as file paths (a picture is saved to a temp file first),
//   which is how Claude takes an image or any other file in a terminal.
import type { Terminal } from '@xterm/xterm'
import type { Api } from '../preload'

const platform = navigator.platform.toLowerCase()
const isMac = platform.includes('mac'), isWin = platform.includes('win')

function pasteKey(e: KeyboardEvent): boolean {
  if (isMac || e.altKey || e.metaKey) return false // macOS pastes with ⌘V, which never reaches xterm as a key; AltGr is Ctrl+Alt
  if (e.shiftKey && !e.ctrlKey && e.key === 'Insert') return true
  // By letter, or by position on a keyboard layout without a Latin "v" (the web view pastes for both).
  return e.ctrlKey && (e.key.toLowerCase() === 'v' || (e.code === 'KeyV' && e.key.length === 1 && e.key > '\x7f'))
}
// A path as a shell (and Claude) reads it back as one word: quoted on Windows, backslash-escaped elsewhere.
const quote = (p: string) => (isWin ? (/[\s&()^;,=']/.test(p) ? `"${p}"` : p) : p.replace(/[\s'"\\$`!&*()[\]{}|;<>?#~]/g, '\\$&'))

export function enableTermPaste(term: Terminal, host: HTMLElement, api: Api): void {
  term.attachCustomKeyEventHandler((e) => !pasteKey(e))
  // Capture phase, on an ancestor: runs before xterm's own paste handler and can take the paste over.
  host.addEventListener('paste', (e) => {
    const data = e.clipboardData
    if (!data || !api.clipPaths || !Array.from(data.types).includes('Files')) return // text only: xterm pastes it
    e.preventDefault(); e.stopPropagation()
    // Text and a picture together (cells copied from a spreadsheet): the text wins, unless real files were copied.
    const text = data.getData('text/plain')
    void api.clipPaths(!!text).catch(() => [] as string[]).then((paths) => {
      const out = paths.length ? paths.map(quote).join(' ') : text
      if (out) term.paste(out)
    })
  }, true)
}
