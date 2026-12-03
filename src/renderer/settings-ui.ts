// The settings page: category list on the left, search box, theme cards and generated controls.
import { DEFAULTS, SCHEMA, settings, sanitize } from './settings'
import { THEMES, ACCENTS } from './themes'
import { upd, updatesSupported, onUpdateChange, checkUpdate, installUpdate } from './update'

const ALL_GROUPS = ['Appearance', 'Editor', 'Code', 'Files', 'Terminal', 'Git', 'Claude', 'Local AI', 'General', 'Updates']

export function openSettingsPage(onChange: () => void, startGroup = 'Appearance'): void {
  // The Electron build has no updater, so it has no Updates page either.
  const GROUPS = ALL_GROUPS.filter((g) => g !== 'Updates' || updatesSupported())
  const back = document.createElement('div')
  back.className = 'modal-back settings-back'
  back.innerHTML = `<div class="settings-page" tabindex="-1">
    <div class="sp-side"><input class="sp-search" placeholder="Search settings" spellcheck="false"><div class="sp-groups"></div>
      <div class="sp-foot"><button class="chip sp-reset">Reset all</button></div></div>
    <div class="sp-main"><div class="sp-head"><span class="sp-title"></span><button class="icon-btn sp-close" title="Close (Esc)">✕</button></div><div class="sp-body"></div></div></div>`
  const page = back.querySelector('.settings-page') as HTMLElement
  const body = back.querySelector('.sp-body') as HTMLElement
  const groupsEl = back.querySelector('.sp-groups') as HTMLElement
  const search = back.querySelector('.sp-search') as HTMLInputElement
  const title = back.querySelector('.sp-title') as HTMLElement
  let group = GROUPS.includes(startGroup) ? startGroup : 'Appearance'

  const set = (key: string, value: unknown) => {
    Object.assign(settings, sanitize({ ...settings, [key]: value }))
    onChange(); render()
  }
  const row = (label: string, desc: string | undefined, control: HTMLElement) => {
    const r = document.createElement('div'); r.className = 'sp-row'
    const l = document.createElement('div'); l.className = 'sp-label'
    l.innerHTML = `<div></div>${desc ? '<div class="sp-desc"></div>' : ''}`
    ;(l.firstChild as HTMLElement).textContent = label
    if (desc) (l.lastChild as HTMLElement).textContent = desc
    r.append(l, control)
    return r
  }
  const control = (f: (typeof SCHEMA)[number]): HTMLElement => {
    const v = (settings as any)[f.key]
    if (f.type === 'bool') {
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = v; c.onchange = () => set(f.key, c.checked); return c
    }
    if (f.type === 'select') {
      const s = document.createElement('select')
      for (const [val, lab] of f.options) { const o = document.createElement('option'); o.value = val; o.textContent = lab; s.appendChild(o) }
      s.value = v; s.onchange = () => set(f.key, s.value); return s
    }
    if (f.type === 'range') {
      // Applies while dragging; no re-render until release, which would drop the drag.
      const w = document.createElement('div'); w.className = 'sp-range'
      const i = document.createElement('input'); i.type = 'range'; i.min = String(f.min); i.max = String(f.max); i.step = String(f.step ?? 1); i.value = String(v)
      const out = document.createElement('output'); out.textContent = v + (f.unit ?? '')
      i.oninput = () => { Object.assign(settings, sanitize({ ...settings, [f.key]: Number(i.value) })); out.textContent = (settings as any)[f.key] + (f.unit ?? ''); onChange() }
      i.onchange = () => render()
      w.append(i, out); return w
    }
    const i = document.createElement('input'); i.className = 'sp-input'; i.value = String(v)
    if (f.type === 'number') { i.type = 'number'; i.min = String(f.min); i.max = String(f.max); i.step = String(f.step ?? 1) }
    i.onchange = () => set(f.key, f.type === 'number' ? Number(i.value) : i.value)
    return i
  }
  const appearance = (): HTMLElement => {
    const wrap = document.createElement('div')
    const grid = document.createElement('div'); grid.className = 'theme-grid'
    for (const t of THEMES) {
      const c = document.createElement('button'); c.className = 'theme-card' + (settings.theme === t.id ? ' on' : ''); c.title = t.name
      c.innerHTML = `<div class="tc-prev" style="background:${t.ui.window}"><div class="tc-side" style="background:${t.ui.card};border-color:${t.ui.border}"></div>
        <div class="tc-ed" style="background:${t.ui.card};border-color:${t.ui.border}">
          <i style="background:#${t.ed.keyword};width:34%"></i><i style="background:#${t.ed.string};width:52%"></i><i style="background:#${t.ed.type};width:26%"></i><i style="background:#${t.ed.comment};width:44%"></i>
        </div><b style="background:${t.ui.accent}"></b></div><div class="tc-name"></div>`
      ;(c.querySelector('.tc-name') as HTMLElement).textContent = t.name
      c.onclick = () => set('theme', t.id)
      grid.appendChild(c)
    }
    wrap.appendChild(grid)
    const sw = document.createElement('div'); sw.className = 'accent-row'
    const def = document.createElement('button'); def.className = 'accent-sw def' + (settings.accent === '' ? ' on' : ''); def.textContent = 'Theme'; def.onclick = () => set('accent', '')
    sw.appendChild(def)
    for (const a of ACCENTS) {
      const b = document.createElement('button'); b.className = 'accent-sw' + (settings.accent.toLowerCase() === a ? ' on' : ''); b.style.background = a; b.title = a
      b.onclick = () => set('accent', a); sw.appendChild(b)
    }
    const pick = document.createElement('input'); pick.type = 'color'; pick.value = settings.accent || '#3574f0'; pick.title = 'Custom accent'; pick.className = 'accent-pick'
    pick.onchange = () => set('accent', pick.value); sw.appendChild(pick)
    wrap.appendChild(row('Accent colour', 'Used for selections, links and the Claude button.', sw))
    return wrap
  }
  // Updates: this version, the newest release, and the buttons to check, install or open the release page.
  const updates = (): HTMLElement => {
    const wrap = document.createElement('div')
    const i = upd.info
    // Not from inside this render: the check reports straight away, which draws the page again.
    if (settings.checkUpdates && !i && !upd.checking) setTimeout(() => void checkUpdate(), 0)
    const status = upd.checking ? 'Checking…' : !i ? 'Not checked yet.' : i.error ? `Could not check: ${i.error}.` : i.newer ? `Version ${i.latest} is available.` : 'Up to date.'
    const acts = document.createElement('div'); acts.className = 'upd-actions'
    const btn = (label: string, run: () => void, accent = false) => {
      const b = document.createElement('button'); b.className = 'chip' + (accent ? ' accent' : ''); b.textContent = label; b.onclick = run; acts.appendChild(b); return b
    }
    btn('Check now', () => void checkUpdate(true)).disabled = upd.checking || upd.busy
    if (i?.newer) {
      if (i.canInstall) btn('Update now', () => void installUpdate(), true).disabled = upd.busy
      btn('Release page', () => window.api.updateOpenPage?.())
    }
    const why = i?.newer && !i.canInstall && i.why ? ` ${i.why}` : ''
    wrap.appendChild(row(`Forge ${upd.current}`, status + why + (i?.newer && i.canInstall ? ' Forge restarts to install it, which ends its terminals and Claude sessions: save your work in every window first.' : ''), acts))
    if (upd.msg) { const m = document.createElement('div'); m.className = 'upd-msg'; m.textContent = upd.msg; wrap.appendChild(m) }
    if (i?.newer && i.notes) { const n = document.createElement('div'); n.className = 'upd-notes'; n.textContent = i.notes; wrap.appendChild(n) }
    return wrap
  }

  function render(): void {
    const q = search.value.trim().toLowerCase()
    groupsEl.innerHTML = ''
    for (const g of GROUPS) {
      const b = document.createElement('button'); b.className = 'sp-group' + (!q && g === group ? ' on' : ''); b.textContent = g
      b.onclick = () => { search.value = ''; group = g; render() }
      groupsEl.appendChild(b)
    }
    const y = body.scrollTop
    body.innerHTML = ''
    title.textContent = q ? `Results for “${search.value.trim()}”` : group
    const fields = SCHEMA.filter((f) => GROUPS.includes(f.group) && (q ? (f.label + ' ' + (f.desc ?? '') + ' ' + f.group).toLowerCase().includes(q) : f.group === group))
    if (!q && group === 'Appearance') body.appendChild(appearance())
    if (q && 'theme appearance accent colour color'.includes(q)) body.appendChild(appearance())
    if (!q && group === 'Updates') body.appendChild(updates())
    for (const f of fields) body.appendChild(row(f.label, f.desc, control(f)))
    if (!body.children.length) body.innerHTML = '<div class="dbg-empty">No settings match.</div>'
    body.scrollTop = y
  }
  // The download's progress and a finished check arrive while the page is open.
  const offUpdate = onUpdateChange(() => { if (group === 'Updates' && !search.value.trim()) render() })
  const close = () => { offUpdate(); back.remove() }
  search.oninput = render
  ;(back.querySelector('.sp-close') as HTMLElement).onclick = close
  ;(back.querySelector('.sp-reset') as HTMLElement).onclick = () => { Object.assign(settings, DEFAULTS); onChange(); render() }
  back.onmousedown = (e) => { if (e.target === back) close() }
  back.onkeydown = (e) => { if (e.key === 'Escape') close() }
  document.body.appendChild(back); render(); page.focus()
}
