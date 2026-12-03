// The files a project's build actually compiles, read from its .sln/.slnx + MSBuild project files and its CMakeLists.txt.
// Drives the explorer's "Scripts" filter so it lists real sources instead of every file with a code extension.
// Paths are matched against the explorer's file index (`paths`), so results are always existing files inside the
// workspace and outside generated folders (bin, obj, build, Library, ...).
import type { Api, SolNode } from '../preload'

export type ProjectSources = { files: Set<string>; origin: string[] } // files holds sourceKey() values

export const sourceKey = (p: string) => p.replace(/\\/g, '/').toLowerCase()
const HEADER = /\.(h|hh|hpp|hxx|inl|ipp|tpp)$/i
const C_SOURCE = /\.(c|cc|cpp|cxx|c\+\+|m|mm|cu)$/i
// add_subdirectory() into these is third-party code, not the user's.
const VENDOR = /(^|\/)(external|extern|third[_-]?party|3rdparty|vendor|vendored|deps|_deps|submodules)(\/|$)/i

const isAbs = (p: string) => /^([\\/]|[A-Za-z]:[\\/])/.test(p)
const dirOf = (p: string) => p.replace(/\/[^/]*$/, '')
const baseName = (p: string) => p.replace(/^.*[\\/]/, '')
const under = (k: string, dirKey: string) => k === dirKey || k.startsWith(dirKey + '/')
/** Joins `rel` onto `dir` (either may use \ or /), collapsing . and .. ; returns a /-separated path. */
function resolve(dir: string, rel: string): string {
  const out: string[] = []
  for (const s of (isAbs(rel) ? rel : dir + '/' + rel).replace(/\\/g, '/').split('/')) {
    if (s === '.' || (s === '' && out.length)) continue
    if (s === '..') { if (out.length > 1) out.pop() } else out.push(s)
  }
  return out.join('/')
}
/** MSBuild/CMake style glob (absolute, / or \) to a regex over sourceKey()s. `recurse` = CMake GLOB_RECURSE semantics. */
function globRegex(pattern: string, recurse = false): RegExp {
  let p = pattern.replace(/\\/g, '/')
  if (recurse) { const i = p.lastIndexOf('/'); p = p.slice(0, i) + '/**/' + p.slice(i + 1) }
  let re = ''
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === '*') {
      if (p[i + 1] !== '*') re += '[^/]*'
      else if (p[i + 2] === '/') { re += '(?:.*/)?'; i += 2 }
      else { re += '.*'; i++ }
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + re + '$', 'i')
}
/** Resolves one path or glob against `dir` and returns the matching indexed files (as keys). */
function match(dir: string, spec: string, all: Map<string, string>, recurse = false): string[] {
  const abs = resolve(dir, spec)
  if (!/[*?]/.test(abs)) { const k = sourceKey(abs); return all.has(k) ? [k] : [] }
  const re = globRegex(abs, recurse)
  return [...all.keys()].filter((k) => re.test(k))
}

// ---------- MSBuild (.csproj / .fsproj / .vbproj / .vcxproj) ----------
const attr = (s: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(s)?.[1]?.replace(/&amp;/g, '&')

async function msbuildSources(api: Api, proj: string, all: Map<string, string>): Promise<string[]> {
  let x = ''
  try { x = await api.readFile(proj) } catch { return [] }
  x = x.replace(/<!--[\s\S]*?-->/g, '')
  const dir = dirOf(proj.replace(/\\/g, '/'))
  const macros = (s: string) => s.replace(/\$\((MSBuildThisFileDirectory|MSBuildProjectDirectory|ProjectDir)\)[\\/]?/g, dir + '/')
  const items = (spec: string) => macros(spec).split(';').map((s) => s.trim()).filter((s) => s && !s.includes('$(') && !s.includes('@('))
    .flatMap((s) => match(dir, s, all))
  const vc = /\.vcxproj$/i.test(proj)
  const out = new Set<string>()
  if (!vc) {
    // SDK-style projects compile every **/*.cs (or .vb) under the project folder unless default items are switched off.
    const sdk = /<Project\b[^>]*\bSdk\s*=/.test(x) || /<(Sdk|Import)\b[^>]*\b(Name|Sdk)\s*=/.test(x)
    const off = (n: string) => new RegExp(`<${n}>\\s*false\\s*</${n}>`, 'i').test(x)
    const lang = /\.csproj$/i.test(proj) ? 'cs' : /\.vbproj$/i.test(proj) ? 'vb' : null
    if (sdk && lang && !off('EnableDefaultItems') && !off('EnableDefaultCompileItems')) for (const k of match(dir, '**/*.' + lang, all)) out.add(k)
  }
  // Explicit items, applied in document order so a later Remove undoes an earlier Include (and vice versa).
  for (const m of x.matchAll(vc ? /<(?:ClCompile|ClInclude)\b([^>]*?)\/?>/g : /<Compile\b([^>]*?)\/?>/g)) {
    const inc = attr(m[1], 'Include'), rem = attr(m[1], 'Remove'), exc = attr(m[1], 'Exclude')
    if (inc) { const ex = new Set(exc ? items(exc) : []); for (const k of items(inc)) if (!ex.has(k)) out.add(k) }
    if (rem) for (const k of items(rem)) out.delete(k)
  }
  return [...out]
}

// ---------- CMake ----------
type Cmd = { name: string; args: string[] }
/** Splits a CMake listfile into commands. Quoted/bracket arguments are kept as single args; comments are dropped. */
function cmakeCommands(text: string): Cmd[] {
  const cmds: Cmd[] = []
  const ident = /([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(/y
  const bracket = /\[(=*)\[/y
  const skipComment = (i: number): number => {
    bracket.lastIndex = i + 1
    const b = bracket.exec(text)
    if (b) { const end = text.indexOf(']' + b[1] + ']', bracket.lastIndex); return end < 0 ? text.length : end + b[1].length + 2 }
    const nl = text.indexOf('\n', i)
    return nl < 0 ? text.length : nl
  }
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '#') { i = skipComment(i); continue }
    ident.lastIndex = i
    const m = /[A-Za-z_]/.test(c) && (i === 0 || !/[A-Za-z0-9_]/.test(text[i - 1])) ? ident.exec(text) : null
    if (!m) { i++; continue }
    i = ident.lastIndex
    const args: string[] = []
    let cur = '', has = false, depth = 0
    const push = () => { if (has) args.push(cur); cur = ''; has = false }
    while (i < text.length) {
      const ch = text[i]
      if (ch === '"') {
        let j = i + 1
        while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j++; cur += text[j++] ?? '' }
        has = true; i = j + 1; continue
      }
      if (ch === '[') {
        bracket.lastIndex = i
        const b = bracket.exec(text)
        if (b) {
          const end = text.indexOf(']' + b[1] + ']', bracket.lastIndex)
          cur += text.slice(bracket.lastIndex, end < 0 ? text.length : end); has = true
          i = end < 0 ? text.length : end + b[1].length + 2; continue
        }
      }
      if (ch === '#') { push(); i = skipComment(i); continue }
      if (ch === '(') { push(); depth++; i++; continue }
      if (ch === ')') { push(); i++; if (depth-- === 0) break; continue }
      if (/\s/.test(ch)) { push(); i++; continue }
      cur += ch; has = true; i++
    }
    cmds.push({ name: m[1].toLowerCase(), args })
  }
  return cmds
}
function expandVars(s: string, vars: Map<string, string>): string {
  for (let guard = 0; guard < 16 && /\$(ENV)?\{[^${}]*\}/.test(s); guard++)
    s = s.replace(/\$ENV\{[^${}]*\}/g, '').replace(/\$\{([^${}]*)\}/g, (_, n: string) => vars.get(n) ?? '')
  return s
}
/** $<BUILD_INTERFACE:x> is the path we want; any other generator expression is dropped. */
const genex = (s: string) => { const b = /^\$<BUILD_INTERFACE:(.*)>$/.exec(s); return b ? b[1] : s.includes('$<') ? '' : s }

async function cmakeSources(api: Api, lists: string, root: string, all: Map<string, string>): Promise<Set<string>> {
  const out = new Set<string>()
  const incDirs = new Set<string>()
  const visited = new Set<string>()
  const rootKey = sourceKey(root)
  const inWorkspace = (p: string) => { const k = sourceKey(p); return under(k, rootKey) && !VENDOR.test(k.slice(rootKey.length)) }
  const top = dirOf(lists.replace(/\\/g, '/'))

  type Scope = { vars: Map<string, string>; parent: Map<string, string> | null; srcDir: string }
  async function run(file: string, sc: Scope): Promise<void> {
    const fk = sourceKey(file)
    if (visited.has(fk) || visited.size > 400) return
    visited.add(fk)
    let text: string
    try { text = await api.readFile(file) } catch { return }
    for (const { name, args: raw } of cmakeCommands(text)) {
      const a = raw.flatMap((x) => expandVars(x, sc.vars).split(';')).map(genex).filter(Boolean)
      const addFiles = (toks: string[]) => { for (const t of toks) for (const k of match(sc.srcDir, t, all)) out.add(k) }
      if (name === 'project' && a[0]) {
        for (const [k, v] of [['PROJECT_NAME', a[0]], ['PROJECT_SOURCE_DIR', sc.srcDir], [a[0] + '_SOURCE_DIR', sc.srcDir]]) sc.vars.set(k, v)
      } else if (name === 'set' && a[0]) {
        let vals = a.slice(1)
        const cache = vals.indexOf('CACHE'); if (cache >= 0) vals = vals.slice(0, cache)
        const toParent = vals.includes('PARENT_SCOPE'); vals = vals.filter((v) => v !== 'PARENT_SCOPE')
        const target = toParent ? sc.parent : sc.vars
        if (target) { if (vals.length) target.set(a[0], vals.join(';')); else target.delete(a[0]) }
      } else if (name === 'list' && a[1]) {
        const op = a[0].toUpperCase(), cur = (sc.vars.get(a[1]) ?? '').split(';').filter(Boolean)
        if (op === 'APPEND') sc.vars.set(a[1], [...cur, ...a.slice(2)].join(';'))
        else if (op === 'PREPEND') sc.vars.set(a[1], [...a.slice(2), ...cur].join(';'))
        else if (op === 'REMOVE_ITEM') { const rm = new Set(a.slice(2)); sc.vars.set(a[1], cur.filter((v) => !rm.has(v)).join(';')) }
      } else if (name === 'file' && /^GLOB(_RECURSE)?$/i.test(a[0] ?? '') && a[1]) {
        const recurse = /RECURSE/i.test(a[0]), found: string[] = []
        for (let i = 2; i < a.length; i++) {
          if (a[i] === 'RELATIVE' || a[i] === 'LIST_DIRECTORIES') { i++; continue }
          if (a[i] === 'CONFIGURE_DEPENDS' || a[i] === 'FOLLOW_SYMLINKS') continue
          for (const k of match(sc.srcDir, a[i], all, recurse)) found.push(all.get(k)!)
        }
        sc.vars.set(a[1], found.join(';'))
      } else if (name === 'aux_source_directory' && a[1]) {
        const d = sourceKey(resolve(sc.srcDir, a[0]))
        const found = [...all.keys()].filter((k) => dirOf(k) === d && C_SOURCE.test(k)).map((k) => all.get(k)!)
        sc.vars.set(a[1], [...(sc.vars.get(a[1]) ?? '').split(';').filter(Boolean), ...found].join(';'))
      } else if (/(^|_)add_(executable|library)$/.test(name) || name === 'target_sources') {
        if (!a.includes('IMPORTED') && !a.includes('ALIAS')) addFiles(a.slice(1))
      } else if (name === 'include_directories' || name === 'target_include_directories') {
        for (const t of a) { const d = resolve(sc.srcDir, t); if (inWorkspace(d) && sourceKey(d) !== rootKey) incDirs.add(sourceKey(d)) }
      } else if (name === 'add_subdirectory' && a[0]) {
        const sub = resolve(sc.srcDir, a[0])
        if (!inWorkspace(sub)) continue
        const vars = new Map(sc.vars)
        vars.set('CMAKE_CURRENT_SOURCE_DIR', sub); vars.set('CMAKE_CURRENT_LIST_DIR', sub)
        await run(sub + '/CMakeLists.txt', { vars, parent: sc.vars, srcDir: sub })
      } else if (name === 'include' && a[0]) {
        const mods = (sc.vars.get('CMAKE_MODULE_PATH') ?? '').split(';').filter(Boolean)
        const cands = [resolve(sc.srcDir, a[0]), ...mods.map((d) => resolve(resolve(sc.srcDir, d), a[0] + '.cmake'))].filter(inWorkspace)
        for (const c of cands) if (all.has(sourceKey(c))) { await run(c, sc); break }
      }
    }
  }
  const vars = new Map<string, string>()
  for (const v of ['CMAKE_SOURCE_DIR', 'CMAKE_CURRENT_SOURCE_DIR', 'CMAKE_CURRENT_LIST_DIR', 'PROJECT_SOURCE_DIR']) vars.set(v, top)
  await run(lists, { vars, parent: null, srcDir: top })

  // What the last configure actually compiled (we always pass CMAKE_EXPORT_COMPILE_COMMANDS=ON).
  for (const b of ['build', 'build-debug', 'out/build', 'cmake-build-debug', 'cmake-build-release']) {
    let db: { file?: string; directory?: string }[]
    try { db = JSON.parse(await api.readFile(top + '/' + b + '/compile_commands.json')) } catch { continue }
    if (Array.isArray(db)) for (const e of db) if (e.file) { const k = sourceKey(resolve(e.directory ?? top, e.file)); if (all.has(k)) out.add(k) }
  }
  // CMake targets rarely list their headers: take headers beside listed sources and in the project's include dirs.
  const srcDirs = new Set([...out].map(dirOf))
  for (const k of all.keys()) {
    if (!HEADER.test(k) || out.has(k)) continue
    const d = dirOf(k)
    if (srcDirs.has(d) || [...incDirs].some((i) => under(d, i))) out.add(k)
  }
  return out
}

/**
 * Sources declared by the workspace's solution/projects and CMake build, or null when there is no project system
 * (or it yields nothing), in which case callers fall back to an extension-based guess.
 */
export async function projectSources(api: Api, root: string, paths: string[]): Promise<ProjectSources | null> {
  const all = new Map<string, string>()
  for (const p of paths) all.set(sourceKey(p), p)
  const files = new Set<string>()
  const origin: string[] = []

  const sol = await api.solutionLoad(root).catch(() => ({ file: undefined, tree: null as SolNode | null }))
  if (sol.tree) {
    const projs: string[] = []
    const walk = (n: SolNode) => { if (n.kind === 'project' && n.path) projs.push(n.path); n.children.forEach(walk) }
    walk(sol.tree)
    const before = files.size
    for (const list of await Promise.all(projs.map((p) => msbuildSources(api, p, all)))) for (const k of list) files.add(k)
    if (files.size > before) origin.push(sol.file ? baseName(sol.file) : projs.length === 1 ? baseName(projs[0]) : `${projs.length} project files`)
  }

  // The top-level CMakeLists.txt, or failing that the ones one folder down.
  const rootKey = sourceKey(root)
  const lists = [...all.keys()].filter((k) => baseName(k) === 'cmakelists.txt')
  const depth = (k: string) => k.slice(rootKey.length + 1).split('/').length
  const shallowest = Math.min(...lists.map(depth))
  for (const k of shallowest <= 2 ? lists.filter((x) => depth(x) === shallowest) : []) {
    const found = await cmakeSources(api, all.get(k)!, root, all)
    for (const f of found) files.add(f)
    if (found.size) origin.push(all.get(k)!.replace(/\\/g, '/').slice(root.replace(/[\\/]+$/, '').length + 1))
  }
  return files.size ? { files, origin } : null
}
