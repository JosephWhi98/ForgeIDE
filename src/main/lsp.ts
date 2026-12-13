import { ChildProcess, spawn } from 'child_process'
import { accessSync, statSync, constants } from 'fs'
import { homedir } from 'os'
import { join, delimiter } from 'path'
import { ipcMain } from 'electron'

// Language servers per key (SERVER_FOR in src/renderer/lsp.ts), in order of preference: the first one found on PATH runs.
// Keep in step with lsp_servers in src-tauri/src/rpc.rs.
const SERVERS: Record<string, [command: string, args: string[]][]> = {
  clangd: [['clangd', ['--background-index', '--header-insertion=never']]],
  csharp: [['csharp-ls', []]],
  rust: [['rust-analyzer', []]],
  // TypeScript 7 has no tsserver for typescript-language-server to drive, but its tsc is a language server itself.
  typescript: [['typescript-language-server', ['--stdio']], ['tsc', ['--lsp', '--stdio']], ['tsgo', ['--lsp', '--stdio']]],
  python: [['pyright-langserver', ['--stdio']], ['basedpyright-langserver', ['--stdio']], ['pylsp', []], ['jedi-language-server', []]],
  swift: [['sourcekit-lsp', []]],
  bash: [['bash-language-server', ['start']]],
  toml: [['taplo', ['lsp', 'stdio']]],
  cmake: [['cmake-language-server', []]]
}
const isWin = process.platform === 'win32'
// On Windows npm installs programs as .cmd files, which only a shell can start.
function findOnPath(name: string, path: string): string | null {
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    for (const e of exts) {
      const p = join(dir, name + e)
      try { if (statSync(p).isFile()) { if (!isWin) accessSync(p, constants.X_OK); return p } } catch { /* not here */ }
    }
  }
  return null
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }

class LspProcess {
  private proc: ChildProcess
  private buf = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, Pending>()

  constructor(
    public readonly id: number,
    proc: ChildProcess,
    private emit: (channel: string, ...args: unknown[]) => void
  ) {
    this.proc = proc
    proc.stdout!.on('data', (d: Buffer) => this.onData(d))
    proc.stderr!.on('data', () => {})
    proc.on('exit', () => {
      for (const p of this.pending.values()) p.reject(new Error('server exited'))
      this.pending.clear()
      this.emit('lsp:exit', this.id)
    })
  }

  private send(msg: object): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8')
    if (!this.proc.stdin || this.proc.stdin.destroyed) return
    this.proc.stdin.on('error', () => {})
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
    this.proc.stdin.write(body)
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.send({ id, method, params })
    })
  }
  notify(method: string, params: unknown): void {
    this.send({ method, params })
  }
  kill(): void {
    this.proc.kill()
  }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk])
    for (;;) {
      const headerEnd = this.buf.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const m = /Content-Length: (\d+)/i.exec(this.buf.subarray(0, headerEnd).toString('ascii'))
      if (!m) { this.buf = this.buf.subarray(headerEnd + 4); continue }
      const len = Number(m[1])
      const start = headerEnd + 4
      if (this.buf.length < start + len) return
      const msg = JSON.parse(this.buf.subarray(start, start + len).toString('utf8'))
      this.buf = this.buf.subarray(start + len)
      this.handle(msg)
    }
  }

  private handle(msg: any): void {
    if (msg.method && msg.id !== undefined) {
      // server -> client request: answer minimally so servers don't stall
      let result: unknown = null
      if (msg.method === 'workspace/configuration') result = (msg.params?.items ?? []).map(() => null)
      // Edits the server wants applied (the result of a quick fix command): the page applies them.
      if (msg.method === 'workspace/applyEdit') { result = { applied: true }; this.emit('lsp:notification', this.id, msg.method, msg.params) }
      // Diagnostics changed (pull diagnostics): the page asks for them again.
      if (msg.method === 'workspace/diagnostic/refresh') this.emit('lsp:notification', this.id, msg.method, msg.params)
      this.send({ id: msg.id, result })
    } else if (msg.method) {
      this.emit('lsp:notification', this.id, msg.method, msg.params)
    } else if (msg.id !== undefined) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
    }
  }
}

export function registerLsp(emit: (channel: string, ...args: unknown[]) => void): () => void {
  const procs = new Map<number, LspProcess>()
  let nextProc = 1

  ipcMain.handle('lsp:start', async (_e, key: string, cwd: string, from = 0) => {
    const defs = SERVERS[key]
    if (!defs) return { error: `No server configured for "${key}"` }
    // Where `dotnet tool install` and `cargo install`/rustup put programs (csharp-ls, rust-analyzer), in case the login shell's PATH lacks them.
    const PATH = [process.env.PATH, join(homedir(), '.dotnet', 'tools'), join(homedir(), '.cargo', 'bin')].join(delimiter)
    const found = defs.map(([c, a]) => [findOnPath(c, PATH), a] as const).filter((x): x is [string, string[]] => !!x[0])
    if (!found.length) return { error: `"${defs[0][0]}" not found on PATH` }
    if (from >= found.length) return { error: 'no other server to try' }
    const [command, args] = found[from]
    const viaShell = isWin && /\.(cmd|bat)$/i.test(command)
    const proc = spawn(viaShell ? `"${command}"` : command, args, { cwd, env: { ...process.env, PATH }, stdio: ['pipe', 'pipe', 'pipe'], shell: viaShell, windowsHide: true })
    const err = await new Promise<string | null>((resolve) => {
      proc.once('spawn', () => resolve(null))
      proc.once('error', (e: NodeJS.ErrnoException) => resolve(e.message))
    })
    if (err) return { error: err }
    const id = nextProc++
    procs.set(id, new LspProcess(id, proc, emit))
    return { id, next: from + 1 < found.length ? from + 1 : undefined }
  })
  ipcMain.handle('lsp:request', async (_e, id: number, method: string, params: unknown) => {
    const p = procs.get(id)
    if (!p) throw new Error('no such server')
    return p.request(method, params)
  })
  ipcMain.on('lsp:notify', (_e, id: number, method: string, params: unknown) => procs.get(id)?.notify(method, params))
  const stopAll = (): void => { procs.forEach((p) => p.kill()); procs.clear() }
  ipcMain.on('lsp:stopAll', stopAll)
  return stopAll
}
