// Syntax highlighting for languages Monaco does not ship a grammar for: TOML, GLSL, HLSL, Metal, CMake and Makefiles.
// (Monaco already covers Rust, Swift, Go, Python, TypeScript, shell, WGSL, Objective-C and the rest; see lang.ts.)
// Imported for its side effect by the main window and pop-out windows.
import * as monaco from 'monaco-editor'

type Lang = monaco.languages.IMonarchLanguage
const vecs = (bases: string[], from = 2): string[] => bases.flatMap((b) => [2, 3, 4].filter((n) => n >= from).map((n) => b + n))
const mats = (bases: string[]): string[] => bases.flatMap((b) => [2, 3, 4].flatMap((r) => [2, 3, 4].map((c) => `${b}${r}x${c}`)))

const cConf: monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '//', blockComment: ['/*', '*/'] },
  brackets: [['{', '}'], ['[', ']'], ['(', ')']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' }, { open: '"', close: '"', notIn: ['string'] }, { open: '/*', close: ' */', notIn: ['string'] }],
  surroundingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' }, { open: '"', close: '"' }],
  folding: { markers: { start: /^\s*#pragma\s+region\b/, end: /^\s*#pragma\s+endregion\b/ } }
}
// One C-like grammar, given each shading language's words.
function cLike(keywords: string[], types: string[], builtins: string[], builtinPattern?: RegExp): Lang {
  return {
    defaultToken: '', keywords, types, builtins,
    tokenizer: {
      root: [
        [/^\s*#\s*\w+/, 'keyword.directive'],
        ...(builtinPattern ? [[builtinPattern, 'constant'] as monaco.languages.IMonarchLanguageRule] : []),
        [/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@types': 'type', '@builtins': 'function', '@default': 'identifier' } }],
        { include: '@whitespace' },
        [/[{}()[\]]/, '@brackets'],
        [/(\d+\.\d*|\.\d+)([eE][-+]?\d+)?[fFhHlL]?/, 'number.float'],
        [/\d+[eE][-+]?\d+[fFhHlL]?/, 'number.float'],
        [/0[xX][0-9a-fA-F]+[uUlL]*/, 'number.hex'],
        [/\d+[uUlLfFhH]*/, 'number'],
        [/"([^"\\]|\\.)*$/, 'string.invalid'],
        [/"/, 'string', '@string'],
        [/[;,.]/, 'delimiter'],
        [/[=><!~?:&|+\-*/^%]+/, 'operator']
      ],
      whitespace: [[/[ \t\r\n]+/, ''], [/\/\*/, 'comment', '@comment'], [/\/\/.*$/, 'comment']],
      comment: [[/[^/*]+/, 'comment'], [/\*\//, 'comment', '@pop'], [/[/*]/, 'comment']],
      string: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']]
    }
  }
}

const SHADER_CONTROL = ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'discard', 'struct', 'const', 'static', 'in', 'out', 'inout', 'true', 'false']
const SHADER_MATH = ['abs', 'acos', 'asin', 'atan', 'atan2', 'ceil', 'clamp', 'cos', 'cosh', 'cross', 'degrees', 'distance', 'dot', 'exp', 'exp2', 'faceforward', 'floor', 'fma', 'fmod', 'fract', 'frac',
  'length', 'log', 'log2', 'max', 'min', 'mix', 'mod', 'normalize', 'pow', 'radians', 'reflect', 'refract', 'round', 'rsqrt', 'inversesqrt', 'sign', 'sin', 'sinh', 'smoothstep', 'sqrt', 'step', 'tan', 'tanh',
  'transpose', 'determinant', 'inverse', 'all', 'any', 'isnan', 'isinf', 'trunc', 'ddx', 'ddy', 'dFdx', 'dFdy', 'fwidth', 'lerp', 'saturate', 'mul']

const glsl = cLike(
  [...SHADER_CONTROL, 'uniform', 'buffer', 'shared', 'attribute', 'varying', 'layout', 'precision', 'highp', 'mediump', 'lowp', 'flat', 'smooth', 'noperspective', 'centroid', 'sample', 'patch',
    'invariant', 'precise', 'coherent', 'volatile', 'restrict', 'readonly', 'writeonly', 'subroutine'],
  ['void', 'bool', 'int', 'uint', 'float', 'double', 'atomic_uint', ...vecs(['vec', 'ivec', 'uvec', 'bvec', 'dvec']), 'mat2', 'mat3', 'mat4', ...mats(['mat', 'dmat']),
    ...['1D', '2D', '3D', 'Cube', '2DRect', '1DArray', '2DArray', 'CubeArray', 'Buffer', '2DMS', '2DMSArray'].flatMap((d) => ['sampler', 'isampler', 'usampler', 'image', 'iimage', 'uimage', 'texture'].map((p) => p + d)),
    'sampler', 'sampler2DShadow', 'samplerCubeShadow', 'sampler2DArrayShadow', 'accelerationStructureEXT', 'rayQueryEXT'],
  [...SHADER_MATH, 'texture', 'textureLod', 'textureGrad', 'textureOffset', 'textureSize', 'textureGather', 'texelFetch', 'imageLoad', 'imageStore', 'imageSize', 'barrier', 'memoryBarrier', 'groupMemoryBarrier',
    'atomicAdd', 'atomicMin', 'atomicMax', 'atomicAnd', 'atomicOr', 'atomicXor', 'atomicExchange', 'atomicCompSwap', 'emitVertex', 'EndPrimitive', 'EmitVertex', 'packUnorm4x8', 'unpackUnorm4x8',
    'floatBitsToInt', 'floatBitsToUint', 'intBitsToFloat', 'uintBitsToFloat', 'traceRayEXT', 'reportIntersectionEXT', 'ignoreIntersectionEXT', 'terminateRayEXT'],
  /\bgl_\w+/
)
const hlsl = cLike(
  [...SHADER_CONTROL, 'cbuffer', 'tbuffer', 'register', 'packoffset', 'groupshared', 'uniform', 'extern', 'shared', 'volatile', 'precise', 'row_major', 'column_major', 'nointerpolation', 'linear',
    'centroid', 'noperspective', 'sample', 'typedef', 'namespace', 'inline', 'class', 'interface', 'template', 'typename', 'using', 'this', 'technique', 'pass', 'compile',
    // ShaderLab (Unity .shader files)
    'Shader', 'Properties', 'SubShader', 'Pass', 'Tags', 'CGPROGRAM', 'ENDCG', 'HLSLPROGRAM', 'ENDHLSL', 'HLSLINCLUDE', 'CGINCLUDE', 'Fallback', 'FallBack', 'Cull', 'ZWrite', 'ZTest', 'Blend', 'LOD', 'Stencil'],
  ['void', 'bool', 'int', 'uint', 'dword', 'half', 'float', 'double', 'min16float', 'min10float', 'min16int', 'min12int', 'min16uint', 'uint64_t', 'int64_t', 'float16_t', 'string', 'vector', 'matrix',
    ...vecs(['bool', 'int', 'uint', 'half', 'float', 'double', 'min16float', 'min16int', 'min16uint', 'fixed'], 1), ...mats(['bool', 'int', 'uint', 'half', 'float', 'double', 'min16float', 'fixed']),
    'fixed', 'sampler', 'sampler1D', 'sampler2D', 'sampler3D', 'samplerCUBE', 'SamplerState', 'SamplerComparisonState',
    ...['Texture1D', 'Texture1DArray', 'Texture2D', 'Texture2DArray', 'Texture2DMS', 'Texture2DMSArray', 'Texture3D', 'TextureCube', 'TextureCubeArray', 'Buffer', 'StructuredBuffer', 'ByteAddressBuffer'].flatMap((t) => [t, 'RW' + t]),
    'AppendStructuredBuffer', 'ConsumeStructuredBuffer', 'ConstantBuffer', 'RaytracingAccelerationStructure', 'RayDesc'],
  [...SHADER_MATH, 'tex2D', 'tex2Dlod', 'tex3D', 'texCUBE', 'clip', 'asfloat', 'asint', 'asuint', 'countbits', 'firstbithigh', 'firstbitlow', 'reversebits', 'f16tof32', 'f32tof16', 'mad', 'rcp', 'sincos', 'lit', 'noise',
    'GroupMemoryBarrierWithGroupSync', 'DeviceMemoryBarrier', 'AllMemoryBarrierWithGroupSync', 'InterlockedAdd', 'InterlockedMin', 'InterlockedMax', 'InterlockedOr', 'InterlockedAnd', 'InterlockedExchange',
    'InterlockedCompareExchange', 'WaveActiveSum', 'WaveReadLaneFirst', 'WaveGetLaneIndex', 'Sample', 'SampleLevel', 'SampleGrad', 'SampleCmp', 'SampleCmpLevelZero', 'Load', 'Store', 'GetDimensions', 'Gather', 'TraceRay'],
  /\b(SV_\w+|POSITION\d*|NORMAL\d*|TEXCOORD\d*|COLOR\d*|TANGENT\d*|BINORMAL\d*|BLENDINDICES\d*|BLENDWEIGHT\d*)\b/
)
const metal = cLike(
  [...SHADER_CONTROL, 'kernel', 'vertex', 'fragment', 'device', 'constant', 'thread', 'threadgroup', 'threadgroup_imageblock', 'ray_data', 'object_data', 'visible', 'stitchable',
    'using', 'namespace', 'template', 'typename', 'class', 'public', 'private', 'protected', 'constexpr', 'auto', 'inline', 'typedef', 'enum', 'union', 'sizeof', 'static_cast', 'reinterpret_cast',
    'as_type', 'nullptr', 'this', 'operator', 'volatile', 'restrict'],
  ['void', 'bool', 'char', 'uchar', 'short', 'ushort', 'int', 'uint', 'long', 'ulong', 'half', 'float', 'size_t', 'ptrdiff_t', 'bfloat', 'int8_t', 'uint8_t', 'int16_t', 'uint16_t', 'int32_t', 'uint32_t',
    ...vecs(['bool', 'char', 'uchar', 'short', 'ushort', 'int', 'uint', 'half', 'float', 'packed_float', 'packed_half']), ...mats(['half', 'float']),
    'sampler', 'texture1d', 'texture1d_array', 'texture2d', 'texture2d_array', 'texture3d', 'texturecube', 'texturecube_array', 'texture2d_ms', 'depth2d', 'depth2d_array', 'depthcube', 'depth2d_ms',
    'array', 'atomic_int', 'atomic_uint', 'atomic_float', 'instance_acceleration_structure', 'primitive_acceleration_structure'],
  [...SHADER_MATH, 'sample', 'read', 'write', 'get_width', 'get_height', 'get_depth', 'get_num_mip_levels', 'threadgroup_barrier', 'simdgroup_barrier', 'atomic_fetch_add_explicit', 'atomic_load_explicit',
    'atomic_store_explicit', 'fast', 'precise', 'select', 'distance_squared', 'length_squared', 'mix'],
  /\[\[\s*\w+(\(\w*\))?\s*\]\]/ // [[position]], [[buffer(0)]], [[thread_position_in_grid]]
)

const toml: Lang = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^\s*\[\[[^\]]*\]\]/, 'type'],
      [/^\s*\[[^\]]*\]/, 'type'],
      [/#.*$/, 'comment'],
      [/^\s*("[^"]*"|'[^']*'|[A-Za-z0-9_.-]+)(\s*\.\s*("[^"]*"|'[^']*'|[A-Za-z0-9_-]+))*(?=\s*=)/, 'key'],
      [/=/, 'delimiter'],
      { include: '@value' }
    ],
    value: [
      [/"""/, 'string', '@mlBasic'],
      [/'''/, 'string', '@mlLiteral'],
      [/"/, 'string', '@basic'],
      [/'[^']*'/, 'string'],
      [/\b(true|false)\b/, 'keyword'],
      [/\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})?/, 'number'],
      [/\d{2}:\d{2}:\d{2}(\.\d+)?/, 'number'],
      [/[+-]?(inf|nan)\b/, 'number'],
      [/0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+/, 'number'],
      [/[+-]?\d[\d_]*(\.[\d_]+)?([eE][+-]?\d+)?/, 'number'],
      [/[A-Za-z0-9_-]+(?=\s*=)/, 'key'],
      [/#.*$/, 'comment'],
      [/[{}[\],]/, 'delimiter']
    ],
    basic: [[/[^"\\]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']],
    mlBasic: [[/[^"\\]+/, 'string'], [/\\./, 'string.escape'], [/"""/, 'string', '@pop'], [/"/, 'string']],
    mlLiteral: [[/[^']+/, 'string'], [/'''/, 'string', '@pop'], [/'/, 'string']]
  }
}

const cmake: Lang = {
  defaultToken: '',
  keywords: ['if', 'elseif', 'else', 'endif', 'foreach', 'endforeach', 'while', 'endwhile', 'function', 'endfunction', 'macro', 'endmacro', 'return', 'break', 'continue', 'block', 'endblock'],
  operators: ['AND', 'OR', 'NOT', 'EQUAL', 'LESS', 'GREATER', 'LESS_EQUAL', 'GREATER_EQUAL', 'STREQUAL', 'STRLESS', 'STRGREATER', 'VERSION_EQUAL', 'VERSION_LESS', 'VERSION_GREATER',
    'MATCHES', 'DEFINED', 'EXISTS', 'IS_DIRECTORY', 'IS_ABSOLUTE', 'IN_LIST', 'COMMAND', 'TARGET', 'TEST', 'ON', 'OFF', 'TRUE', 'FALSE', 'YES', 'NO'],
  tokenizer: {
    root: [
      [/#\[\[/, 'comment', '@bracketComment'],
      [/#.*$/, 'comment'],
      [/[A-Za-z_]\w*(?=\s*\()/, { cases: { '@keywords': 'keyword', '@default': 'function' } }],
      [/\$(ENV|CACHE)?\{/, 'variable', '@varRef'],
      [/\[\[/, 'string', '@bracketString'],
      [/"/, 'string', '@string'],
      [/\b[A-Z][A-Z0-9_]*\b/, { cases: { '@operators': 'keyword', '@default': 'constant' } }],
      [/\b\d+(\.\d+)*\b/, 'number'],
      [/[()]/, '@brackets']
    ],
    varRef: [[/\$(ENV|CACHE)?\{/, 'variable', '@push'], [/\}/, 'variable', '@pop'], [/[^${}]+/, 'variable'], [/\$/, 'variable']],
    string: [[/\$(ENV|CACHE)?\{/, 'variable', '@varRef'], [/[^"\\$]+/, 'string'], [/\\./, 'string.escape'], [/\$/, 'string'], [/"/, 'string', '@pop']],
    bracketComment: [[/\]\]/, 'comment', '@pop'], [/[^\]]+/, 'comment'], [/\]/, 'comment']],
    bracketString: [[/\]\]/, 'string', '@pop'], [/[^\]]+/, 'string'], [/\]/, 'string']]
  }
}

const makefile: Lang = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/^\s*-?(ifeq|ifneq|ifdef|ifndef|else|endif|include|sinclude|define|endef|export|unexport|override|vpath)\b/, 'keyword'],
      [/^\.[A-Z_]+(?=\s*:)/, 'keyword'], // .PHONY, .DEFAULT_GOAL…
      [/^[^\s#:=$][^#:=]*?(?=\s*::?(?!=))/, 'type'], // targets
      [/^ *[A-Za-z_][\w.-]*(?=\s*(::?=|\+=|\?=|!=|=))/, 'variable'],
      [/\$[({]/, 'variable', '@varRef'],
      [/\$[@<^?*%+|$]/, 'variable'],
      [/::?=|\+=|\?=|!=|=/, 'operator'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'[^']*'/, 'string']
    ],
    varRef: [[/\$[({]/, 'variable', '@push'], [/[)}]/, 'variable', '@pop'], [/(subst|patsubst|strip|findstring|filter|filter-out|sort|word|words|wordlist|firstword|lastword|dir|notdir|suffix|basename|addsuffix|addprefix|join|wildcard|realpath|abspath|if|or|and|foreach|call|value|eval|origin|flavor|shell|error|warning|info)\b/, 'function'], [/[^$(){}]+/, 'variable'], [/./, 'variable']]
  }
}

const hashConf: monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '#' },
  brackets: [['{', '}'], ['[', ']'], ['(', ')']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' }, { open: '"', close: '"', notIn: ['string'] }],
  surroundingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' }, { open: '"', close: '"' }]
}

const defs: [id: string, alias: string, grammar: Lang, conf: monaco.languages.LanguageConfiguration][] = [
  ['toml', 'TOML', toml, { ...hashConf, autoClosingPairs: [...hashConf.autoClosingPairs!, { open: "'", close: "'", notIn: ['string'] }] }],
  ['glsl', 'GLSL', glsl, cConf],
  ['hlsl', 'HLSL', hlsl, cConf],
  ['metal', 'Metal', metal, cConf],
  ['cmake', 'CMake', cmake, hashConf],
  ['makefile', 'Makefile', makefile, hashConf]
]
for (const [id, alias, grammar, conf] of defs) {
  if (monaco.languages.getLanguages().some((l) => l.id === id)) continue
  monaco.languages.register({ id, aliases: [alias] })
  monaco.languages.setMonarchTokensProvider(id, grammar)
  monaco.languages.setLanguageConfiguration(id, conf)
}

// Monaco's own TypeScript/JavaScript service: what .ts/.tsx/.js files get until typescript-language-server runs (lsp.ts).
// It only sees open files, so imports never resolve: allow JSX and modern syntax, and drop the "cannot find module"
// errors it would otherwise put on every import line.
{
  const ts = monaco.typescript
  for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
    d.setCompilerOptions({
      ...d.getCompilerOptions(), target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.NodeJs,
      jsx: ts.JsxEmit.Preserve, allowJs: true, allowNonTsExtensions: true, esModuleInterop: true, skipLibCheck: true
    })
    d.setDiagnosticsOptions({ ...d.getDiagnosticsOptions(), diagnosticCodesToIgnore: [2307, 2792, 7016] })
  }
}
