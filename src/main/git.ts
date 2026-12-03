import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import { join, relative, isAbsolute } from 'path'
import { ipcMain, shell } from 'electron'

// Thin wrapper over the git CLI. Never prompts for credentials (a hung prompt would freeze the UI).
type Res = { ok: boolean; out: string; err: string }
function git(cwd: string, args: string[], timeout = 30000): Promise<Res> {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.quotepath=false', ...args], {
      cwd, timeout, maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
    }, (err, stdout, stderr) => resolve({ ok: !err, out: stdout?.toString() ?? '', err: (stderr?.toString() || (err as Error | null)?.message || '').trim() }))
  })
}

export type GitFile = { path: string; abs: string; x: string; y: string; orig?: string }
export type GitStatus = { isRepo: boolean; top?: string; branch?: string; upstream?: string; ahead: number; behind: number; files: GitFile[]; detached?: boolean }

async function status(root: string): Promise<GitStatus> {
  const top = await git(root, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return { isRepo: false, ahead: 0, behind: 0, files: [] }
  const topDir = top.out.trim()
  const st = await git(root, ['status', '--porcelain=v1', '-b', '-z', '-uall'])
  const res: GitStatus = { isRepo: true, top: topDir, ahead: 0, behind: 0, files: [] }
  if (!st.ok) return res
  const parts = st.out.split('\0')
  const head = parts.shift() ?? ''
  const m = /^## (?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(head)
  if (m) {
    res.branch = m[1]; res.upstream = m[2]
    if (/^HEAD \(no branch\)/.test(m[1])) { res.detached = true; res.branch = (await git(root, ['rev-parse', '--short', 'HEAD'])).out.trim() || 'HEAD' }
    const a = /ahead (\d+)/.exec(m[3] ?? ''), b = /behind (\d+)/.exec(m[3] ?? '')
    res.ahead = a ? Number(a[1]) : 0; res.behind = b ? Number(b[1]) : 0
  }
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    const x = e[0], y = e[1], path = e.slice(3)
    const f: GitFile = { path, abs: join(topDir, path), x, y }
    if (x === 'R' || x === 'C') f.orig = parts[++i]
    res.files.push(f)
  }
  return res
}

// Changed line ranges of a file against HEAD, for the editor gutter.
type Hunk = { start: number; end: number; kind: 'add' | 'mod' | 'del' }
async function diffLines(file: string): Promise<Hunk[]> {
  const dir = join(file, '..')
  const d = await git(dir, ['diff', '-U0', '--no-color', 'HEAD', '--', file])
  if (!d.ok) {
    // No HEAD yet, or untracked: treat an untracked file as entirely added.
    const tracked = await git(dir, ['ls-files', '--error-unmatch', '--', file])
    if (tracked.ok) return []
    try { const n = (await fs.readFile(file, 'utf8')).split('\n').length; return n ? [{ start: 1, end: n, kind: 'add' }] : [] } catch { return [] }
  }
  if (!d.out) {
    const tracked = await git(dir, ['ls-files', '--error-unmatch', '--', file])
    if (tracked.ok) return []
    try { const n = (await fs.readFile(file, 'utf8')).split('\n').length; return [{ start: 1, end: n, kind: 'add' }] } catch { return [] }
  }
  const out: Hunk[] = []
  for (const m of d.out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldN = m[2] === undefined ? 1 : Number(m[2]), start = Number(m[3]), n = m[4] === undefined ? 1 : Number(m[4])
    if (n === 0) out.push({ start: Math.max(1, start), end: Math.max(1, start), kind: 'del' })
    else out.push({ start, end: start + n - 1, kind: oldN === 0 ? 'add' : 'mod' })
  }
  return out
}

const rel = (top: string, p: string) => (isAbsolute(p) ? relative(top, p) : p).split('\\').join('/')

export function registerGit(): void {
  ipcMain.handle('git:status', (_e, root: string) => status(root))
  ipcMain.handle('git:diffLines', (_e, file: string) => diffLines(file))
  ipcMain.handle('git:show', async (_e, top: string, path: string) => {
    const r = await git(top, ['show', `HEAD:${rel(top, path)}`])
    return r.ok ? r.out : ''
  })
  // What a commit would contain: summary and patch of the staged changes (for "Write commit message").
  ipcMain.handle('git:diffStaged', async (_e, top: string) => {
    const stat = await git(top, ['diff', '--cached', '--no-color', '--stat=100'])
    const diff = await git(top, ['diff', '--cached', '--no-color', '--no-ext-diff', '-U2'])
    return { stat: stat.out.slice(0, 4000), diff: diff.out.slice(0, 400000) }
  })
  ipcMain.handle('git:stage', (_e, top: string, paths: string[]) => git(top, ['add', '--', ...paths.map((p) => rel(top, p))]))
  ipcMain.handle('git:unstage', (_e, top: string, paths: string[]) => git(top, ['reset', '-q', '--', ...paths.map((p) => rel(top, p))]))
  ipcMain.handle('git:discard', async (_e, top: string, items: { path: string; untracked: boolean }[]) => {
    for (const it of items) {
      if (it.untracked) { try { await shell.trashItem(join(top, it.path)) } catch (e) { return { ok: false, out: '', err: (e as Error).message } } }
      else { const r = await git(top, ['checkout', '--', it.path]); if (!r.ok) return r }
    }
    return { ok: true, out: '', err: '' }
  })
  ipcMain.handle('git:commit', (_e, top: string, message: string, amend: boolean) =>
    git(top, ['commit', ...(amend ? ['--amend'] : []), '-m', message], 60000))
  ipcMain.handle('git:branches', async (_e, top: string) => {
    const r = await git(top, ['branch', '-a', '--format=%(refname:short)\t%(HEAD)\t%(refname)'])
    return r.out.split('\n').filter(Boolean).map((l) => {
      const [name, head, ref] = l.split('\t')
      return { name, current: head === '*', remote: ref.startsWith('refs/remotes/') }
    }).filter((b) => !/\/HEAD$/.test(b.name))
  })
  ipcMain.handle('git:checkout', (_e, top: string, name: string, create: boolean) => git(top, create ? ['checkout', '-b', name] : ['checkout', name]))
  ipcMain.handle('git:fetch', (_e, top: string) => git(top, ['fetch', '--prune'], 120000))
  ipcMain.handle('git:pull', (_e, top: string) => git(top, ['pull'], 120000))
  ipcMain.handle('git:push', async (_e, top: string) => {
    const r = await git(top, ['push'], 120000)
    if (!r.ok && /no upstream branch/i.test(r.err)) return git(top, ['push', '-u', 'origin', 'HEAD'], 120000)
    return r
  })
  ipcMain.handle('git:log', async (_e, top: string) => {
    const r = await git(top, ['log', '-n', '40', '--pretty=format:%h%x1f%an%x1f%ar%x1f%s'])
    return r.out.split('\n').filter(Boolean).map((l) => { const [hash, author, when, subject] = l.split('\x1f'); return { hash, author, when, subject } })
  })
  ipcMain.handle('git:init', (_e, dir: string) => git(dir, ['init']))
  ipcMain.handle('git:clone', (_e, url: string, parent: string) => git(parent, ['clone', '--', url], 600000))
}
