// Dock manager: tool windows can be dragged between docks (Rider-style).
// There are three dock groups (left, right, bottom) and each can be split into two panes, so two windows can be visible
// in one group at once. Dragging a tab moves that one window; dragging a rail icon moves every window of that kind.
// A window can also float: it gets its own frame over the rest of the UI that can be moved, resized and docked again.
import { ICONS, icon } from './icons'

export type DockId = 'left' | 'left2' | 'right' | 'right2' | 'bottom' | 'bottom2'
type GroupId = 'left' | 'right' | 'bottom'
export type Place = DockId | 'float'
type Rect = { x: number; y: number; w: number; h: number }
type FloatSaved = Rect & { shown: boolean }
export type WinAction = { icon: string; title: string; run: () => void }
export type ToolWin = {
  id: string
  kind: string // windows of one kind always share a dock
  title: () => string
  icon: string
  el: HTMLElement
  actions?: () => WinAction[]
  closable?: boolean
  onClose?: () => void
  onShow?: () => void
}
export const KINDS = [
  { kind: 'project', title: 'Project', icon: 'folder' },
  { kind: 'git', title: 'Git', icon: 'branch' },
  { kind: 'claude', title: 'Claude', icon: 'claude' },
  { kind: 'terminal', title: 'Terminal', icon: 'terminal' },
  { kind: 'output', title: 'Output', icon: 'output' },
  { kind: 'problems', title: 'Problems', icon: 'alert' },
  { kind: 'search', title: 'Find in Files', icon: 'search' },
  { kind: 'debug', title: 'Debug', icon: 'bug' },
  { kind: 'tests', title: 'Tests', icon: 'flask' },
  { kind: 'outline', title: 'Outline', icon: 'outline' },
  { kind: 'ai', title: 'Local AI', icon: 'sparkle' }
]
const DOCKS: DockId[] = ['left', 'left2', 'right', 'right2', 'bottom', 'bottom2']
const GROUPS: GroupId[] = ['left', 'right', 'bottom']
const groupOf = (d: DockId) => d.replace('2', '') as GroupId
const second = (g: GroupId) => (g + '2') as DockId

export type Layout = {
  dockOfKind: Record<string, Place>
  visible: Record<DockId, boolean>
  size: Record<GroupId, number>
  ratio?: Record<GroupId, number> // share of a group taken by its second pane
  order?: string[] // tool-window kind order (tab order within a dock)
  home?: Record<string, DockId> // where a floating kind docks again (and which rail its icon sits on)
  float?: Record<string, FloatSaved> // last floating frame of each kind
}
const DEFAULT_DOCK: Record<string, DockId> = { project: 'left', git: 'left', claude: 'bottom', terminal: 'bottom', output: 'bottom', problems: 'bottom', search: 'bottom', debug: 'bottom', tests: 'right', outline: 'right', ai: 'bottom2' }
const state = {
  dockOfKind: { ...DEFAULT_DOCK } as Record<string, Place>,
  dockOfWin: {} as Record<string, Place>, // per-window placement, when it differs from its kind's dock (not saved)
  home: { ...DEFAULT_DOCK } as Record<string, DockId>,
  floatOfKind: {} as Record<string, FloatSaved>,
  visible: { left: true, left2: true, right: true, right2: true, bottom: true, bottom2: true } as Record<DockId, boolean>,
  size: { left: 280, right: 320, bottom: 280 } as Record<GroupId, number>,
  ratio: { left: 0.5, right: 0.5, bottom: 0.5 } as Record<GroupId, number>,
  order: KINDS.map((k) => k.kind),
  activeIn: { left: null, left2: null, right: null, right2: null, bottom: null, bottom2: null } as Record<DockId, string | null>
}
const wins = new Map<string, ToolWin>()
// Floating windows, one frame each. Created lazily when a window is floated (or restored floating).
type Float = { frame: HTMLElement; rect: Rect; shown: boolean }
const floats = new Map<string, Float>()
let zTop = 50 // floating frames stack from z-index 50 (below the drop zones, menus and dialogs)
let onChange: () => void = () => {}
let onLayout: () => void = () => {}
let creators: Record<string, () => void> = {}
// A window drag in progress. Done with plain mouse events rather than HTML5 drag-and-drop, which behaves differently in each
// web view (and can leave the drop overlay stuck when the dragged tab is re-rendered mid-drag).
let dragging: { kind: string; id?: string; x: number; y: number; active: boolean } | null = null

const $ = (id: string) => document.getElementById(id) as HTMLElement
const dockEl = (d: DockId) => $('dock-' + d)
const splitEl = (g: GroupId) => $('split-' + g)
const groupEl = (g: GroupId) => $('group-' + g)
const innerSplitEl = (g: GroupId) => $('isplit-' + g)
const paneOf = (w: ToolWin): Place => state.dockOfWin[w.id] ?? state.dockOfKind[w.kind]
// The dock a kind belongs to when it is not floating: where its rail icon sits and where Dock sends it.
const homeOf = (kind: string): DockId => { const p = state.dockOfKind[kind]; return p === 'float' ? state.home[kind] ?? DEFAULT_DOCK[kind] ?? 'bottom' : p }
const bodyEl = (d: DockId) => dockEl(d).querySelector('.dock-body') as HTMLElement
const kindIndex = (kind: string) => state.order.indexOf(kind)
// Windows in a dock are ordered by tool-window kind, then by creation order (sort is stable).
const winsIn = (d: DockId) =>
  [...wins.values()].filter((w) => paneOf(w) === d).sort((a, b) => kindIndex(a.kind) - kindIndex(b.kind))
const activeWin = (d: DockId) => (state.activeIn[d] ? wins.get(state.activeIn[d]!) : undefined)

export function initDocks(opts: { onChange: () => void; onLayout: () => void; creators: Record<string, () => void> }): void {
  onChange = opts.onChange; onLayout = opts.onLayout; creators = opts.creators
  const zones = $('drop-zones')
  for (const d of DOCKS) {
    dockEl(d).innerHTML = `<div class="tw-header"><div class="dock-tabs"></div><span class="spacer"></span><span class="dock-actions"></span>
      <button class="icon-btn small dock-float" title="Float">${ICONS.float}</button>
      <button class="icon-btn small dock-hide" title="Hide">${ICONS.minus}</button></div><div class="dock-body"></div>`
    ;(dockEl(d).querySelector('.dock-hide') as HTMLElement).onclick = () => hideDock(d)
    ;(dockEl(d).querySelector('.dock-float') as HTMLElement).onclick = () => { const id = state.activeIn[d]; if (id) moveWin(id, 'float') }
    new ResizeObserver(() => onLayout()).observe(bodyEl(d))
  }
  // window dragging
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return
    if (e.buttons === 0) { endDrag(); return } // the button was released somewhere we did not see
    if (!dragging.active) {
      if (Math.hypot(e.clientX - dragging.x, e.clientY - dragging.y) < 6) return
      dragging.active = true
      zones.hidden = false
      document.body.classList.add('dragging-win')
      ghost.textContent = dragging.id ? wins.get(dragging.id)?.title() ?? '' : KINDS.find((k) => k.kind === dragging!.kind)?.title ?? ''
      ghost.hidden = false
    }
    ghost.style.left = e.clientX + 12 + 'px'; ghost.style.top = e.clientY + 14 + 'px'
    clearMarks()
    const h = hit(e.clientX, e.clientY)
    if (h?.tab) h.tab.classList.add(h.where === 'before' ? 'drop-before' : 'drop-after')
    else if (h?.zone) h.zone.classList.add('over')
  })
  window.addEventListener('mouseup', (e) => {
    const k = dragging
    if (!k) return
    const h = k.active ? hit(e.clientX, e.clientY) : null
    if (k.active) { suppressClick = true; setTimeout(() => (suppressClick = false), 0) }
    endDrag()
    if (!h) return
    if (h.tab) {
      const target = wins.get(h.tab.dataset.win!)
      if (target && target.id !== k.id) reorderKind(k.kind, target, h.where!, k.id)
    } else if (h.zone) {
      const at = { x: e.clientX, y: e.clientY }
      if (k.id) moveWin(k.id, h.zone.dataset.dock as Place, at)
      else moveKind(k.kind, h.zone.dataset.dock as Place, at)
    }
  })
  window.addEventListener('resize', () => { for (const f of floats.values()) { f.rect = clampRect(f.rect); applyRect(f) } })
  // A click that ends a drag must not also activate whatever is under the cursor.
  window.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault() } }, true)
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dragging) endDrag() })
  window.addEventListener('blur', endDrag)
  // splitters
  const rail = (id: string) => $(id).offsetWidth
  split('left', (e) => (state.size.left = clamp(e.clientX - rail('rail-left'), 160, window.innerWidth - 400)))
  split('right', (e) => (state.size.right = clamp(window.innerWidth - e.clientX - rail('rail-right') - 6, 160, window.innerWidth - 400)))
  split('bottom', (e) => (state.size.bottom = clamp(window.innerHeight - e.clientY - $('status').offsetHeight - 2, 80, window.innerHeight - 200)))
  // dividers between the two panes of a group
  for (const g of GROUPS) {
    drag(innerSplitEl(g), (e) => {
      const r = groupEl(g).getBoundingClientRect()
      state.ratio[g] = clamp(g === 'bottom' ? (r.right - e.clientX) / r.width : (r.bottom - e.clientY) / r.height, 0.15, 0.85)
      applyRatio(g)
    })
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi))
function split(d: GroupId, update: (e: MouseEvent) => void): void { drag(splitEl(d), (e) => { update(e); applySize(d) }) }
function applyRatio(g: GroupId): void {
  const a = dockEl(g), b = dockEl(second(g))
  const both = a.style.display !== 'none' && b.style.display !== 'none'
  a.style.flex = '1 1 0'
  b.style.flex = both ? `0 0 calc(${(state.ratio[g] * 100).toFixed(2)}% - var(--gap) / 2)` : '1 1 0'
}
function drag(el: HTMLElement, onMove: (e: MouseEvent) => void): void {
  el.addEventListener('mousedown', (down) => {
    down.preventDefault()
    document.body.classList.add('dragging-split'); el.classList.add('dragging')
    const move = (e: MouseEvent) => { onMove(e) }
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      document.body.classList.remove('dragging-split'); el.classList.remove('dragging')
      onChange()
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  })
}
function applySize(d: GroupId): void {
  const el = groupEl(d)
  if (d === 'bottom') el.style.height = state.size.bottom + 'px'
  else el.style.width = state.size[d] + 'px'
}

let suppressClick = false
const ghost = document.createElement('div')
ghost.className = 'drag-ghost'; ghost.hidden = true
document.body.appendChild(ghost)
function armDrag(el: HTMLElement, kind: string, id?: string): void {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.tclose')) return
    dragging = { kind, id, x: e.clientX, y: e.clientY, active: false }
  })
}
const inside = (r: DOMRect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
// What is under the cursor: a dock tab (drop before/after it) takes priority over the big drop zones.
function hit(x: number, y: number): { tab?: HTMLElement; where?: 'before' | 'after'; zone?: HTMLElement } | null {
  for (const tab of document.querySelectorAll<HTMLElement>('.dock .dock-tabs .tab[data-win]')) {
    const r = tab.getBoundingClientRect()
    // Tabs scrolled out of a narrow pane still have a rectangle, so also require the cursor to be inside the visible strip.
    if (r.width && inside(r, x, y) && inside(tab.parentElement!.getBoundingClientRect(), x, y)) return tab.dataset.win === dragging?.id ? null : { tab, where: x < r.left + r.width / 2 ? 'before' : 'after' }
  }
  const zone = zoneAt(x, y)
  return zone ? { zone } : null
}
function zoneAt(x: number, y: number): HTMLElement | null {
  for (const zone of $('drop-zones').querySelectorAll<HTMLElement>('.dz')) {
    const r = zone.getBoundingClientRect()
    if (r.width && inside(r, x, y)) return zone
  }
  return null
}
function clearMarks(): void {
  document.querySelectorAll('.dz.over').forEach((z) => z.classList.remove('over'))
  document.querySelectorAll('.tab.drop-before, .tab.drop-after').forEach((t) => t.classList.remove('drop-before', 'drop-after'))
}
function endDrag(): void {
  dragging = null
  $('drop-zones').hidden = true
  ghost.hidden = true
  document.body.classList.remove('dragging-win')
  clearMarks()
}

export function registerWindow(w: ToolWin): void { wins.set(w.id, w) }
export function unregisterWindow(id: string): void { wins.delete(id); delete state.dockOfWin[id]; renderDocks() }

export function activateWindow(id: string): void {
  const w = wins.get(id)
  if (!w) return
  const d = paneOf(w)
  if (d === 'float') { const f = ensureFloat(w); f.shown = true; front(f); remember(w) }
  else { state.activeIn[d] = id; state.visible[d] = true }
  renderDocks()
  w.onShow?.()
  onChange()
}
export function hideDock(d: DockId): void { state.visible[d] = false; renderDocks(); onChange() }
const lastOfKind = (kind: string) => [...wins.values()].reverse().find((w) => w.kind === kind)

export function toggleKind(kind: string): void {
  const w = lastOfKind(kind)
  if (!w) { creators[kind]?.(); return }
  const d = paneOf(w)
  if (d === 'float') {
    const f = floats.get(w.id)
    if (f?.shown && Number(f.frame.style.zIndex) === zTop) hideFloat(w.id)
    else activateWindow(w.id)
  } else if (state.visible[d] && activeWin(d)?.kind === kind) hideDock(d)
  else activateWindow(w.id)
}
// Move one window. Its kind follows it when it is the only window of that kind (or all of them end up together),
// so new windows of that kind open where the user last put them.
// `at` is the cursor position when the window was dropped, so a newly floating frame appears under it.
export function moveWin(id: string, dock: Place, at?: { x: number; y: number }): void {
  const w = wins.get(id)
  if (!w) return
  const same = [...wins.values()].filter((x) => x.kind === w.kind)
  const kindWas = state.dockOfKind[w.kind]
  state.dockOfWin[id] = dock
  if (same.every((x) => paneOf(x) === dock)) { state.dockOfKind[w.kind] = dock; for (const x of same) delete state.dockOfWin[x.id] }
  if (state.dockOfKind[w.kind] === 'float' && kindWas !== 'float') state.home[w.kind] = kindWas
  if (dock === 'float') { const f = ensureFloat(w, at); f.shown = true; front(f); remember(w) }
  else { state.visible[dock] = true; state.activeIn[dock] = id }
  renderDocks()
  w.onShow?.()
  onChange()
}
export function moveKind(kind: string, dock: Place, at?: { x: number; y: number }): void {
  const was = state.dockOfKind[kind]
  for (const w of wins.values()) if (w.kind === kind) delete state.dockOfWin[w.id]
  state.dockOfKind[kind] = dock
  if (dock === 'float' && was !== 'float') state.home[kind] = was
  const w = lastOfKind(kind)
  if (dock === 'float') {
    let i = 0
    for (const x of wins.values()) {
      if (x.kind !== kind) continue
      const f = ensureFloat(x, at && { x: at.x + i * 28, y: at.y + i * 28 }); i++
      f.shown = true; front(f); remember(x)
    }
  } else {
    state.visible[dock] = true
    if (w) state.activeIn[dock] = w.id
  }
  renderDocks()
  w?.onShow?.()
  onChange()
}

// Put `kind` before/after `target` in the tab order, moving it into target's dock if needed.
function reorderKind(kind: string, target: ToolWin, where: 'before' | 'after', id?: string): void {
  const dock = paneOf(target)
  if (kind !== target.kind) {
    state.order = state.order.filter((k) => k !== kind)
    const i = state.order.indexOf(target.kind)
    state.order.splice(where === 'before' ? i : i + 1, 0, kind)
  }
  if (id) moveWin(id, dock)
  else moveKind(kind, dock)
}

// ---------- floating windows ----------
const MIN_W = 240, MIN_H = 120
const topLimit = () => $('toolbar').getBoundingClientRect().bottom // never under the title bar (it is the window's drag region)
// Keep a frame's size sane and enough of its header on screen to grab it again.
function clampRect(r: Rect): Rect {
  const top = topLimit()
  const w = clamp(r.w, MIN_W, Math.max(MIN_W, window.innerWidth - 16))
  const h = clamp(r.h, MIN_H, Math.max(MIN_H, window.innerHeight - top - 8))
  return { w, h, x: clamp(r.x, 100 - w, window.innerWidth - 100), y: clamp(r.y, top, window.innerHeight - 40) }
}
function applyRect(f: Float): void {
  const s = f.frame.style
  s.left = f.rect.x + 'px'; s.top = f.rect.y + 'px'; s.width = f.rect.w + 'px'; s.height = f.rect.h + 'px'
}
function front(f: Float): void {
  if (Number(f.frame.style.zIndex) === zTop) return
  if (zTop >= 95) { // renumber so the stack stays below the drop zones
    zTop = 49
    for (const x of [...floats.values()].sort((a, b) => Number(a.frame.style.zIndex) - Number(b.frame.style.zIndex))) x.frame.style.zIndex = String(++zTop)
  }
  f.frame.style.zIndex = String(++zTop)
}
// Saves where a kind last floated, so it floats there again (also after a restart).
function remember(w: ToolWin): void {
  const f = floats.get(w.id)
  if (f) state.floatOfKind[w.kind] = { ...f.rect, shown: f.shown }
}
function hideFloat(id: string): void {
  const f = floats.get(id), w = wins.get(id)
  if (!f || !w) return
  f.shown = false; remember(w)
  renderDocks(); onChange()
}
function dockAgain(id: string): void {
  const w = wins.get(id)
  if (w) moveWin(id, homeOf(w.kind))
}
function ensureFloat(w: ToolWin, at?: { x: number; y: number }): Float {
  let f = floats.get(w.id)
  if (f) { if (at) { f.rect = clampRect({ ...f.rect, x: at.x - 80, y: at.y - 14 }); applyRect(f) } return f }
  // The kind's saved frame, unless another window of that kind already sits there; otherwise a cascaded default.
  const saved = state.floatOfKind[w.kind]
  const taken = [...floats.keys()].some((id) => wins.get(id)?.kind === w.kind)
  let rect: Rect
  if (saved && !taken) rect = { x: saved.x, y: saved.y, w: saved.w, h: saved.h }
  else {
    const width = saved?.w ?? Math.min(560, Math.round(window.innerWidth * 0.5)), height = saved?.h ?? Math.min(380, Math.round(window.innerHeight * 0.5))
    const n = floats.size % 8
    rect = { w: width, h: height, x: (saved?.x ?? (window.innerWidth - width) / 2) + (saved ? 28 : 0) + n * 28, y: (saved?.y ?? (window.innerHeight - height) / 2) + (saved ? 28 : 0) + n * 28 }
  }
  if (at) { rect.x = at.x - 80; rect.y = at.y - 14 }
  f = { frame: makeFrame(w.id), rect: clampRect(rect), shown: saved && !taken ? saved.shown : true }
  floats.set(w.id, f)
  applyRect(f); front(f)
  return f
}
function makeFrame(id: string): HTMLElement {
  const frame = document.createElement('div')
  frame.className = 'float-win tool-window'
  frame.innerHTML = `<div class="tw-header"><div class="dock-tabs"></div><span class="spacer"></span><span class="dock-actions"></span>
    <button class="icon-btn small fw-dock" title="Dock">${ICONS.dock}</button>
    <button class="icon-btn small dock-hide" title="Hide">${ICONS.minus}</button></div><div class="dock-body"></div>` +
    ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => `<div class="fw-rs fw-${d}" data-dir="${d}"></div>`).join('')
  ;(frame.querySelector('.fw-dock') as HTMLElement).onclick = () => dockAgain(id)
  ;(frame.querySelector('.dock-hide') as HTMLElement).onclick = () => hideFloat(id)
  frame.addEventListener('mousedown', () => { const f = floats.get(id); if (f) front(f) }, true)
  const header = frame.querySelector('.tw-header') as HTMLElement
  header.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, .tclose')) return
    e.preventDefault()
    moveFloat(id, e)
  })
  header.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button, .tclose')) dockAgain(id) })
  for (const h of frame.querySelectorAll<HTMLElement>('.fw-rs')) h.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    resizeFloat(id, h.dataset.dir!, e)
  })
  new ResizeObserver(() => onLayout()).observe(frame.querySelector('.dock-body') as HTMLElement)
  document.body.appendChild(frame)
  return frame
}
// Shared mouse tracking for moving and resizing a frame.
function track(onMove: (e: MouseEvent) => void, onUp: (e: MouseEvent) => void, cls: string): void {
  document.body.classList.add('float-busy', cls)
  const move = (e: MouseEvent) => { if (e.buttons === 0) up(e); else onMove(e) }
  const up = (e: MouseEvent) => {
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
    document.body.classList.remove('float-busy', cls)
    onUp(e)
  }
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
}
// Moving a frame shows small docking targets; letting go on one docks the window there.
function moveFloat(id: string, down: MouseEvent): void {
  const f = floats.get(id)
  if (!f) return
  const dx = down.clientX - f.rect.x, dy = down.clientY - f.rect.y
  const zones = $('drop-zones')
  let active = false
  track((e) => {
    if (!active) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return
      active = true
      zones.classList.add('compact'); zones.hidden = false
    }
    f.rect = clampRect({ ...f.rect, x: e.clientX - dx, y: e.clientY - dy }); applyRect(f)
    clearMarks()
    zoneAt(e.clientX, e.clientY)?.classList.add('over')
  }, (e) => {
    // Find the target before hiding the zones: hidden zones have no size, so nothing would match.
    const z = active ? zoneAt(e.clientX, e.clientY)?.dataset.dock as Place | undefined : undefined
    zones.hidden = true; zones.classList.remove('compact'); clearMarks()
    if (!active) return
    if (z && z !== 'float') { moveWin(id, z); return }
    const w = wins.get(id)
    if (w) remember(w)
    onChange()
  }, 'float-moving')
}
function resizeFloat(id: string, dir: string, down: MouseEvent): void {
  const f = floats.get(id)
  if (!f) return
  const start = { ...f.rect }
  track((e) => {
    const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY
    const r = { ...start }
    if (dir.includes('e')) r.w = Math.max(MIN_W, start.w + dx)
    if (dir.includes('s')) r.h = Math.max(MIN_H, start.h + dy)
    if (dir.includes('w')) { r.w = Math.max(MIN_W, start.w - dx); r.x = start.x + start.w - r.w }
    if (dir.includes('n')) { r.h = Math.max(MIN_H, start.h - dy); r.y = start.y + start.h - r.h }
    if (r.y < topLimit()) { r.h -= topLimit() - r.y; r.y = topLimit() }
    f.rect = clampRect(r); applyRect(f)
  }, () => { const w = wins.get(id); if (w) remember(w); onChange() }, 'fw-resize-' + dir)
}
function renderFloats(): void {
  for (const [id, f] of floats) {
    const w = wins.get(id)
    if (w && paneOf(w) === 'float') continue
    if (w) remember(w)
    f.frame.remove(); floats.delete(id)
  }
  for (const w of wins.values()) {
    if (paneOf(w) !== 'float') continue
    const f = ensureFloat(w)
    const tabs = f.frame.querySelector('.dock-tabs') as HTMLElement
    tabs.innerHTML = ''
    tabs.appendChild(makeTab(w, true))
    fillActions(f.frame.querySelector('.dock-actions') as HTMLElement, w)
    const body = f.frame.querySelector('.dock-body') as HTMLElement
    if (w.el.parentElement !== body) body.appendChild(w.el)
    w.el.hidden = false
    f.frame.hidden = !f.shown
  }
}

export function getLayout(): Layout {
  return {
    dockOfKind: { ...state.dockOfKind }, visible: { ...state.visible }, size: { ...state.size }, ratio: { ...state.ratio }, order: [...state.order],
    home: { ...state.home }, float: structuredClone(state.floatOfKind)
  }
}
export function setLayout(l?: Partial<Layout>): void {
  if (!l) return
  for (const [k, v] of Object.entries(l.dockOfKind ?? {})) if ((DOCKS.includes(v as DockId) || v === 'float') && k in state.dockOfKind) state.dockOfKind[k] = v as Place
  for (const [k, v] of Object.entries(l.home ?? {})) if (DOCKS.includes(v as DockId) && k in DEFAULT_DOCK) state.home[k] = v as DockId
  for (const [k, v] of Object.entries(l.float ?? {})) {
    if (!(k in DEFAULT_DOCK) || !v || ![v.x, v.y, v.w, v.h].every((n) => typeof n === 'number' && isFinite(n))) continue
    state.floatOfKind[k] = { x: v.x, y: v.y, w: v.w, h: v.h, shown: v.shown !== false }
  }
  if (Array.isArray(l.order)) {
    const known = new Set(KINDS.map((k) => k.kind))
    const o = l.order.filter((k) => known.has(k))
    state.order = [...o, ...KINDS.map((k) => k.kind).filter((k) => !o.includes(k))]
  }
  for (const d of DOCKS) if (typeof l.visible?.[d] === 'boolean') state.visible[d] = l.visible[d]
  for (const g of GROUPS) {
    if (typeof l.size?.[g] === 'number') state.size[g] = l.size[g]
    const r = l.ratio?.[g]
    if (typeof r === 'number' && r >= 0.15 && r <= 0.85) state.ratio[g] = r
  }
}

export function renderDocks(): void {
  for (const d of DOCKS) {
    const list = winsIn(d)
    if (!list.some((w) => w.id === state.activeIn[d])) state.activeIn[d] = list[0]?.id ?? null
    const show = state.visible[d] && list.length > 0
    dockEl(d).style.display = show ? '' : 'none'

    // tabs
    const tabs = dockEl(d).querySelector('.dock-tabs') as HTMLElement
    tabs.innerHTML = ''
    for (const w of list) tabs.appendChild(makeTab(w, w.id === state.activeIn[d]))
    // actions of the active window
    fillActions(dockEl(d).querySelector('.dock-actions') as HTMLElement, activeWin(d))
    // bodies
    const body = bodyEl(d)
    for (const w of list) {
      if (w.el.parentElement !== body) body.appendChild(w.el)
      w.el.hidden = w.id !== state.activeIn[d]
    }
  }
  for (const g of GROUPS) {
    const a = dockEl(g).style.display !== 'none', b = dockEl(second(g)).style.display !== 'none'
    groupEl(g).style.display = a || b ? '' : 'none'
    splitEl(g).style.display = a || b ? '' : 'none'
    innerSplitEl(g).style.display = a && b ? '' : 'none'
    if (a || b) { applySize(g); applyRatio(g) }
  }
  renderFloats()
  renderRails()
  requestAnimationFrame(onLayout)
}

function makeTab(w: ToolWin, active: boolean): HTMLElement {
  // Number windows across all panes, so two terminals in different panes are still "Terminal 1" and "Terminal 2".
  const sameKind = [...wins.values()].filter((x) => x.kind === w.kind)
  const n = sameKind.indexOf(w) + 1, total = sameKind.length
  const floating = paneOf(w) === 'float'
  const tab = document.createElement('div')
  tab.className = 'tab' + (active ? ' active' : '')
  tab.dataset.win = w.id
  tab.innerHTML = icon(w.icon) + `<span>${esc(w.title())}${total > 1 ? ' ' + n : ''}</span>`
  // A floating window's tab is part of its title bar, which moves the frame instead.
  if (!floating) { tab.onclick = () => activateWindow(w.id); armDrag(tab, w.kind, w.id) }
  tab.onauxclick = (e) => { if (e.button === 1 && w.closable) w.onClose?.() }
  if (w.closable) {
    const x = document.createElement('span')
    x.className = 'tclose'; x.innerHTML = ICONS.close; x.title = 'Close'
    x.onclick = (e) => { e.stopPropagation(); w.onClose?.() }
    tab.appendChild(x)
  }
  return tab
}
function fillActions(acts: HTMLElement, w?: ToolWin): void {
  acts.innerHTML = ''
  for (const a of w?.actions?.() ?? []) {
    const b = document.createElement('button')
    b.className = 'icon-btn small'; b.title = a.title; b.innerHTML = ICONS[a.icon] ?? ''
    b.onclick = a.run
    acts.appendChild(b)
  }
}

function renderRails(): void {
  const lt = $('rail-left-top'), lb = $('rail-left-bottom'), rt = $('rail-right-top')
  for (const g of [lt, lb, rt]) g.innerHTML = ''
  for (const k of state.order.map((o) => KINDS.find((x) => x.kind === o)!)) {
    const d = groupOf(homeOf(k.kind))
    const btn = document.createElement('button')
    btn.className = 'rail-btn'
    btn.title = k.title
    btn.innerHTML = ICONS[k.icon]
    armDrag(btn, k.kind)
    const showing = DOCKS.some((p) => state.visible[p] && activeWin(p)?.kind === k.kind) ||
      [...floats].some(([id, f]) => f.shown && wins.get(id)?.kind === k.kind)
    btn.classList.toggle('active', showing)
    btn.onclick = () => toggleKind(k.kind)
    ;(d === 'left' ? lt : d === 'bottom' ? lb : rt).appendChild(btn)
  }
  $('rail-right').style.display = rt.childElementCount ? '' : 'none'
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
