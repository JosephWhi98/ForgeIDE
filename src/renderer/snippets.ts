// Client-side C# completions the language server does not provide: Visual Studio's common snippets, and Unity message methods.
import * as monaco from 'monaco-editor'

const S: [string, string, string][] = [
  ['prop', 'Auto property', 'public ${1:int} ${2:MyProperty} { get; set; }'],
  ['propg', 'Property with private setter', 'public ${1:int} ${2:MyProperty} { get; private set; }'],
  ['propfull', 'Property with backing field', 'private ${1:int} ${2:myVar};\npublic ${1:int} ${3:MyProperty}\n{\n\tget { return ${2:myVar}; }\n\tset { ${2:myVar} = value; }\n}'],
  ['ctor', 'Constructor', 'public ${1:ClassName}($2)\n{\n\t$0\n}'],
  ['class', 'Class', 'public class ${1:MyClass}\n{\n\t$0\n}'],
  ['interface', 'Interface', 'public interface ${1:IMyInterface}\n{\n\t$0\n}'],
  ['struct', 'Struct', 'public struct ${1:MyStruct}\n{\n\t$0\n}'],
  ['enum', 'Enum', 'public enum ${1:MyEnum}\n{\n\t$0\n}'],
  ['if', 'if statement', 'if (${1:true})\n{\n\t$0\n}'],
  ['else', 'else block', 'else\n{\n\t$0\n}'],
  ['for', 'for loop', 'for (int ${1:i} = 0; ${1:i} < ${2:length}; ${1:i}++)\n{\n\t$0\n}'],
  ['forr', 'Reverse for loop', 'for (int ${1:i} = ${2:length} - 1; ${1:i} >= 0; ${1:i}--)\n{\n\t$0\n}'],
  ['foreach', 'foreach loop', 'foreach (${1:var} ${2:item} in ${3:collection})\n{\n\t$0\n}'],
  ['while', 'while loop', 'while (${1:true})\n{\n\t$0\n}'],
  ['do', 'do…while loop', 'do\n{\n\t$0\n} while (${1:true});'],
  ['switch', 'switch statement', 'switch (${1:value})\n{\n\tcase ${2:x}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}'],
  ['try', 'try…catch', 'try\n{\n\t$0\n}\ncatch (${1:System.Exception} ${2:e})\n{\n\tthrow;\n}'],
  ['tryf', 'try…finally', 'try\n{\n\t$0\n}\nfinally\n{\n\t\n}'],
  ['using', 'using statement', 'using (${1:resource})\n{\n\t$0\n}'],
  ['lock', 'lock statement', 'lock (${1:this})\n{\n\t$0\n}'],
  ['cw', 'Console.WriteLine', 'System.Console.WriteLine($0);'],
  ['svm', 'static void Main', 'static void Main(string[] args)\n{\n\t$0\n}'],
  ['region', '#region', '#region ${1:Name}\n$0\n#endregion']
]
const UNITY_SNIPPETS: [string, string, string][] = [
  ['log', 'Debug.Log', 'Debug.Log($0);'],
  ['logw', 'Debug.LogWarning', 'Debug.LogWarning($0);'],
  ['loge', 'Debug.LogError', 'Debug.LogError($0);'],
  ['sf', '[SerializeField] field', '[SerializeField] private ${1:float} ${2:value};'],
  ['coroutine', 'Coroutine method', 'private System.Collections.IEnumerator ${1:Routine}()\n{\n\t$0\n\tyield return null;\n}'],
  ['mono', 'MonoBehaviour class', 'public class ${1:${TM_FILENAME_BASE}} : MonoBehaviour\n{\n\t$0\n}']
]
// Unity calls these by name; a typo means the method silently never runs, which is why completing them is worth having.
const UNITY_MESSAGES: [string, string][] = [
  ['Awake', ''], ['Start', ''], ['Update', ''], ['FixedUpdate', ''], ['LateUpdate', ''], ['OnEnable', ''], ['OnDisable', ''], ['OnDestroy', ''],
  ['OnGUI', ''], ['OnValidate', ''], ['Reset', ''], ['OnDrawGizmos', ''], ['OnDrawGizmosSelected', ''],
  ['OnApplicationQuit', ''], ['OnApplicationPause', 'bool pauseStatus'], ['OnApplicationFocus', 'bool hasFocus'],
  ['OnBecameVisible', ''], ['OnBecameInvisible', ''],
  ['OnCollisionEnter', 'Collision collision'], ['OnCollisionStay', 'Collision collision'], ['OnCollisionExit', 'Collision collision'],
  ['OnTriggerEnter', 'Collider other'], ['OnTriggerStay', 'Collider other'], ['OnTriggerExit', 'Collider other'],
  ['OnCollisionEnter2D', 'Collision2D collision'], ['OnCollisionStay2D', 'Collision2D collision'], ['OnCollisionExit2D', 'Collision2D collision'],
  ['OnTriggerEnter2D', 'Collider2D other'], ['OnTriggerStay2D', 'Collider2D other'], ['OnTriggerExit2D', 'Collider2D other'],
  ['OnMouseDown', ''], ['OnMouseUp', ''], ['OnMouseEnter', ''], ['OnMouseExit', ''], ['OnMouseOver', ''], ['OnMouseDrag', ''],
  ['OnAnimatorMove', ''], ['OnAnimatorIK', 'int layerIndex'], ['OnParticleCollision', 'GameObject other'],
  ['OnRenderObject', ''], ['OnPreRender', ''], ['OnPostRender', ''], ['OnTransformParentChanged', ''], ['OnTransformChildrenChanged', '']
]

export function registerCSharpSnippets(): void {
  const K = monaco.languages.CompletionItemKind, R = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
  monaco.languages.registerCompletionItemProvider('csharp', {
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1)
      // Snippets are statements or declarations, so only offer them where one can start: not after a dot, inside a string or mid-expression.
      const m = /^(\s*)((?:(?:private|protected|public|internal)\s+)?(?:void\s+)?)([A-Za-z_]\w*)?$/.exec(line)
      if (!m) return { suggestions: [] }
      const word = m[3] ?? '', prefix = m[2]
      const wordRange = new monaco.Range(position.lineNumber, position.column - word.length, position.lineNumber, position.column)
      const suggestions: monaco.languages.CompletionItem[] = []
      const unity = /\bUnityEngine\b/.test(model.getValue())
      if (!prefix) for (const [label, detail, body] of unity ? [...S, ...UNITY_SNIPPETS] : S)
        suggestions.push({ label, kind: K.Snippet, detail, insertText: body, insertTextRules: R, range: wordRange, sortText: 'zz' + label, documentation: { value: '```csharp\n' + body.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\d+/g, '') + '\n```' } })
      if (unity) {
        // Replace any "private void " already typed, so accepting never doubles it.
        const full = new monaco.Range(position.lineNumber, m[1].length + 1, position.lineNumber, position.column)
        for (const [name, params] of UNITY_MESSAGES)
          suggestions.push({ label: name, kind: K.Event, detail: `Unity message · void ${name}(${params})`, filterText: prefix + name, insertText: `private void ${name}(${params})\n{\n\t$0\n}`, insertTextRules: R, range: full, sortText: 'zy' + name })
      }
      return { suggestions }
    }
  })
}
