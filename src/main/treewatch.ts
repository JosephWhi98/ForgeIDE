// Project-wide watching of source and project files, so language servers hear about edits made outside the
// editor (Claude in the terminal, Unity, git). Without this a server keeps its startup copy of every unopened
// file and reports "does not exist in the current context" for code that does exist.
// Changes are classified against the set of files seen so far: new path -> created (1), known -> changed (2),
// known and gone -> deleted (3). Mirrors src-tauri/src/treewatch.rs.
import { ipcMain } from 'electron'
import { watch, FSWatcher, readdirSync, statSync } from 'fs'
import { extname, join, sep } from 'path'

const EXTS = new Set(['.cs', '.csproj', '.sln', '.slnx', '.props', '.targets', '.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx'])
const SKIP = new Set(['.git', 'node_modules', 'obj', 'bin', 'Library', 'Temp', 'Logs', '.vs', '.idea'])

const tracked = (p: string): boolean => EXTS.has(extname(p).toLowerCase())
function scan(dir: string, out: Set<string>): void {
  let list
  try { list = readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of list) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP.has(e.name)) scan(p, out) }
    else if (e.isFile() && tracked(p)) out.add(p)
  }
}
const kind = (p: string): 'dir' | 'file' | null => {
  try { const s = statSync(p); return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null } catch { return null }
}

export function registerTreeWatch(send: (channel: string, ...args: unknown[]) => void): () => void {
  let watcher: FSWatcher | null = null
  let timer: NodeJS.Timeout | undefined
  const stop = (): void => { watcher?.close(); watcher = null; clearTimeout(timer) }
  ipcMain.on('fs:watchTree', (_e, root: string) => {
    stop()
    if (!root) return
    const known = new Set<string>()
    scan(root, known)
    const pending = new Set<string>()
    const flush = (): void => {
      const changes = new Map<string, number>()
      for (const p of pending) {
        const k = kind(p)
        if (k === 'dir') {
          const found = new Set<string>(); scan(p, found)
          for (const f of found) if (!known.has(f)) { known.add(f); changes.set(f, 1) }
        } else if (k === 'file') {
          if (tracked(p) && !changes.has(p)) { changes.set(p, known.has(p) ? 2 : 1); known.add(p) }
        } else {
          for (const g of [...known]) if (g === p || g.startsWith(p + sep)) { known.delete(g); changes.set(g, 3) }
        }
      }
      pending.clear()
      if (changes.size) send('fs:treeChanged', [...changes].map(([path, type]) => ({ path, type })))
    }
    try {
      const w = watch(root, { recursive: true }, (_ev, name) => {
        if (!name || w !== watcher) return
        if (name.split(/[\\/]/).some((c) => SKIP.has(c))) return
        pending.add(join(root, name))
        clearTimeout(timer); timer = setTimeout(flush, 200)
      })
      watcher = w
    } catch { /* folder gone or recursive watching unsupported */ }
  })
  return stop
}
