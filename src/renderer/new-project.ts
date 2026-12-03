// New Project dialog: pick a name, a location and a template; creates the folder and returns it for the caller to open.
// Works on top of the existing bridge (mkdir / writeFile / taskRun / gitInit), so both shells get it with no backend changes.
const api = window.api

type Made = { open?: string } // file to show once the project is open, relative to the project folder
type Ctx = { name: string; parent: string; dir: string; sep: string }
type Template = { id: string; label: string; desc: string; ignore?: string; make: (c: Ctx) => Promise<Made> }
export type NewProject = { dir: string; parent: string; open?: string; template: string; git: boolean; note?: string }

// ----- running a command to completion (task events carry no promise, and may arrive before the id is known) -----
const outs = new Map<number, string>()
const exits = new Map<number, number | null>()
const waiters = new Map<number, () => void>()
let collecting = 0
api.onTaskData((id, d) => { if (collecting) outs.set(id, (outs.get(id) ?? '') + d) })
api.onTaskExit((id, code) => { if (collecting) { exits.set(id, code); waiters.get(id)?.() } })
async function run(command: string, cwd: string): Promise<{ code: number | null; out: string }> {
  collecting++
  try {
    const id = await api.taskRun(command, cwd)
    if (!exits.has(id)) await new Promise<void>((res) => waiters.set(id, res))
    return { code: exits.get(id) ?? null, out: (outs.get(id) ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim() }
  } finally {
    if (--collecting === 0) { outs.clear(); exits.clear(); waiters.clear() }
  }
}

async function write(c: Ctx, files: Record<string, string>): Promise<void> {
  const fail = (e: string | null) => { if (e) throw new Error(e) }
  fail(await api.mkdir(c.dir))
  const made = new Set<string>()
  for (const [rel, text] of Object.entries(files)) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) {
      const sub = c.dir + c.sep + parts.slice(0, i).join(c.sep)
      if (!made.has(sub)) { made.add(sub); fail(await api.mkdir(sub)) }
    }
    await api.writeFile(c.dir + c.sep + parts.join(c.sep), text)
  }
}

// `dotnet new` picks the target framework of the installed SDK, which a hand-written .csproj could not know.
const dotnet = (kind: string, open: string) => async (c: Ctx): Promise<Made> => {
  const r = await run(`dotnet new ${kind} -n "${c.name}" -o "${c.name}"`, c.parent)
  if (r.code !== 0) {
    const missing = r.code === 127 || r.code === 9009 || /not found|not recognized|Failed to start/i.test(r.out)
    throw new Error(missing ? 'The .NET SDK was not found. Install it from https://dotnet.microsoft.com/download, then try again.' : r.out || `dotnet new failed (code ${r.code})`)
  }
  return { open }
}

const TEMPLATES: Template[] = [
  { id: 'empty', label: 'Empty project', desc: 'A folder with a README', ignore: '.DS_Store\n',
    make: async (c) => { await write(c, { 'README.md': `# ${c.name}\n` }); return { open: 'README.md' } } },
  { id: 'cs-console', label: 'C# console app', desc: 'dotnet new console', ignore: 'bin/\nobj/\n.vs/\n*.user\n.DS_Store\n', make: dotnet('console', 'Program.cs') },
  { id: 'cs-lib', label: 'C# class library', desc: 'dotnet new classlib', ignore: 'bin/\nobj/\n.vs/\n*.user\n.DS_Store\n', make: dotnet('classlib', 'Class1.cs') },
  { id: 'cpp', label: 'C++ app (CMake)', desc: 'CMakeLists.txt and src/main.cpp, C++20', ignore: 'build/\n.DS_Store\n',
    make: async (c) => {
      const target = c.name.replace(/[^A-Za-z0-9_]/g, '_')
      await write(c, {
        // compile_commands.json is what clangd reads, so IntelliSense works after the first configure.
        'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)\nproject(${target} LANGUAGES CXX)\n\nset(CMAKE_CXX_STANDARD 20)\nset(CMAKE_CXX_STANDARD_REQUIRED ON)\nset(CMAKE_EXPORT_COMPILE_COMMANDS ON)\n\nadd_executable(${target} src/main.cpp)\n`,
        'src/main.cpp': `#include <iostream>\n\nint main() {\n    std::cout << "Hello from ${c.name}!\\n";\n    return 0;\n}\n`
      })
      return { open: 'src/main.cpp' }
    } }
]

function nameError(name: string): string {
  if (!name) return 'Enter a project name'
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(name)) return 'Use letters, numbers, spaces, dots, dashes and underscores, starting with a letter or number'
  if (/[ .]$/.test(name)) return 'The name cannot end with a space or a dot'
  if (name.length > 100) return 'That name is too long'
  return ''
}

/** Shows the dialog and creates the project. Resolves with the new folder, or null when cancelled. */
export function newProjectDialog(defaults: { parent: string; template?: string; git?: boolean }): Promise<NewProject | null> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back np-back'
    back.innerHTML = `<div class="modal np"><div class="modal-title">New project</div>
      <label class="np-field"><span>Name</span><input class="modal-input np-name" spellcheck="false" autocomplete="off" placeholder="my-project"></label>
      <label class="np-field"><span>Location</span><div class="np-loc"><input class="modal-input np-parent" spellcheck="false" autocomplete="off" placeholder="Folder to create it in"><button class="chip np-browse" type="button">Browse…</button></div></label>
      <div class="np-field"><span>Template</span><div class="np-templates" role="radiogroup"></div></div>
      <label class="np-check"><input type="checkbox" class="np-git"> Create a Git repository</label>
      <div class="np-msg"></div>
      <div class="modal-actions"><button class="chip cancel" type="button">Cancel</button><button class="chip accent ok" type="button">Create</button></div></div>`
    const q = <T extends HTMLElement>(s: string) => back.querySelector(s) as T
    const name = q<HTMLInputElement>('.np-name'), parent = q<HTMLInputElement>('.np-parent'), gitBox = q<HTMLInputElement>('.np-git')
    const msg = q('.np-msg'), ok = q<HTMLButtonElement>('.ok'), list = q('.np-templates')
    parent.value = defaults.parent
    gitBox.checked = defaults.git ?? true
    let template = TEMPLATES.find((t) => t.id === defaults.template) ?? TEMPLATES[0]
    let busy = false, touched = false

    for (const t of TEMPLATES) {
      const b = document.createElement('button')
      b.type = 'button'; b.className = 'np-tpl'; b.setAttribute('role', 'radio'); b.dataset.id = t.id
      b.innerHTML = '<span class="np-tname"></span><span class="np-tdesc"></span>'
      ;(b.children[0] as HTMLElement).textContent = t.label; (b.children[1] as HTMLElement).textContent = t.desc
      b.onclick = () => { if (busy) return; template = t; update() }
      list.appendChild(b)
    }

    const sepOf = (p: string) => (p.includes('\\') ? '\\' : '/')
    const target = () => {
      const p = parent.value.trim().replace(/(?!^)[\\/]+$/, ''), n = name.value.trim()
      return { p, n, dir: p + (/[\\/]$/.test(p) ? '' : sepOf(p)) + n }
    }
    function check(): string {
      const { p, n } = target()
      const e = nameError(n)
      if (e) return e
      if (!p) return 'Choose where to create the project'
      if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p)) return 'The location must be a full path'
      return ''
    }
    function update(): void {
      list.querySelectorAll<HTMLElement>('.np-tpl').forEach((b) => { const on = b.dataset.id === template.id; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)) })
      if (busy) return
      const e = check()
      ok.disabled = !!e
      msg.classList.toggle('err', touched && !!e)
      msg.textContent = e ? (touched ? e : '') : `Creates ${target().dir}`
    }
    const done = (v: NewProject | null) => { back.remove(); resolve(v) }
    const fail = (text: string) => { busy = false; back.classList.remove('busy'); ok.textContent = 'Create'; update(); ok.disabled = false; msg.classList.add('err'); msg.textContent = text }

    async function create(): Promise<void> {
      touched = true; update()
      if (busy || check()) return
      const { p, n, dir } = target()
      busy = true; back.classList.add('busy'); ok.disabled = true; ok.textContent = 'Creating…'
      msg.classList.remove('err'); msg.textContent = `Creating ${dir}…`
      try {
        if (!(await api.readDir(p).then(() => true, () => false))) return fail('That location does not exist')
        if (await api.pathExists(dir)) return fail(`"${n}" already exists in that location`)
        const sep = sepOf(p)
        const made = await template.make({ name: n, parent: p, dir, sep })
        // Past this point the project exists, so problems are reported but do not stop it from opening.
        const notes: string[] = []
        if (gitBox.checked) {
          if (template.ignore && !(await api.pathExists(dir + sep + '.gitignore'))) await api.writeFile(dir + sep + '.gitignore', template.ignore).catch(() => {})
          const g = await api.gitInit(dir)
          if (!g.ok) notes.push('Git repository not created: ' + (g.err || g.out).trim())
        }
        done({ dir, parent: p, open: made.open ? dir + sep + made.open.split('/').join(sep) : undefined, template: template.id, git: gitBox.checked, note: notes.join(' ') || undefined })
      } catch (e) { fail((e as Error).message || String(e)) }
    }

    q<HTMLButtonElement>('.np-browse').onclick = async () => { if (busy) return; const d = await api.openFolder(); if (d) { parent.value = d; update() } }
    q<HTMLButtonElement>('.cancel').onclick = () => { if (!busy) done(null) }
    ok.onclick = () => void create()
    name.oninput = parent.oninput = () => { touched = true; update() }
    back.onmousedown = (e) => { if (e.target === back && !busy) done(null) }
    back.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); if (!busy) done(null) }
      else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) { e.preventDefault(); void create() }
      else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.target as HTMLElement).closest('.np-tpl') && !busy) {
        e.preventDefault()
        const i = (TEMPLATES.indexOf(template) + (e.key === 'ArrowDown' ? 1 : TEMPLATES.length - 1)) % TEMPLATES.length
        template = TEMPLATES[i]; update(); (list.children[i] as HTMLElement).focus()
      }
      e.stopPropagation() // keep app shortcuts (build, find, …) from firing behind the dialog
    }
    document.body.appendChild(back)
    update()
    name.focus()
  })
}
