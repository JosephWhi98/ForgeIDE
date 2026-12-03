// Claude Code usage, computed locally from the session transcripts in ~/.claude/projects (no network, no account access).
import { app, ipcMain } from 'electron'
import { promises as fs, createReadStream, existsSync, mkdirSync, writeFileSync, watch } from 'fs'
import { createInterface } from 'readline'
import { homedir } from 'os'
import { join } from 'path'
import { headroomWrap } from './headroom'

type Entry = { t: number; key: string; input: number; output: number; cacheCreate: number; cacheRead: number; model?: string }
export type Tokens = { input: number; output: number; cacheCreate: number; cacheRead: number; messages: number }
export type UsageInfo = {
  block: (Tokens & { start: number; end: number }) | null // current 5-hour window (null when idle)
  today: Tokens; week: Tokens; project: Tokens
  limits: Limits | null // real plan limits as Claude Code reports them (same numbers as /usage)
  peakBlock: number // largest billable total of any 5h block in the last 7 days
  peakDay: number // largest billable total of any calendar day in the last 7 days
  now: number
}

export type Limits = { fiveHour?: { pct: number; resetsAt: number }; sevenDay?: { pct: number; resetsAt: number }; receivedAt: number }
const HOUR = 3600_000

// ---- real rate limits via Claude Code's status line hook ----
// Claude Code passes `rate_limits` (the data behind /usage) to a status-line command. For Claude sessions started from
// this IDE we add `--settings <file>` that points the status line at a small script which saves that JSON for us, then
// forwards to the user's own status line command (if any) so their setup keeps working. No credentials are touched.
const dataDir = () => app.getPath('userData')
const limitsFile = () => join(dataDir(), 'claude-rate-limits.json')
const SCRIPT = `
const fs=require('fs'),cp=require('child_process'),os=require('os'),path=require('path');
let raw='';process.stdin.on('data',d=>raw+=d).on('end',()=>{
  try{const j=JSON.parse(raw);if(j.rate_limits){const f=process.argv[2];fs.writeFileSync(f+'.tmp',JSON.stringify({rate_limits:j.rate_limits,receivedAt:Date.now()}));fs.renameSync(f+'.tmp',f)}}catch(e){}
  let cmd=null;
  try{cmd=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.claude','settings.json'),'utf8')).statusLine?.command}catch(e){}
  if(!cmd)return;
  const c=cp.spawn(cmd,{shell:true,stdio:['pipe','inherit','ignore']});c.stdin.on('error',()=>{});c.stdin.end(raw);
});`
function prepareHook(): string | null {
  try {
    const dir = join(dataDir(), 'claude-hook')
    mkdirSync(dir, { recursive: true })
    const script = join(dir, 'statusline.js')
    writeFileSync(script, SCRIPT)
    const win = process.platform === 'win32'
    const wrapper = join(dir, win ? 'statusline.cmd' : 'statusline.sh')
    writeFileSync(wrapper, win
      ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${script}" "${limitsFile()}"\r\n`
      : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${script}" "${limitsFile()}"\n`, { mode: 0o755 })
    const settings = join(dir, 'settings.json')
    writeFileSync(settings, JSON.stringify({ statusLine: { type: 'command', command: win ? `"${wrapper}"` : `"${wrapper}"` } }))
    return settings
  } catch { return null }
}
// `claude` typed into a terminal by the IDE gets our status-line hook added.
// With `headroom` (path of the headroom executable) it is started through `headroom wrap claude`, which passes the flag on.
export function claudeCommand(command: string, headroom?: string): string {
  if (command.trim() !== 'claude') return command
  const settings = prepareHook()
  const args = settings ? ` --settings "${settings}"` : ''
  return (headroom && headroomWrap(headroom, args)) || `claude${args}`
}
async function readLimits(): Promise<Limits | null> {
  try {
    const j = JSON.parse(await fs.readFile(limitsFile(), 'utf8'))
    const pick = (x: any) => (x && Number.isFinite(x.used_percentage) ? { pct: x.used_percentage, resetsAt: Number(x.resets_at) * 1000 } : undefined)
    return { fiveHour: pick(j.rate_limits?.five_hour), sevenDay: pick(j.rate_limits?.seven_day), receivedAt: j.receivedAt }
  } catch { return null }
}
const cache = new Map<string, { mtime: number; size: number; entries: Entry[] }>()
const empty = (): Tokens => ({ input: 0, output: 0, cacheCreate: 0, cacheRead: 0, messages: 0 })
const add = (a: Tokens, e: Entry) => { a.input += e.input; a.output += e.output; a.cacheCreate += e.cacheCreate; a.cacheRead += e.cacheRead; a.messages++ }

async function parseFile(path: string): Promise<Entry[]> {
  const out: Entry[] = []
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    if (!line.includes('"usage"')) continue
    try {
      const j = JSON.parse(line)
      const u = j.message?.usage
      if (!u || j.type !== 'assistant' || !j.timestamp) continue
      const t = Date.parse(j.timestamp)
      if (!Number.isFinite(t)) continue
      out.push({
        t, key: `${j.message.id ?? ''}:${j.requestId ?? ''}` , model: j.message.model,
        input: u.input_tokens ?? 0, output: u.output_tokens ?? 0,
        cacheCreate: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0
      })
    } catch { /* partial line while Claude is writing */ }
  }
  return out
}

async function compute(root: string | null): Promise<UsageInfo> {
  const now = Date.now()
  const base = join(homedir(), '.claude', 'projects')
  const projDir = root ? root.replace(/[^a-zA-Z0-9]/g, '-') : null
  const all: (Entry & { mine: boolean })[] = []
  let dirs: string[] = []
  try { dirs = await fs.readdir(base) } catch { /* no Claude Code data yet */ }
  const seen = new Set<string>()
  for (const d of dirs) {
    let files: string[] = []
    try { files = await fs.readdir(join(base, d)) } catch { continue }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const p = join(base, d, f)
      let st
      try { st = await fs.stat(p) } catch { continue }
      if (now - st.mtimeMs > 7 * 24 * HOUR) continue
      let c = cache.get(p)
      if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) { c = { mtime: st.mtimeMs, size: st.size, entries: await parseFile(p) }; cache.set(p, c) }
      for (const e of c.entries) {
        if (e.key !== ':' && seen.has(e.key)) continue // streamed messages are logged more than once
        seen.add(e.key)
        all.push({ ...e, mine: d === projDir })
      }
    }
  }
  all.sort((a, b) => a.t - b.t)

  // 5-hour blocks: a block starts at the top of the hour of its first message and lasts 5 hours.
  let blockStart = 0
  let block: (Tokens & { start: number; end: number }) | null = null
  const today = empty(), week = empty(), project = empty()
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0)
  const bill = (t: Tokens) => t.input + t.output + t.cacheCreate
  let peakBlock = 0
  const perDay = new Map<string, number>()
  for (const e of all) {
    const dk = new Date(e.t).toDateString()
    perDay.set(dk, (perDay.get(dk) ?? 0) + e.input + e.output + e.cacheCreate)
    if (!blockStart || e.t >= blockStart + 5 * HOUR) {
      if (block) peakBlock = Math.max(peakBlock, bill(block))
      blockStart = Math.floor(e.t / HOUR) * HOUR
      block = { ...empty(), start: blockStart, end: blockStart + 5 * HOUR }
    }
    add(block!, e)
    add(week, e)
    if (e.t >= startOfDay.getTime()) add(today, e)
    if (e.mine && e.t >= startOfDay.getTime()) add(project, e)
  }
  if (block) peakBlock = Math.max(peakBlock, bill(block))
  if (block && block.end <= now) block = null
  return { block, today, week, project, limits: await readLimits(), peakBlock, peakDay: Math.max(0, ...perDay.values()), now }
}

export function registerUsage(send: (ch: string, ...a: unknown[]) => void): void {
  ipcMain.handle('usage:get', (_e, root: string | null) => compute(root))
  // Tell the UI as soon as Claude reports new limits.
  void app.whenReady().then(() => {
    try {
      mkdirSync(dataDir(), { recursive: true })
      let t: NodeJS.Timeout | undefined
      watch(dataDir(), (_ev, name) => { if (name === 'claude-rate-limits.json') { clearTimeout(t); t = setTimeout(() => send('usage:changed'), 200) } })
    } catch { /* watching is best effort; the UI also polls */ }
  })
  void existsSync
}
