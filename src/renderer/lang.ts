// File name helpers shared by the main window and pop-out windows.
// Values are Monaco language ids: Monaco's own grammars, plus toml, glsl, hlsl, metal, cmake and makefile from languages.ts.
const langByExt: Record<string, string> = {
  // C family
  c: 'c', h: 'cpp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', 'c++': 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', inl: 'cpp', ipp: 'cpp', tpp: 'cpp', ixx: 'cpp', cppm: 'cpp',
  m: 'objective-c', mm: 'objective-c',
  cs: 'csharp', csx: 'csharp', cshtml: 'razor', razor: 'razor', fs: 'fsharp', fsx: 'fsharp', vb: 'vb',
  // Systems and apps
  rs: 'rust', swift: 'swift', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala', dart: 'dart',
  // Web
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less', vue: 'html', svelte: 'html',
  json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json', map: 'json',
  // Scripting
  py: 'python', pyw: 'python', pyi: 'python', rb: 'ruby', php: 'php', pl: 'perl', pm: 'perl', lua: 'lua', r: 'r', jl: 'julia',
  sh: 'shell', bash: 'shell', zsh: 'shell', command: 'shell', fish: 'shell',
  bat: 'bat', cmd: 'bat', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  // Shaders
  hlsl: 'hlsl', hlsli: 'hlsl', fx: 'hlsl', fxh: 'hlsl', cg: 'hlsl', cginc: 'hlsl', shader: 'hlsl', compute: 'hlsl', usf: 'hlsl', ush: 'hlsl',
  glsl: 'glsl', vert: 'glsl', frag: 'glsl', geom: 'glsl', tesc: 'glsl', tese: 'glsl', comp: 'glsl', vs: 'glsl', fsh: 'glsl', vsh: 'glsl',
  rgen: 'glsl', rchit: 'glsl', rmiss: 'glsl', rahit: 'glsl', rint: 'glsl',
  metal: 'metal', wgsl: 'wgsl',
  // Build and config
  toml: 'toml', cmake: 'cmake', mk: 'makefile', mak: 'makefile', yml: 'yaml', yaml: 'yaml', ini: 'ini', cfg: 'ini', conf: 'ini',
  properties: 'ini', editorconfig: 'ini', env: 'ini', gradle: 'kotlin', dockerfile: 'dockerfile', proto: 'protobuf', graphql: 'graphql', gql: 'graphql',
  sql: 'sql', tf: 'hcl', hcl: 'hcl',
  // XML-shaped project files
  xml: 'xml', xaml: 'xml', axaml: 'xml', svg: 'xml', plist: 'xml', csproj: 'xml', fsproj: 'xml', vbproj: 'xml', vcxproj: 'xml', filters: 'xml',
  props: 'xml', targets: 'xml', nuspec: 'xml', resx: 'xml', storyboard: 'xml', xib: 'xml', entitlements: 'xml', xcscheme: 'xml', manifest: 'xml',
  // Text
  md: 'markdown', markdown: 'markdown', mdx: 'mdx', rst: 'restructuredtext', txt: 'plaintext', log: 'plaintext', sln: 'plaintext'
}
// Files known by their whole name (lower case).
const langByName: Record<string, string> = {
  'cmakelists.txt': 'cmake', makefile: 'makefile', gnumakefile: 'makefile', dockerfile: 'dockerfile', containerfile: 'dockerfile',
  'cargo.lock': 'toml', 'pipfile': 'toml', 'gemfile': 'ruby', 'rakefile': 'ruby', 'podfile': 'ruby', 'brewfile': 'ruby', 'vagrantfile': 'ruby',
  '.bashrc': 'shell', '.zshrc': 'shell', '.profile': 'shell', '.bash_profile': 'shell', '.zprofile': 'shell', '.env': 'ini',
  '.gitconfig': 'ini', '.npmrc': 'ini', 'tsconfig.json': 'json', 'jsconfig.json': 'json'
}
export const langFor = (p: string): string => {
  const name = baseName(p).toLowerCase()
  if (langByName[name]) return langByName[name]
  if (/^dockerfile\./.test(name)) return 'dockerfile'
  if (/^\.env\./.test(name)) return 'ini'
  return langByExt[name.includes('.') ? name.split('.').pop()! : ''] ?? 'plaintext'
}
// The languageId a language server expects in textDocument/didOpen, which is sometimes finer than Monaco's
// (TypeScript needs to be told a file holds JSX, clangd that a .mm file is Objective-C++).
export const lspLanguageId = (p: string, monacoId: string): string => {
  const ext = p.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'tsx') return 'typescriptreact'
  if (ext === 'jsx') return 'javascriptreact'
  if (ext === 'mm') return 'objective-cpp'
  if (monacoId === 'shell') return 'shellscript'
  return monacoId
}
// Make reads a recipe line only when it starts with a real tab, so the "insert spaces" setting must not apply there.
export const insertSpacesFor = (languageId: string, setting: boolean): boolean => setting && languageId !== 'makefile'
export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p
