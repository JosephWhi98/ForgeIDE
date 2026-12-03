// Test explorer window: discovers test projects, lists tests, runs them and shows pass/fail.
import type { Api } from '../preload'
import type { WinAction } from './dock'
import { ICONS } from './icons'
import { showMenu } from './ui'
import { settings } from './settings'

const api = (): Api => (window as any).api
type Status = 'idle' | 'running' | 'Passed' | 'Failed' | 'NotExecuted'
type TestNode = { name: string; status: Status; message?: string; stack?: string; ms?: number }
type Proj = { path: string; name: string; tests: TestNode[]; loaded: boolean; loading: boolean }

export type TestsCtx = {
  getRoot(): string | null
  outLine(text: string, cls?: string): void
  showOutput(): void
  setStatus(msg: string): void
  refreshUi(): void
  baseName(p: string): string
  /** Ask Local AI why a test failed. */
  explain(t: { name: string; message: string; stack?: string }): void
}

const GLYPH: Record<string, string> = { idle: '○', running: '◌', Passed: '✓', Failed: '✕', NotExecuted: '–' }

export function initTests(ctx: TestsCtx) {
  const el = document.createElement('div')
  el.id = 'tests'
  const summary = document.createElement('div'); summary.className = 'tests-summary dim'
  const list = document.createElement('div'); list.className = 'tests-list'
  const detail = document.createElement('pre'); detail.className = 'tests-detail'; detail.hidden = true
  el.append(summary, list, detail)

  let projects: Proj[] = []
  const open = new Set<string>()
  let busy = false

  const classOf = (n: string) => { const base = n.replace(/\(.*$/, ''); const i = base.lastIndexOf('.'); return i < 0 ? '(tests)' : base.slice(0, i) }
  const leafOf = (n: string) => { const base = n.replace(/\(.*$/, ''); const i = base.lastIndexOf('.'); return (i < 0 ? n : n.slice(i + 1)) }

  function counts(): string {
    const all = projects.flatMap((p) => p.tests)
    if (!all.length) return projects.length ? 'No tests loaded — click ↻ to discover' : 'No test projects found in this folder'
    const c = (s: Status) => all.filter((t) => t.status === s).length
    return `${all.length} tests · ${c('Passed')} passed · ${c('Failed')} failed · ${all.length - c('Passed') - c('Failed') - c('NotExecuted') - c('running')} not run`
  }

  function row(depth: number, status: Status | null, label: string, onClick?: () => void, extra?: HTMLElement): HTMLElement {
    const r = document.createElement('div'); r.className = 'node'; r.style.paddingLeft = depth * 14 + 6 + 'px'
    if (status) { const g = document.createElement('span'); g.className = 'tg ' + status; g.textContent = GLYPH[status]; r.appendChild(g) }
    const t = document.createElement('span'); t.textContent = label; r.appendChild(t)
    if (extra) r.appendChild(extra)
    if (onClick) r.onclick = onClick
    return r
  }
  const agg = (ts: TestNode[]): Status =>
    ts.some((t) => t.status === 'running') ? 'running' : ts.some((t) => t.status === 'Failed') ? 'Failed'
      : ts.length && ts.every((t) => t.status === 'Passed') ? 'Passed' : 'idle'
  function runBtn(title: string, run: () => void): HTMLElement {
    const b = document.createElement('span'); b.className = 'dbg-x tr'; b.innerHTML = ICONS.play; b.title = title
    b.onclick = (e) => { e.stopPropagation(); run() }
    return b
  }

  function render(): void {
    summary.textContent = counts()
    list.innerHTML = ''
    for (const p of projects) {
      const pk = 'p:' + p.path
      const isOpen = open.has(pk)
      list.appendChild(row(0, p.loaded ? agg(p.tests) : null, p.name + (p.loading ? ' (discovering…)' : ''), () => {
        if (isOpen) open.delete(pk); else { open.add(pk); if (!p.loaded) void discover(p) }
        render()
      }, runBtn('Run all in ' + p.name, () => void run(p))))
      if (!isOpen) continue
      const byClass = new Map<string, TestNode[]>()
      for (const t of p.tests) { const c = classOf(t.name); (byClass.get(c) ?? byClass.set(c, []).get(c)!).push(t) }
      for (const [cls, ts] of [...byClass].sort((a, b) => a[0].localeCompare(b[0]))) {
        const ck = pk + '|' + cls
        list.appendChild(row(1, agg(ts), cls.split('.').pop()!, () => { open.has(ck) ? open.delete(ck) : open.add(ck); render() },
          runBtn('Run class', () => void run(p, `FullyQualifiedName~${cls}`, ts))))
        if (!open.has(ck)) continue
        for (const t of ts) {
          const r = row(2, t.status, leafOf(t.name) + (t.ms !== undefined && t.status !== 'idle' ? `  ${Math.round(t.ms)} ms` : ''), () => {
            detail.hidden = !(t.message || t.stack)
            detail.textContent = (t.message ?? '') + (t.stack ? '\n\n' + t.stack : '')
          }, runBtn('Run test', () => void run(p, `FullyQualifiedName~${t.name.replace(/\(.*$/, '')}`, [t])))
          if (t.status === 'Failed' && settings.aiAssist) {
            r.oncontextmenu = (e) => {
              e.preventDefault()
              showMenu(e.clientX, e.clientY, [{ label: 'Explain Failure with Local AI', run: () => ctx.explain({ name: t.name, message: t.message ?? '', stack: t.stack }) }])
            }
          }
          list.appendChild(r)
        }
      }
    }
    if (!projects.length) { const d = document.createElement('div'); d.className = 'dbg-empty'; d.textContent = 'No test projects found.'; list.appendChild(d) }
    ctx.refreshUi()
  }

  async function discover(p: Proj): Promise<void> {
    p.loading = true; render()
    ctx.setStatus(`Discovering tests in ${p.name}…`)
    const r = await api().testList(p.path)
    p.loading = false; p.loaded = r.ok
    if (!r.ok) { ctx.showOutput(); ctx.outLine(`Test discovery failed for ${p.name}:`, 'meta'); r.output.split(/\r?\n/).slice(-25).forEach((l) => ctx.outLine(l)) }
    const prev = new Map(p.tests.map((t) => [t.name, t]))
    p.tests = r.tests.map((name) => prev.get(name) ?? { name, status: 'idle' as Status })
    ctx.setStatus(r.ok ? `Found ${p.tests.length} tests in ${p.name}` : 'Test discovery failed')
    render()
  }

  async function run(p: Proj, filter?: string, subset?: TestNode[]): Promise<void> {
    if (busy) return
    busy = true
    const targets = subset ?? p.tests
    targets.forEach((t) => (t.status = 'running'))
    open.add('p:' + p.path); render()
    ctx.setStatus(`Running tests in ${p.name}…`)
    const r = await api().testRun(p.path, filter)
    busy = false
    targets.forEach((t) => (t.status = 'idle'))
    const byName = new Map(r.results.map((x) => [x.name, x]))
    for (const x of r.results) {
      // Result names can differ from listed names (data-driven tests, MSTest display names): add anything unknown.
      let t = p.tests.find((q) => q.name === x.name)
      if (!t) { t = { name: x.name, status: 'idle' }; p.tests.push(t) }
      t.status = x.outcome === 'Passed' ? 'Passed' : x.outcome === 'Failed' ? 'Failed' : 'NotExecuted'
      t.message = x.message; t.stack = x.stack; t.ms = x.duration
    }
    void byName
    p.loaded = true
    const failed = r.results.filter((x) => x.outcome === 'Failed').length
    if (!r.results.length || r.code !== 0 && !failed) { ctx.showOutput(); r.output.split(/\r?\n/).slice(-40).forEach((l) => ctx.outLine(l)) }
    ctx.setStatus(r.results.length ? `Tests: ${r.results.length - failed} passed, ${failed} failed` : 'Test run produced no results (build failed?) — see Output')
    render()
  }

  async function refresh(): Promise<void> {
    const root = ctx.getRoot()
    if (!root) { projects = []; render(); return }
    const paths = await api().testProjects(root)
    const prev = new Map(projects.map((p) => [p.path, p]))
    projects = paths.map((path) => prev.get(path) ?? { path, name: ctx.baseName(path).replace(/\.csproj$/i, ''), tests: [], loaded: false, loading: false })
    render()
    for (const p of projects) if (open.has('p:' + p.path)) void discover(p)
  }

  const actions = (): WinAction[] => [
    { icon: 'play', title: 'Run all tests', run: () => { const p = projects.find((q) => q.loaded) ?? projects[0]; if (p) void run(p) } },
    { icon: 'refresh', title: 'Refresh / discover', run: () => void refresh() }
  ]
  render()
  return { el, refresh, actions, projects: () => projects }
}
