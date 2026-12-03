// Several Forge windows at once (Electron build): each window is its own process. They find each other through
// <userData>/instances: <pid>.json says which project that window has open, and <pid>.inbox takes
// requests from the others (one JSON object per line: {"open": path} or {"focus": true}).
// The Tauri build keeps all its windows in one process instead (src-tauri/src/windows.rs).
import { app } from 'electron'
import { spawn } from 'child_process'
import { join, relative, isAbsolute } from 'path'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'

const dir = (): string => join(app.getPath('userData'), 'instances')
const me = process.pid
export const real = (p: string): string => { try { return realpathSync(p) } catch { return p } }
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }
const inside = (root: string, p: string): boolean => { const r = relative(root, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)) }

/** The other running windows. Entries left behind by a crash are removed. */
export function others(): { pid: number; root: string }[] {
  const out: { pid: number; root: string }[] = []
  let names: string[] = []
  try { names = readdirSync(dir()) } catch { return out }
  for (const n of names) {
    const m = /^(\d+)\.json$/.exec(n)
    if (!m || Number(m[1]) === me) continue
    const pid = Number(m[1])
    if (!alive(pid)) { rmSync(join(dir(), n), { force: true }); rmSync(join(dir(), `${pid}.inbox`), { force: true }); continue }
    let root = ''
    try { root = JSON.parse(readFileSync(join(dir(), n), 'utf8')).root ?? '' } catch { /* being written */ }
    out.push({ pid, root })
  }
  return out
}

/** Records which project this window has open (null: start screen). */
export function setRoot(root: string | null): void {
  try {
    mkdirSync(dir(), { recursive: true })
    const file = join(dir(), `${me}.json`)
    writeFileSync(file + '.tmp', JSON.stringify({ pid: me, root: root ? real(root) : null }))
    renameSync(file + '.tmp', file)
  } catch { /* profile not writable */ }
}

/** The other window whose project is `path` or contains it (the deepest one wins). */
export function owner(path: string): number | undefined {
  const p = real(path)
  return others().filter((o) => o.root && inside(o.root, p)).sort((a, b) => b.root.length - a.root.length)[0]?.pid
}

export function send(pid: number, msg: { open: string } | { focus: true }): void {
  try { appendFileSync(join(dir(), `${pid}.inbox`), JSON.stringify(msg) + '\n') } catch { /* window gone */ }
}

/** Requests sent to this window since the last call. */
function takeInbox(): any[] {
  const inbox = join(dir(), `${me}.inbox`), taken = join(dir(), `${me}.reading`)
  try { renameSync(inbox, taken) } catch { return [] }
  let text = ''
  try { text = readFileSync(taken, 'utf8') } catch { /* gone */ }
  rmSync(taken, { force: true })
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}
export function listen(onOpen: (path: string) => void, onFocus: () => void): void {
  setInterval(() => { for (const m of takeInbox()) typeof m?.open === 'string' ? onOpen(m.open) : onFocus() }, 300)
}

export function leave(): void {
  for (const ext of ['json', 'inbox']) rmSync(join(dir(), `${me}.${ext}`), { force: true })
}

/** Starts another Forge window, on `path` (folder, solution or file) or on the start screen. */
export function newWindow(path?: string | null): void {
  const args = [...process.argv.slice(1, app.isPackaged ? 1 : 2), ...(path ? [path] : [])]
  const env = { ...process.env }
  delete env.IDE_EVAL; delete env.IDE_SCREENSHOT // dev aids apply to the window they were given to
  spawn(process.execPath, args, { detached: true, stdio: 'ignore', env }).unref()
}
