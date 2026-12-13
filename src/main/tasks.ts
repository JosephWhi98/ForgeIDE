import { ipcMain } from 'electron'
import { ChildProcess, spawn } from 'child_process'
import { promises as fs } from 'fs'
import { join, relative, dirname, basename } from 'path'

export type TaskDef = { label: string; command: string; cwd: string; group?: 'build' | 'run' | 'test' | 'debug' | 'other'; project?: string }

const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', 'out', 'dist', '.vs', '.idea', 'build', 'Pods'])
const q = (p: string) => `"${p}"`
const MANIFESTS = new Set(['CMakeLists.txt', 'Cargo.toml', 'package.json', 'Package.swift', 'Makefile', 'makefile', 'GNUmakefile'])
// npm runs these itself around install/publish/version, or around the script they are named after.
const LIFECYCLE = new Set(['preinstall', 'install', 'postinstall', 'prepublish', 'prepublishOnly', 'publish', 'postpublish', 'prepare', 'prepack', 'postpack', 'preversion', 'version', 'postversion', 'dependencies'])
const exists = (p: string) => fs.access(p).then(() => true, () => false)
async function packageManager(dir: string): Promise<string> {
  if (await exists(join(dir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (await exists(join(dir, 'yarn.lock'))) return 'yarn'
  if (await exists(join(dir, 'bun.lockb')) || await exists(join(dir, 'bun.lock'))) return 'bun'
  return 'npm'
}
// By the first or last part of the name: "build", "build:web" and "web:build" all build.
function scriptGroup(name: string): TaskDef['group'] {
  const parts = name.split(':'), is = (re: RegExp) => re.test(parts[0]) || re.test(parts[parts.length - 1])
  return is(/^(build|compile|bundle|package)\b/) ? 'build' : is(/^test\b/) ? 'test' : is(/^(dev|start|serve|preview|watch)\b/) ? 'run' : 'other'
}

async function findFiles(root: string, depth = 3): Promise<string[]> {
  const found: string[] = []
  async function walk(dir: string, d: number): Promise<void> {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) { if (d < depth && !SKIP.has(e.name)) await walk(full, d + 1) }
      else if (/\.(sln|csproj)$/i.test(e.name) || MANIFESTS.has(e.name)) found.push(full)
    }
  }
  await walk(root, 0)
  return found
}

async function detect(root: string): Promise<TaskDef[]> {
  const files = await findFiles(root)
  const tasks: TaskDef[] = []
  // Unity projects: Unity compiles the scripts itself, so offer attaching instead of dotnet build/run.
  const unityMarker = join(root, 'ProjectSettings', 'ProjectVersion.txt')
  const unity = await fs.access(unityMarker).then(() => true, () => false)
  if (unity) tasks.push({ label: 'Attach to Unity Editor', command: '', cwd: root, group: 'debug', project: unityMarker })
  const slns = unity ? [] : files.filter((f) => f.toLowerCase().endsWith('.sln'))
  const csprojs = unity ? [] : files.filter((f) => f.toLowerCase().endsWith('.csproj'))
  const rel = (f: string) => relative(root, f) || basename(f)

  for (const f of slns) {
    tasks.push({ label: `Build ${rel(f)}`, command: `dotnet build ${q(f)}`, cwd: dirname(f), group: 'build' })
    tasks.push({ label: `Test ${rel(f)}`, command: `dotnet test ${q(f)}`, cwd: dirname(f), group: 'test' })
    tasks.push({ label: `Clean ${rel(f)}`, command: `dotnet clean ${q(f)}`, cwd: dirname(f), group: 'other' })
  }
  // Projects: always offer Run; offer Build only when there's no solution to build instead.
  for (const f of csprojs) {
    if (!slns.length) tasks.push({ label: `Build ${rel(f)}`, command: `dotnet build ${q(f)}`, cwd: dirname(f), group: 'build' })
    let isExe = true
    try { const x = await fs.readFile(f, 'utf8'); isExe = /<OutputType>\s*(Exe|WinExe)/i.test(x) || /Sdk="Microsoft\.NET\.Sdk\.(Web|Worker)"/.test(x) } catch { /* ignore */ }
    if (isExe) {
      tasks.push({ label: `Run ${rel(f)}`, command: `dotnet run --project ${q(f)}`, cwd: dirname(f), group: 'run' })
      tasks.push({ label: `Debug ${rel(f)}`, command: '', cwd: dirname(f), group: 'debug', project: f })
    }
  }
  for (const f of files.filter((x) => basename(x) === 'CMakeLists.txt')) {
    const dir = dirname(f)
    if (dir !== root) continue // only the top-level CMake project
    tasks.push({ label: 'CMake: Configure', command: 'cmake -S . -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON', cwd: dir, group: 'other' })
    tasks.push({ label: 'CMake: Build', command: 'cmake --build build', cwd: dir, group: 'build' })
    // Empty command + project: the UI builds, then starts the executable the build produced.
    tasks.push({ label: 'CMake: Run', command: '', cwd: dir, group: 'run', project: f })
    tasks.push({ label: 'CMake: Debug', command: '', cwd: dir, group: 'debug', project: f })
    tasks.push({ label: 'CMake: Test (ctest)', command: 'ctest --test-dir build --output-on-failure', cwd: dir, group: 'test' })
  }
  // Cargo, npm, SwiftPM and Make projects at the top level or one folder down (a Tauri app keeps its Cargo.toml in src-tauri).
  const near = (f: string) => { const r = relative(root, dirname(f)); return !/[\\/]/.test(r) && !r.startsWith('..') }
  const where = (f: string) => { const r = relative(root, dirname(f)); return r ? ` (${r})` : '' }
  const named = (n: string) => files.filter((f) => basename(f) === n && near(f))
  const cargo = named('Cargo.toml')
  for (const f of cargo) {
    const dir = dirname(f), w = where(f)
    if (cargo.some((o) => o !== f && dirname(o) === dirname(dir))) continue // a workspace member: the workspace's tasks cover it
    let toml = ''
    try { toml = await fs.readFile(f, 'utf8') } catch { /* ignore */ }
    tasks.push({ label: `Cargo: Build${w}`, command: 'cargo build', cwd: dir, group: 'build' })
    if (/^\[\[bin\]\]/m.test(toml) || await exists(join(dir, 'src', 'main.rs'))) tasks.push({ label: `Cargo: Run${w}`, command: 'cargo run', cwd: dir, group: 'run' })
    tasks.push({ label: `Cargo: Test${w}`, command: 'cargo test', cwd: dir, group: 'test' })
    tasks.push({ label: `Cargo: Check${w}`, command: 'cargo check', cwd: dir, group: 'other' })
    tasks.push({ label: `Cargo: Clippy${w}`, command: 'cargo clippy', cwd: dir, group: 'other' })
  }
  for (const f of named('package.json')) {
    const dir = dirname(f), w = where(f)
    let scripts: Record<string, unknown> = {}
    try { scripts = JSON.parse(await fs.readFile(f, 'utf8')).scripts ?? {} } catch { continue }
    const pm = await packageManager(dir)
    tasks.push({ label: `${pm}: install${w}`, command: `${pm} install`, cwd: dir, group: 'other' })
    for (const name of Object.keys(scripts)) {
      const hook = /^(pre|post)(.+)$/.exec(name)
      if (LIFECYCLE.has(name) || (hook && hook[2] in scripts)) continue
      tasks.push({ label: `${pm}: ${name}${w}`, command: `${pm} run ${name}`, cwd: dir, group: scriptGroup(name) })
    }
  }
  for (const f of named('Package.swift')) {
    const dir = dirname(f), w = where(f)
    tasks.push({ label: `Swift: Build${w}`, command: 'swift build', cwd: dir, group: 'build' })
    tasks.push({ label: `Swift: Run${w}`, command: 'swift run', cwd: dir, group: 'run' })
    tasks.push({ label: `Swift: Test${w}`, command: 'swift test', cwd: dir, group: 'test' })
  }
  if (files.some((x) => /^(GNUmakefile|[Mm]akefile)$/.test(basename(x)) && dirname(x) === root)) {
    tasks.push({ label: 'Make', command: 'make', cwd: root, group: 'build' })
    tasks.push({ label: 'Make: Clean', command: 'make clean', cwd: root, group: 'other' })
  }
  // User-defined tasks: <root>/.ide/tasks.json = [{ "label": "...", "command": "...", "cwd": "optional", "group": "build" }]
  try {
    const custom = JSON.parse(await fs.readFile(join(root, '.ide', 'tasks.json'), 'utf8'))
    for (const t of Array.isArray(custom) ? custom : [])
      if (t?.label && t?.command) tasks.push({ label: String(t.label), command: String(t.command), cwd: t.cwd ? join(root, t.cwd) : root, group: t.group ?? 'other' })
  } catch { /* none */ }
  return tasks
}

export function registerTasks(send: (ch: string, ...a: unknown[]) => void): () => void {
  const running = new Map<number, ChildProcess>()
  let nextId = 1

  ipcMain.handle('task:detect', (_e, root: string) => detect(root))
  ipcMain.handle('task:run', (_e, command: string, cwd: string) => {
    const id = nextId++
    const proc = spawn(command, { cwd, shell: true, env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', TERM: 'dumb', NO_COLOR: '1' } })
    running.set(id, proc)
    proc.stdout!.on('data', (d: Buffer) => send('task:data', id, d.toString()))
    proc.stderr!.on('data', (d: Buffer) => send('task:data', id, d.toString()))
    proc.on('error', (e) => send('task:data', id, `Failed to start: ${e.message}\n`))
    proc.on('close', (code) => { running.delete(id); send('task:exit', id, code) })
    return id
  })
  ipcMain.on('task:kill', (_e, id: number) => {
    const p = running.get(id)
    if (!p?.pid) return
    // shell:true means the real work is a child of the shell; kill the whole tree.
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'])
    else p.kill('SIGTERM')
  })
  return () => { running.forEach((p) => p.kill()); running.clear() }
}
