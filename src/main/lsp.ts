import { ChildProcess, spawn } from 'child_process'
import { homedir } from 'os'
import { join, delimiter } from 'path'
import { ipcMain } from 'electron'

// Server definitions keyed by server key. Overridable later via settings.
const SERVERS: Record<string, { command: string; args: string[] }> = {
  clangd: { command: 'clangd', args: ['--background-index', '--header-insertion=never'] },
  csharp: { command: 'csharp-ls', args: [] }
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

  ipcMain.handle('lsp:start', async (_e, key: string, cwd: string) => {
    const def = SERVERS[key]
    if (!def) return { error: `No server configured for "${key}"` }
    const env = { ...process.env, PATH: [process.env.PATH, join(homedir(), '.dotnet', 'tools')].join(delimiter) }
    const proc = spawn(def.command, def.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const err = await new Promise<string | null>((resolve) => {
      proc.once('spawn', () => resolve(null))
      proc.once('error', (e: NodeJS.ErrnoException) =>
        resolve(e.code === 'ENOENT' ? `"${def.command}" not found on PATH` : e.message))
    })
    if (err) return { error: err }
    const id = nextProc++
    procs.set(id, new LspProcess(id, proc, emit))
    return { id }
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
