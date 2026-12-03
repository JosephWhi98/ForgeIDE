// Small themed UI helpers: context menu and a text prompt (Electron has no window.prompt).
export type MenuItem = { label: string; run?: () => void; danger?: boolean; sep?: boolean; disabled?: boolean }

let openMenu: HTMLElement | null = null
export function closeMenu(): void { openMenu?.remove(); openMenu = null }

export function showMenu(x: number, y: number, items: MenuItem[]): void {
  closeMenu()
  const m = document.createElement('div')
  m.className = 'ctxmenu'
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'ctx-sep'; m.appendChild(s); continue }
    const r = document.createElement('div')
    r.className = 'ctx-item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '')
    r.textContent = it.label
    r.onclick = () => { if (it.disabled) return; closeMenu(); it.run?.() }
    m.appendChild(r)
  }
  showPopup(m, x, y)
}
// Shows any element as a dismissable popup (closed by an outside click, Escape or window blur, like the context menu).
export function showPopup(m: HTMLElement, x: number, y: number, opts: { alignRight?: boolean } = {}): void {
  closeMenu()
  document.body.appendChild(m)
  const w = m.offsetWidth, h = m.offsetHeight
  if (opts.alignRight) x -= w
  m.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px'
  m.style.top = Math.max(4, Math.min(y, innerHeight - h - 4)) + 'px'
  openMenu = m
}
window.addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target as Node)) closeMenu() }, true)
window.addEventListener('blur', closeMenu)
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu() })

export function promptText(title: string, value = '', opts: { confirm?: string; selectStem?: boolean } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    back.innerHTML = `<div class="modal"><div class="modal-title"></div><input class="modal-input" spellcheck="false" /><div class="modal-actions"><button class="chip cancel">Cancel</button><button class="chip accent ok"></button></div></div>`
    ;(back.querySelector('.modal-title') as HTMLElement).textContent = title
    const input = back.querySelector('input') as HTMLInputElement
    const ok = back.querySelector('.ok') as HTMLButtonElement
    ok.textContent = opts.confirm ?? 'OK'
    input.value = value
    const done = (v: string | null) => { back.remove(); resolve(v) }
    ;(back.querySelector('.cancel') as HTMLElement).onclick = () => done(null)
    ok.onclick = () => done(input.value.trim() || null)
    back.onmousedown = (e) => { if (e.target === back) done(null) }
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); ok.click() }
      else if (e.key === 'Escape') { e.preventDefault(); done(null) }
      e.stopPropagation()
    }
    document.body.appendChild(back)
    input.focus()
    const dot = value.lastIndexOf('.')
    if (opts.selectStem && dot > 0) input.setSelectionRange(0, dot); else input.select()
  })
}

export function confirmBox(title: string, detail: string, confirm = 'Delete'): Promise<boolean> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    back.innerHTML = `<div class="modal"><div class="modal-title"></div><div class="modal-detail"></div><div class="modal-actions"><button class="chip cancel">Cancel</button><button class="chip accent ok"></button></div></div>`
    ;(back.querySelector('.modal-title') as HTMLElement).textContent = title
    ;(back.querySelector('.modal-detail') as HTMLElement).textContent = detail
    const ok = back.querySelector('.ok') as HTMLButtonElement
    ok.textContent = confirm
    const done = (v: boolean) => { back.remove(); resolve(v) }
    ;(back.querySelector('.cancel') as HTMLElement).onclick = () => done(false)
    ok.onclick = () => done(true)
    back.onkeydown = (e) => { if (e.key === 'Escape') done(false); if (e.key === 'Enter') done(true) }
    document.body.appendChild(back)
    back.tabIndex = -1; ok.focus()
  })
}
