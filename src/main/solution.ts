import { ipcMain } from 'electron'
import { promises as fs } from 'fs'
import { join, dirname, basename, extname } from 'path'

export type SolNode = { id: string; kind: 'solution' | 'folder' | 'project'; name: string; path?: string; children: SolNode[] }
export type SolutionResult = { file?: string; tree: SolNode | null }
export type ProjectInfo = { tfm?: string; outputType?: string; packages: { name: string; version?: string }[]; projects: { name: string; path: string }[] }

const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', '.vs', '.idea', 'out', 'dist', 'build'])
const PROJ_EXT = /\.(csproj|fsproj|vbproj|vcxproj)$/i
const SOLUTION_FOLDER_GUID = '2150E333-8FDC-42A3-9474-1A3956D46DE8'

async function listDir(dir: string) {
  try { return await fs.readdir(dir, { withFileTypes: true }) } catch { return [] }
}

// Finds the shallowest solution file (depth <= 2). Prefers .slnx (newer format) over .sln.
async function findSolutionFile(root: string): Promise<string | null> {
  let level = [root]
  for (let depth = 0; depth <= 2 && level.length; depth++) {
    const next: string[] = []
    const found: string[] = []
    for (const dir of level) {
      for (const e of await listDir(dir)) {
        if (e.isFile() && /\.(slnx|sln)$/i.test(e.name)) found.push(join(dir, e.name))
        else if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.')) next.push(join(dir, e.name))
      }
    }
    if (found.length) return found.sort((a, b) => Number(/\.slnx$/i.test(b)) - Number(/\.slnx$/i.test(a)) || a.localeCompare(b))[0]
    level = next
  }
  return null
}

async function findProjectFiles(root: string, depth = 3): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string, d: number): Promise<void> {
    for (const e of await listDir(dir)) {
      const full = join(dir, e.name)
      if (e.isDirectory()) { if (d < depth && !SKIP.has(e.name) && !e.name.startsWith('.')) await walk(full, d + 1) }
      else if (PROJ_EXT.test(e.name)) out.push(full)
    }
  }
  await walk(root, 0)
  return out
}

const projectNode = (path: string): SolNode => ({ id: path, kind: 'project', name: basename(path, extname(path)), path, children: [] })
const attr = (s: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(s)?.[1]

function sortTree(n: SolNode): void {
  n.children.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  n.children.forEach(sortTree)
}

function parseSln(text: string, file: string): SolNode {
  const dir = dirname(file)
  const rootNode: SolNode = { id: file, kind: 'solution', name: basename(file, extname(file)), path: file, children: [] }
  const byGuid = new Map<string, SolNode>()
  const re = /^Project\("\{([0-9A-Fa-f-]+)\}"\)\s*=\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"\{([0-9A-Fa-f-]+)\}"/gm
  for (let m; (m = re.exec(text)); ) {
    const [, typeGuid, name, rel, guid] = m
    const isFolder = typeGuid.toUpperCase() === SOLUTION_FOLDER_GUID
    const node: SolNode = isFolder
      ? { id: 'slnfolder:' + guid, kind: 'folder', name, children: [] }
      : { ...projectNode(join(dir, rel.replace(/\\/g, '/'))), name }
    byGuid.set(guid.toUpperCase(), node)
  }
  const nested = /\{([0-9A-Fa-f-]+)\}\s*=\s*\{([0-9A-Fa-f-]+)\}/g
  const section = /GlobalSection\(NestedProjects\)[\s\S]*?EndGlobalSection/.exec(text)?.[0] ?? ''
  const hasParent = new Set<string>()
  for (let m; (m = nested.exec(section)); ) {
    const child = byGuid.get(m[1].toUpperCase()), parent = byGuid.get(m[2].toUpperCase())
    if (child && parent) { parent.children.push(child); hasParent.add(m[1].toUpperCase()) }
  }
  for (const [guid, node] of byGuid) if (!hasParent.has(guid)) rootNode.children.push(node)
  return rootNode
}

function parseSlnx(text: string, file: string): SolNode {
  const dir = dirname(file)
  const rootNode: SolNode = { id: file, kind: 'solution', name: basename(file, extname(file)), path: file, children: [] }
  const folders = new Map<string, SolNode>()
  const ensureFolder = (name: string): SolNode => {
    let parent = rootNode, key = '/'
    for (const seg of name.split('/').filter(Boolean)) {
      key += seg + '/'
      let f = folders.get(key)
      if (!f) { f = { id: 'slnxfolder:' + key, kind: 'folder', name: seg, children: [] }; parent.children.push(f); folders.set(key, f) }
      parent = f
    }
    return parent
  }
  let cur = rootNode
  const tag = /<(\/?)(Folder|Project)\b([^>]*?)(\/?)>/g
  for (let m; (m = tag.exec(text)); ) {
    const [, closing, name, attrs, selfClosing] = m
    if (name === 'Folder') {
      cur = closing ? rootNode : ensureFolder(attr(attrs, 'Name') ?? '')
      if (selfClosing) cur = rootNode
    } else if (!closing) {
      const p = attr(attrs, 'Path')
      if (p) cur.children.push(projectNode(join(dir, p.replace(/\\/g, '/'))))
    }
  }
  return rootNode
}

export async function loadSolution(root: string): Promise<SolutionResult> {
  const file = await findSolutionFile(root)
  if (file) {
    try {
      const text = await fs.readFile(file, 'utf8')
      const tree = /\.slnx$/i.test(file) ? parseSlnx(text, file) : parseSln(text, file)
      sortTree(tree)
      return { file, tree }
    } catch { /* fall through to project scan */ }
  }
  const projects = await findProjectFiles(root)
  if (!projects.length) return { tree: null }
  const tree: SolNode = { id: 'proj:' + root, kind: 'solution', name: basename(root), children: projects.map(projectNode) }
  sortTree(tree)
  return { tree }
}

export async function projectInfo(csproj: string): Promise<ProjectInfo> {
  const info: ProjectInfo = { packages: [], projects: [] }
  let x = ''
  try { x = await fs.readFile(csproj, 'utf8') } catch { return info }
  info.tfm = /<TargetFrameworks?>\s*([^<]+?)\s*</.exec(x)?.[1]
  info.outputType = /<OutputType>\s*([^<]+?)\s*</.exec(x)?.[1]
  for (const m of x.matchAll(/<PackageReference\b([^>]*?)\/?>/g)) {
    const name = attr(m[1], 'Include') ?? attr(m[1], 'Update')
    if (name) info.packages.push({ name, version: attr(m[1], 'Version') })
  }
  // Version given as a child element: <PackageReference Include="X"><Version>1.0</Version></PackageReference>
  for (const m of x.matchAll(/<PackageReference\b[^>]*Include="([^"]+)"[^>]*>\s*<Version>([^<]+)</g)) {
    const p = info.packages.find((q) => q.name === m[1]); if (p && !p.version) p.version = m[2]
  }
  for (const m of x.matchAll(/<ProjectReference\b([^>]*?)\/?>/g)) {
    const rel = attr(m[1], 'Include')
    if (rel) info.projects.push({ name: basename(rel.replace(/\\/g, '/'), extname(rel)), path: join(dirname(csproj), rel.replace(/\\/g, '/')) })
  }
  info.packages.sort((a, b) => a.name.localeCompare(b.name))
  info.projects.sort((a, b) => a.name.localeCompare(b.name))
  return info
}

export function registerSolution(): void {
  ipcMain.handle('solution:load', (_e, root: string) => loadSolution(root))
  ipcMain.handle('solution:project', (_e, path: string) => projectInfo(path))
}
