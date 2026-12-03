// File name helpers shared by the main window and pop-out windows.
const langByExt: Record<string, string> = {
  cs: 'csharp', csx: 'csharp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', c: 'c', h: 'cpp', hpp: 'cpp',
  md: 'markdown', txt: 'plaintext', json: 'json', xml: 'xml', csproj: 'xml', sln: 'plaintext',
  ts: 'typescript', js: 'javascript', html: 'html', css: 'css', py: 'python', yml: 'yaml', yaml: 'yaml'
}
export const langFor = (p: string) => langByExt[p.split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext'
export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p
