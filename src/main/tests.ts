// Test explorer backend: finds test projects, lists tests, runs them through `dotnet test` and parses the TRX results.
import { ipcMain, app } from 'electron'
import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import { join, dirname } from 'path'
import { tmpdir } from 'os'

export type TestResult = { name: string; outcome: string; duration: number; message?: string; stack?: string }
const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', 'out', 'dist', '.vs', '.idea', 'artifacts'])

async function findTestProjects(root: string): Promise<string[]> {
  const found: string[] = []
  async function walk(dir: string, d: number): Promise<void> {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) { if (d < 5 && !SKIP.has(e.name)) await walk(full, d + 1) }
      else if (/\.csproj$/i.test(e.name)) {
        try { if (/Microsoft\.NET\.Test\.Sdk|<IsTestProject>\s*true/i.test(await fs.readFile(full, 'utf8'))) found.push(full) } catch { /* unreadable */ }
      }
    }
  }
  await walk(root, 0)
  return found.sort()
}

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
function parseTrx(xml: string): TestResult[] {
  const out: TestResult[] = []
  for (const m of xml.matchAll(/<UnitTestResult\b([^>]*?)(?:\/>|>([\s\S]*?)<\/UnitTestResult>)/g)) {
    const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(m[1])?.[1]
    const name = attr('testName'); if (!name) continue
    const dur = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(attr('duration') ?? '')
    out.push({
      name: unxml(name), outcome: attr('outcome') ?? 'Unknown',
      duration: dur ? (Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3])) * 1000 : 0,
      message: m[2] && /<Message>([\s\S]*?)<\/Message>/.exec(m[2])?.[1] ? unxml(/<Message>([\s\S]*?)<\/Message>/.exec(m[2])![1]) : undefined,
      stack: m[2] && /<StackTrace>([\s\S]*?)<\/StackTrace>/.exec(m[2])?.[1] ? unxml(/<StackTrace>([\s\S]*?)<\/StackTrace>/.exec(m[2])![1]) : undefined
    })
  }
  return out
}

const dotnet = (args: string[], cwd: string, timeout = 900000) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile('dotnet', args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_UI_LANGUAGE: 'en' } },
      (err, stdout, stderr) => resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0, out: String(stdout) + String(stderr) })))

export function registerTests(): void {
  ipcMain.handle('tests:projects', (_e, root: string) => findTestProjects(root))
  ipcMain.handle('tests:list', async (_e, project: string) => {
    const r = await dotnet(['test', project, '--list-tests', '-c', 'Debug'], dirname(project))
    const i = r.out.indexOf('The following Tests are available:')
    const tests = i < 0 ? [] : r.out.slice(i).split(/\r?\n/).slice(1).filter((l) => /^\s{2,}\S/.test(l)).map((l) => l.trim())
    return { tests: [...new Set(tests)], output: r.out, ok: i >= 0 }
  })
  ipcMain.handle('tests:run', async (_e, project: string, filter?: string) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'ide-trx-'))
    const args = ['test', project, '-c', 'Debug', '--logger', 'trx;LogFileName=results.trx', '--results-directory', dir]
    if (filter) args.push('--filter', filter)
    const r = await dotnet(args, dirname(project))
    let results: TestResult[] = []
    try { results = parseTrx(await fs.readFile(join(dir, 'results.trx'), 'utf8')) } catch { /* build failed or no trx */ }
    fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    void app
    return { code: r.code, output: r.out, results }
  })
}
