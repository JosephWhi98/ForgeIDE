// Updates from GitHub releases (Tauri build). The work is done in src-tauri/src/update.rs; this holds what the page
// knows about the newest release and runs the install, and the status bar and Settings > Updates draw from it.
import type { UpdateInfo } from '../preload/index'
import { settings } from './settings'

export const updatesSupported = (): boolean => !!window.api.updateCheck
export const upd: { current: string; info: UpdateInfo | null; checking: boolean; busy: boolean; msg: string } = { current: '', info: null, checking: false, busy: false, msg: '' }
const subs = new Set<() => void>()
export function onUpdateChange(cb: () => void): () => void { subs.add(cb); return () => void subs.delete(cb) }
const changed = () => subs.forEach((cb) => cb())
export const updateAvailable = (): boolean => settings.checkUpdates && !!upd.info?.newer

// Asked just before Forge restarts; false keeps it open (unsaved edits the user wants to keep).
let guard: () => Promise<boolean> = async () => true
export const setRestartGuard = (g: () => Promise<boolean>): void => { guard = g }

export async function checkUpdate(force = false): Promise<void> {
  const api = window.api
  if (!api.updateCheck || upd.checking) return
  upd.checking = true; changed()
  try { upd.info = await api.updateCheck(force); upd.current = upd.info.current }
  catch (e: any) { upd.info = { current: upd.current, error: String(e?.message ?? e) } }
  upd.checking = false; changed()
}

/** Learns this build's version, then quietly checks for a newer one a few seconds after launch (if switched on). */
export function initUpdates(): void {
  const api = window.api
  if (!api.updateStatus) return
  void api.updateStatus().then((s) => { upd.current = s.current; changed() }).catch(() => {})
  setTimeout(() => { if (settings.checkUpdates) void checkUpdate() }, 6000)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Downloads, checks and unpacks the update, then restarts into it. */
export async function installUpdate(): Promise<void> {
  const api = window.api
  if (upd.busy || !api.updateInstall || !api.updateStatus || !api.updateApply) return
  upd.busy = true
  const say = (m: string) => { upd.msg = m; changed() }
  const fail = (m: string) => { upd.busy = false; say(`Could not update: ${m.replace(/\.$/, '')}. The release page has the download.`) }
  try {
    say('Starting…')
    const r = await api.updateInstall()
    if (!r.ok) return fail(r.error ?? 'unknown error')
    for (;;) {
      await sleep(500)
      const s = await api.updateStatus()
      if (s.phase === 'error') return fail(s.error)
      if (s.phase === 'idle') return fail('the download was interrupted')
      if (s.phase === 'ready') {
        if (!(await guard())) { upd.busy = false; return say('The update is downloaded. Choose Update now again when you are ready to restart.') }
        say('Restarting…')
        const a = await api.updateApply()
        if (!a.ok) fail(a.error ?? 'unknown error')
        return // Forge quits here and the new version starts
      }
      say(s.phase === 'download' ? `Downloading ${s.version} · ${s.pct}%` : s.phase === 'verify' ? 'Checking the download…' : s.phase === 'extract' ? 'Unpacking…' : 'Restarting…')
    }
  } catch (e: any) { fail(String(e?.message ?? e)) }
}
