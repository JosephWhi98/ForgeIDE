import { ipcMain } from 'electron'
import { promises as fs } from 'fs'
import { join, relative } from 'path'

const SKIP_DIRS = new Set(['.git', 'node_modules', 'bin', 'obj', 'out', 'dist', '.vs', '.idea', '.vscode', 'Pods'])
const MAX_RESULTS = 2000
const MAX_FILE = 1024 * 1024
let current = 0

export type Hit = { path: string; rel: string; line: number; col: number; text: string }

export function registerSearch(): void {
  ipcMain.handle('search:run', async (_e, root: string, query: string, opts: { caseSensitive: boolean; regex: boolean }) => {
    const token = ++current // a newer search cancels this one
    const hits: Hit[] = []
    let files = 0
    let re: RegExp
    try {
      const src = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      re = new RegExp(src, opts.caseSensitive ? 'g' : 'gi')
    } catch (e) {
      return { error: (e as Error).message, hits: [], truncated: false, files: 0 }
    }
    if (!query) return { hits: [], truncated: false, files: 0 }
    const stack = [root]
    while (stack.length && token === current && hits.length < MAX_RESULTS) {
      const dir = stack.pop()!
      let entries
      try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        const full = join(dir, e.name)
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) stack.push(full); continue }
        if (!e.isFile()) continue
        try {
          const st = await fs.stat(full)
          if (st.size > MAX_FILE) continue
          const buf = await fs.readFile(full)
          if (buf.subarray(0, 8000).includes(0)) continue // binary
          files++
          const lines = buf.toString('utf8').split(/\r?\n/)
          for (let i = 0; i < lines.length && hits.length < MAX_RESULTS; i++) {
            re.lastIndex = 0
            const m = re.exec(lines[i])
            if (m) hits.push({ path: full, rel: relative(root, full), line: i + 1, col: m.index + 1, text: lines[i].trim().slice(0, 200) })
          }
        } catch { /* unreadable */ }
        if (token !== current || hits.length >= MAX_RESULTS) break
      }
    }
    return { hits: token === current ? hits : [], truncated: hits.length >= MAX_RESULTS, files, cancelled: token !== current }
  })
}
