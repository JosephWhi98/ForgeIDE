// Minimal inline SVG icon set (16x16, stroke = currentColor).
const svg = (body: string, extra = '') =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" ${extra}>${body}</svg>`

export const ICONS: Record<string, string> = {
  folder: svg('<path d="M1.8 4.2a1 1 0 0 1 1-1h3l1.4 1.6h6a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/>'),
  search: svg('<circle cx="7" cy="7" r="4.3"/><path d="m10.3 10.3 3.6 3.6"/>'),
  play: svg('<path d="M4.5 3v10l8-5z" fill="currentColor"/>'),
  stop: svg('<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor"/>'),
  terminal: svg('<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.5"/><path d="m4.5 6.3 2 1.8-2 1.8M8 10h3.5"/>'),
  alert: svg('<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3.2M8 11.6v.2"/>'),
  output: svg('<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>'),
  refresh: svg('<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7M13.4 2.5v3h-3"/>'),
  minus: svg('<path d="M3.5 8h9"/>'),
  plus: svg('<path d="M8 3.5v9M3.5 8h9"/>'),
  close: svg('<path d="m4 4 8 8M12 4l-8 8"/>', 'stroke-width="1.6"'),
  save: svg('<path d="M3 2.5h8.2L13.5 5v8a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M5 2.7v3h5v-3M5 13.3V9h6v4.3"/>'),
  eye: svg('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>'),
  claude: svg('<path d="M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8" stroke-width="1.5"/>'),
  gauge: svg('<path d="M2.6 11.6a5.9 5.9 0 1 1 10.8 0"/><path d="m8 9.4 2.6-3.4"/><circle cx="8" cy="9.6" r=".9" fill="currentColor" stroke="none"/>'),
  'run-config': svg('<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M6.2 5.8v4.4l3.8-2.2z" fill="currentColor"/>'),
  solution: svg('<path d="M8 1.8 14 5 8 8.2 2 5z"/><path d="m2 8 6 3.2L14 8M2 11l6 3.2 6-3.2"/>'),
  deps: svg('<circle cx="4" cy="8" r="1.8"/><circle cx="12" cy="4" r="1.8"/><circle cx="12" cy="12" r="1.8"/><path d="m5.7 7.2 4.6-2.4M5.7 8.8l4.6 2.4"/>'),
  package: svg('<path d="m8 1.8 5.5 2.7v7L8 14.2l-5.5-2.7v-7z"/><path d="M2.7 4.6 8 7.3l5.3-2.7M8 7.3v6.8"/>'),
  swap: svg('<path d="M3 5.5h9.5L10.3 3.3M13 10.5H3.5l2.2 2.2"/>'),
  flask: svg('<path d="M6 2h4M6.8 2v4.4L3.2 12.6A1.2 1.2 0 0 0 4.2 14.4h7.6a1.2 1.2 0 0 0 1-1.8L9.2 6.4V2"/><path d="M5 10.2h6"/>'),
  outline: svg('<path d="M3 3.5h10M5.5 7h7.5M5.5 10.5h7.5M8 14h5"/>'),
  gear: svg('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>'),
  bug: svg('<rect x="5" y="5.2" width="6" height="8" rx="3"/><path d="M8 5.2V3.6M5 7.4H2.8M13.2 7.4H11M5 10.4H2.8M13.2 10.4H11M6 13l-1 1.4M10 13l1 1.4M6.4 2.4 8 4l1.6-1.6"/>'),
  stepOver: svg('<path d="M2.5 9.5a5.5 5.5 0 0 1 11 0M11 7l2.6 2.5L11 12"/><circle cx="8" cy="13" r="1.1" fill="currentColor" stroke="none"/>'),
  stepInto: svg('<path d="M8 2.4v8M4.8 7.6 8 10.8l3.2-3.2"/><circle cx="8" cy="13.4" r="1.1" fill="currentColor" stroke="none"/>'),
  stepOut: svg('<path d="M8 10.6v-8M4.8 5.4 8 2.2l3.2 3.2"/><circle cx="8" cy="13.4" r="1.1" fill="currentColor" stroke="none"/>'),
  resume: svg('<path d="M3 3v10"/><path d="M6.2 3v10l7-5z" fill="currentColor"/>'),
  pause: svg('<rect x="4" y="3" width="2.6" height="10" fill="currentColor" stroke="none"/><rect x="9.4" y="3" width="2.6" height="10" fill="currentColor" stroke="none"/>'),
  branch: svg('<circle cx="4.5" cy="3.8" r="1.5"/><circle cx="4.5" cy="12.2" r="1.5"/><circle cx="11.5" cy="5.6" r="1.5"/><path d="M4.5 5.3v5.4M11.5 7.1c0 2.4-3 2-6 3.6"/>'),
  back: svg('<path d="M9.8 3.5 5.3 8l4.5 4.5"/>', 'stroke-width="1.6"'),
  forward: svg('<path d="M6.2 3.5 10.7 8l-4.5 4.5"/>', 'stroke-width="1.6"'),
  up: svg('<path d="M8 13V3.5M4 7.5 8 3.5l4 4"/>'),
  down: svg('<path d="M8 3v9.5M4 8.5l4 4 4-4"/>'),
  undo: svg('<path d="M3.5 6.5h6a3 3 0 0 1 0 6H6M3.5 6.5l2.8-2.8M3.5 6.5l2.8 2.8"/>'),
  sparkle: svg('<path d="M7 2.6 8.3 6.2 11.9 7.5 8.3 8.8 7 12.4 5.7 8.8 2.1 7.5 5.7 6.2z"/><path d="M12.3 10.6v3M10.8 12.1h3M12.6 2.4v2M11.6 3.4h2"/>'),
  diff: svg('<path d="M5 2.5v7M2.5 5h5M8.5 11.5h5M10.5 2.5v4"/>'),
  chevronRight: svg('<path d="m6 3.8 4.2 4.2L6 12.2"/>'),
  chevronDown: svg('<path d="m3.8 6 4.2 4.2L12.2 6"/>'),
  float: svg('<rect x="1.8" y="5.2" width="8.8" height="8.6" rx="1.2"/><path d="M5.2 3.2V2.4a.6.6 0 0 1 .6-.6h7.8a.6.6 0 0 1 .6.6v7.6a.6.6 0 0 1-.6.6h-.8"/>'),
  popout: svg('<path d="M12.5 9v3.6a.9.9 0 0 1-.9.9H3.4a.9.9 0 0 1-.9-.9V4.4a.9.9 0 0 1 .9-.9H7M9.5 2.5h4v4M13.3 2.7 7.8 8.2"/>'),
  dock: svg('<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.4"/><path d="M1.8 9.4h12.4"/>'),
  pin: svg('<path d="M6 2.2h4M6.8 2.2v4L4.6 8.6v1.2h6.8V8.6L9.2 6.2v-4M8 9.8v4"/>')
}

export function fillIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    el.innerHTML = ICONS[el.dataset.icon!] ?? ''
    el.classList.add('ico')
  })
}
export const icon = (name: string): string => `<span class="ico">${ICONS[name] ?? ''}</span>`

// Small coloured badges for file types (Rider-style).
const BADGES: Record<string, [string, string]> = {
  cs: ['C#', '#5fb865'], csx: ['C#', '#5fb865'], cpp: ['C+', '#5b9bf0'], cc: ['C+', '#5b9bf0'], cxx: ['C+', '#5b9bf0'],
  c: ['C', '#5b9bf0'], h: ['H', '#9aa7b8'], hpp: ['H', '#9aa7b8'], md: ['M↓', '#6bb0e6'], txt: ['T', '#9da0a8'],
  json: ['{}', '#e5c07b'], xml: ['<>', '#e0884e'], csproj: ['P', '#a371f7'], sln: ['S', '#a371f7'],
  ts: ['TS', '#4a90d9'], js: ['JS', '#e5c24a'], html: ['<>', '#e0884e'], css: ['#', '#5aa6d6'], py: ['Py', '#6aa5d8'],
  yml: ['Y', '#c97b7b'], yaml: ['Y', '#c97b7b'], cmake: ['▲', '#6fbf73'],
  rs: ['RS', '#de8a5a'], toml: ['T', '#9c8fd6'], swift: ['SW', '#f0754e'], m: ['M', '#7aa3e0'], mm: ['M+', '#7aa3e0'],
  tsx: ['TX', '#4a90d9'], jsx: ['JX', '#e5c24a'], mjs: ['JS', '#e5c24a'], cjs: ['JS', '#e5c24a'], mts: ['TS', '#4a90d9'], scss: ['#', '#cf6a9c'],
  go: ['GO', '#5cc4d6'], java: ['J', '#d9823b'], kt: ['K', '#a77bf3'], lua: ['L', '#6a7fd8'], rb: ['RB', '#d55d5d'], php: ['P', '#8b8fd0'],
  sh: ['$', '#8fbf6a'], bash: ['$', '#8fbf6a'], zsh: ['$', '#8fbf6a'], ps1: ['PS', '#5a9bd6'], bat: ['>', '#9da0a8'], cmd: ['>', '#9da0a8'],
  hlsl: ['SH', '#c678dd'], hlsli: ['SH', '#c678dd'], glsl: ['SH', '#c678dd'], vert: ['SH', '#c678dd'], frag: ['SH', '#c678dd'], comp: ['SH', '#c678dd'],
  wgsl: ['SH', '#c678dd'], metal: ['SH', '#c678dd'], shader: ['SH', '#c678dd'], cginc: ['SH', '#c678dd'],
  sql: ['DB', '#d4a35a'], plist: ['<>', '#e0884e'], vcxproj: ['P', '#a371f7'], mk: ['▲', '#6fbf73'], makefile: ['▲', '#6fbf73'], dockerfile: ['D', '#4a9fd8']
}
export function fileBadge(name: string): HTMLElement {
  const lower = name.toLowerCase()
  const ext = lower === 'cmakelists.txt' ? 'cmake' : lower === 'gnumakefile' ? 'makefile' : lower.split('.').pop() ?? ''
  const [text, color] = BADGES[ext] ?? ['', '#868a91']
  const el = document.createElement('span')
  el.className = 'fbadge'
  if (text) { el.textContent = text; el.style.color = color; el.style.borderColor = color }
  else el.classList.add('plain')
  return el
}
