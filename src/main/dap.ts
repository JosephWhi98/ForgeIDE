import { ChildProcess, execFile, spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { homedir } from 'os'
import { join, dirname, basename, extname, delimiter } from 'path'
import { app, ipcMain } from 'electron'

// Debug Adapter Protocol client plumbing (framing + request/response matching). UI logic lives in the renderer.
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void }

class DapProcess {
  private buf = Buffer.alloc(0)
  private seq = 1
  private pending = new Map<number, Pending>()

  constructor(public readonly id: number, private proc: ChildProcess, private emit: (ch: string, ...a: unknown[]) => void) {
    proc.stdout!.on('data', (d: Buffer) => this.onData(d))
    proc.stderr!.on('data', () => {})
    proc.on('exit', () => {
      for (const p of this.pending.values()) p.reject(new Error('debug adapter exited'))
      this.pending.clear()
      this.emit('dap:exit', this.id)
    })
  }

  private write(msg: object): void {
    if (!this.proc.stdin || this.proc.stdin.destroyed) return
    const body = Buffer.from(JSON.stringify(msg), 'utf8')
    this.proc.stdin.on('error', () => {})
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
    this.proc.stdin.write(body)
  }

  request(command: string, args?: unknown): Promise<any> {
    const seq = this.seq++
    return new Promise((resolve, reject) => {
      this.pending.set(seq, { resolve, reject })
      this.write({ seq, type: 'request', command, arguments: args })
    })
  }
  kill(): void { try { this.proc.kill() } catch { /* already gone */ } }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk])
    for (;;) {
      const h = this.buf.indexOf('\r\n\r\n')
      if (h < 0) return
      const m = /Content-Length: (\d+)/i.exec(this.buf.subarray(0, h).toString('ascii'))
      if (!m) { this.buf = this.buf.subarray(h + 4); continue }
      const len = Number(m[1]), start = h + 4
      if (this.buf.length < start + len) return
      let msg: any
      try { msg = JSON.parse(this.buf.subarray(start, start + len).toString('utf8')) } catch { msg = null }
      this.buf = this.buf.subarray(start + len)
      if (msg) this.handle(msg)
    }
  }

  private handle(msg: any): void {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq)
      if (!p) return
      this.pending.delete(msg.request_seq)
      if (msg.success) p.resolve(msg.body ?? {})
      else p.reject(new Error(msg.message || `${msg.command} failed`))
    } else if (msg.type === 'event') {
      this.emit('dap:event', this.id, msg.event, msg.body ?? {})
    } else if (msg.type === 'request') {
      // Reverse requests (e.g. runInTerminal) are not supported: answer so the adapter doesn't stall.
      this.write({ seq: this.seq++, type: 'response', request_seq: msg.seq, success: false, command: msg.command, message: 'not supported by this client' })
    }
  }
}

type Launch = { command: string; args: string[] }
// Where to look for each adapter: env override -> bundled .tools dir -> PATH.
function lldbCandidates(): Launch[] {
  const out: Launch[] = []
  const env = process.env.IDE_DAP_LLDB
  if (env) { const [command, ...rest] = env.split(' '); out.push({ command, args: rest }) }
  const exe = process.platform === 'win32' ? 'lldb-dap.exe' : 'lldb-dap'
  const dirs = [join(app.getAppPath(), '.tools', 'lldb'), '/opt/homebrew/opt/lldb/bin', '/opt/homebrew/opt/llvm/bin', '/usr/local/opt/lldb/bin', '/usr/local/opt/llvm/bin',
    'C:\\Program Files\\LLVM\\bin']
  for (const d of dirs) if (existsSync(join(d, exe))) out.push({ command: join(d, exe), args: [] })
  out.push({ command: 'lldb-dap', args: [] })
  return out
}
// Unity (Mono) adapter: DotRush's monodbg, a .NET program started with `dotnet monodbg.dll`.
function unityCandidates(): Launch[] {
  const out: Launch[] = []
  const env = process.env.IDE_DAP_UNITY
  if (env) { const [command, ...rest] = env.split(' '); out.push({ command, args: rest }) }
  // Prefer a .NET runtime shipped next to the adapter (.tools/dotnet), so nothing has to be installed; otherwise use the one on PATH.
  const exe = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'
  const bundled = [join(app.getAppPath(), '.tools', 'dotnet', exe), join(app.getPath('userData'), 'tools', 'dotnet', exe)].find((p) => existsSync(p))
  for (const d of [join(app.getAppPath(), '.tools', 'unity-debug'), join(app.getPath('userData'), 'tools', 'unity-debug')])
    if (existsSync(join(d, 'monodbg.dll'))) out.push({ command: bundled ?? 'dotnet', args: [join(d, 'monodbg.dll')] })
  return out
}
function onPath(command: string): boolean {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  return (process.env.PATH ?? '').split(delimiter).some((dir) => !!dir && exts.some((ext) => existsSync(join(dir, command + ext))))
}
// Is the open folder a Unity project, and is its editor running? Unity writes Library/EditorInstance.json while open.
async function unityInfo(root: string): Promise<{ isUnity: boolean; version?: string; pid?: number; port?: number; running: boolean }> {
  let version: string | undefined
  try { version = /m_EditorVersion:\s*(\S+)/.exec(await fs.readFile(join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8'))?.[1] } catch { return { isUnity: false, running: false } }
  try {
    const pid = Number(JSON.parse(await fs.readFile(join(root, 'Library', 'EditorInstance.json'), 'utf8')).process_id)
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('bad pid')
    let running = true
    try { process.kill(pid, 0) } catch (e) { running = (e as NodeJS.ErrnoException).code === 'EPERM' }
    return { isUnity: true, version, pid, port: 56000 + (pid % 1000), running }
  } catch { return { isUnity: true, version, running: false } }
}
function adapterCandidates(key: string): Launch[] {
  if (key === 'lldb') return lldbCandidates()
  if (key === 'unity') return unityCandidates()
  if (key !== 'netcoredbg') return []
  const out: Launch[] = []
  const env = process.env.IDE_DAP_NETCOREDBG // e.g. "node /path/to/mock.js" (tests) or a path to netcoredbg
  if (env) { const [command, ...rest] = env.split(' '); out.push({ command, args: rest }) }
  const exe = process.platform === 'win32' ? 'netcoredbg.exe' : 'netcoredbg'
  for (const p of [join(app.getAppPath(), '.tools', 'netcoredbg', exe), join(homedir(), '.dotnet', 'tools', exe)])
    if (existsSync(p)) out.push({ command: p, args: ['--interpreter=vscode'] })
  out.push({ command: 'netcoredbg', args: ['--interpreter=vscode'] })
  return out
}

// Ask MSBuild where the build output really goes (handles Directory.Build.props, ArtifactsPath, custom OutputPath, RIDs).
function msbuildTargetPath(csproj: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('dotnet', ['msbuild', csproj, '-getProperty:TargetPath', '-p:Configuration=Debug', '-nologo'],
      { cwd: dirname(csproj), timeout: 60000, env: { ...process.env, DOTNET_NOLOGO: '1' } },
      (err, stdout) => {
        const p = stdout?.toString().trim().split(/\r?\n/).pop()?.trim()
        resolve(!err && p && existsSync(p) ? p : null)
      })
  })
}

async function findDll(csproj: string): Promise<string | null> {
  const viaMsbuild = await msbuildTargetPath(csproj)
  if (viaMsbuild) return viaMsbuild
  const dir = dirname(csproj)
  let name = basename(csproj, extname(csproj))
  try { name = /<AssemblyName>\s*([^<]+?)\s*</.exec(await fs.readFile(csproj, 'utf8'))?.[1] ?? name } catch { /* default */ }
  const hits: { p: string; t: number }[] = []
  async function walk(d: string, depth: number): Promise<void> {
    let entries
    try { entries = await fs.readdir(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = join(d, e.name)
      if (e.isDirectory() && depth < 3) await walk(full, depth + 1)
      else if (e.isFile() && e.name === name + '.dll') hits.push({ p: full, t: (await fs.stat(full)).mtimeMs })
    }
  }
  await walk(join(dir, 'bin'), 0)
  const debug = hits.filter((h) => /[\\/]Debug[\\/]/.test(h.p))
  return (debug.length ? debug : hits).sort((a, b) => b.t - a.t)[0]?.p ?? null
}

// Is an adapter available right now? (checked before building, so the user isn't made to wait for a build first)
async function checkAdapter(key: string): Promise<{ ok: boolean; installDir: string }> {
  if (key === 'unity') {
    const dir = join(app.getPath('userData'), 'tools', 'unity-debug')
    const c = unityCandidates()
    // The adapter itself needs the .NET runtime, so both must be present.
    return { ok: c.length > 0 && (c[0].command !== 'dotnet' || onPath('dotnet')), installDir: dir }
  }
  const installDir = join(app.getAppPath(), '.tools', key === 'lldb' ? 'lldb' : 'netcoredbg')
  for (const c of adapterCandidates(key)) {
    if (c.command.includes('/') || c.command.includes('\\')) { if (existsSync(c.command)) return { ok: true, installDir }; continue }
    const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      for (const ext of exts) if (dir && existsSync(join(dir, c.command + ext))) return { ok: true, installDir }
    }
  }
  return { ok: false, installDir }
}

// Find the C++ executable a CMake project builds. Preference: the target named like project(), then targets built by
// default, then EXCLUDE_FROM_ALL targets (dev tools), then any binary under build/; newest first within each.
async function findExe(cmakeLists: string, buildDir?: string): Promise<string | null> {
  const dir = dirname(cmakeLists)
  let text = ''
  try { text = await fs.readFile(cmakeLists, 'utf8') } catch { /* ignore */ }
  const project = /\bproject\s*\(\s*([\w.+-]+)/i.exec(text)?.[1].toLowerCase()
  // target -> declared at least once without EXCLUDE_FROM_ALL
  const names = new Map<string, boolean>()
  for (const m of text.matchAll(/add_executable\s*\(\s*([\w.+-]+)((?:\s+(?:WIN32|MACOSX_BUNDLE))*\s+EXCLUDE_FROM_ALL)?/gi)) names.set(m[1], names.get(m[1]) || !m[2])
  const hits: { p: string; t: number; n: string }[] = []
  const win = process.platform === 'win32'
  async function walk(d: string, depth: number): Promise<void> {
    let entries
    try { entries = await fs.readdir(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = join(d, e.name)
      if (e.isDirectory()) { if (depth < 4 && e.name !== 'CMakeFiles' && !e.name.endsWith('.dSYM')) await walk(full, depth + 1); continue }
      if (!e.isFile() || /\.(so|dylib|a|lib|dll|o|obj|pdb|ilk|cmake|txt|json|ninja|py|sh)$/i.test(e.name)) continue
      const st = await fs.stat(full)
      const isExe = win ? /\.exe$/i.test(e.name) : (st.mode & 0o111) !== 0
      if (isExe) hits.push({ p: full, t: st.mtimeMs, n: e.name.replace(/\.exe$/i, '') })
    }
  }
  // A named build folder (Run uses build/, Debug uses build-debug/) is searched alone, so the two never mix.
  for (const b of buildDir ? [buildDir] : ['build', 'out', 'cmake-build-debug', 'bin']) await walk(join(dir, b), 0)
  const rank = (n: string) => (!names.has(n) ? 3 : n.toLowerCase() === project ? 0 : names.get(n) ? 1 : 2)
  return hits.sort((a, b) => rank(a.n) - rank(b.n) || b.t - a.t)[0]?.p ?? null
}

export function registerDap(emit: (ch: string, ...a: unknown[]) => void): () => void {
  const procs = new Map<number, DapProcess>()
  let next = 1

  ipcMain.handle('dap:check', (_e, key: string) => checkAdapter(key))
  ipcMain.handle('dap:start', async (_e, key: string, cwd: string) => {
    const cands = adapterCandidates(key)
    if (!cands.length) return { error: `No debug adapter configured for "${key}"` }
    const env = { ...process.env, PATH: [process.env.PATH, join(homedir(), '.dotnet', 'tools')].join(delimiter) }
    let lastErr = ''
    for (const c of cands) {
      const proc = spawn(c.command, c.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
      const err = await new Promise<string | null>((resolve) => {
        proc.once('spawn', () => resolve(null))
        proc.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ENOENT' ? `"${c.command}" not found` : e.message))
      })
      if (err) { lastErr = err; continue }
      const id = next++
      procs.set(id, new DapProcess(id, proc, emit))
      return { id }
    }
    return { error: lastErr || 'debug adapter could not be started' }
  })
  ipcMain.handle('dap:request', (_e, id: number, command: string, args: unknown) => {
    const p = procs.get(id)
    if (!p) throw new Error('no such debug session')
    return p.request(command, args)
  })
  ipcMain.on('dap:stop', (_e, id: number) => { procs.get(id)?.kill(); procs.delete(id) })
  ipcMain.handle('debug:unityInfo', (_e, root: string) => unityInfo(root))
  ipcMain.handle('debug:findExe', (_e, cmakeLists: string, buildDir?: string) => findExe(cmakeLists, buildDir))
  ipcMain.handle('debug:findDll', (_e, csproj: string) => findDll(csproj))
  return () => { procs.forEach((p) => p.kill()); procs.clear() }
}
