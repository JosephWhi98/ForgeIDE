// Optional Headroom support (https://github.com/chopratejas/headroom): Claude sessions can be started through
// `headroom wrap claude`, which routes them via Headroom's local context-optimization proxy.
import { ipcMain, shell } from 'electron'
import { execFile } from 'child_process'
import { statSync } from 'fs'
import { homedir } from 'os'
import { delimiter, join } from 'path'

const isWin = process.platform === 'win32'
const isFile = (p: string) => { try { return statSync(p).isFile() } catch { return false } }

/** The headroom executable: the path from Settings, else PATH, else the usual install locations. */
export function findHeadroom(custom?: string): string | null {
  const c = (custom ?? '').trim().replace(/^~(?=[/\\])/, homedir())
  if (c) return isFile(c) ? c : null
  const names = isWin ? ['headroom.exe', 'headroom.cmd'] : ['headroom']
  const venv = isWin ? 'Scripts' : 'bin'
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
    join(homedir(), 'headroom-env', venv), join(homedir(), '.headroom', venv), join(homedir(), '.local', 'bin')
  ]
  for (const d of dirs) for (const n of names) if (isFile(join(d, n))) return join(d, n)
  return null
}

/** The line typed into the terminal to start Claude through Headroom; null when the path can't be quoted safely. */
export function headroomWrap(exe: string, claudeArgs: string): string | null {
  if (!isFile(exe) || /["`$\r\n]/.test(exe)) return null
  return `${isWin ? '& ' : ''}"${exe}" wrap claude${claudeArgs}`
}

export function registerHeadroom(): void {
  ipcMain.handle('headroom:find', (_e, custom?: string) => findHeadroom(custom))
  // `headroom dashboard --no-open` prints the URL of the proxy that is actually running (the port can differ per session).
  ipcMain.handle('headroom:dashboard', (_e, custom?: string) => new Promise<{ ok: boolean; error?: string }>((done) => {
    const exe = findHeadroom(custom)
    if (!exe) return done({ ok: false, error: 'Headroom was not found. Install it, or set its path in Settings > Claude.' })
    execFile(exe, ['dashboard', '--no-open'], { timeout: 15000, shell: isWin && exe.endsWith('.cmd') }, (err, stdout, stderr) => {
      const out = `${stdout}\n${stderr}`
      const url = /https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/\S*/.exec(out)?.[0]
      if (!url) return done({ ok: false, error: err ? `Headroom: ${err.message}` : 'Headroom did not report a dashboard address.' })
      if (/no proxy responding/i.test(out)) return done({ ok: false, error: 'The Headroom proxy is not running. Start Claude with Headroom turned on first.' })
      void shell.openExternal(url)
      done({ ok: true })
    })
  }))
}
