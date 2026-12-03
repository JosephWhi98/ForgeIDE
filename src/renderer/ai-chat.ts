// Local AI chat: one streamed request to the instruction-following model served by Ollama on this machine.
// Used by the Local AI actions (commit messages, explanations, editing a selection); code completion has its own call.
import { settings } from './settings'

export type ChatRequest = {
  system: string; user: string
  maxTokens: number; temperature?: number
  signal: AbortSignal
  /** Called with everything written so far, each time more arrives. */
  onText?: (all: string) => void
  /** Called while a model that reasons before answering (qwen3, deepseek-r1…) is still reasoning. */
  onThinking?: () => void
}

// Room for the prompt and the answer together. Ollama's default (4,096 tokens) is too small for a diff plus instructions.
// Completion asks for the same size: Ollama reloads a model whenever a request wants a different context size, which
// costs about a second on every switch when both use the same model.
export const CONTEXT_TOKENS = 8192

// Some models reason before they answer, and that reasoning counts against the reply limit: with only the answer's
// budget they stop mid-thought and say nothing. Ollama lists such models with the "thinking" capability.
const THINKING_TOKENS = 1500
const thinkers = new Map<string, Promise<boolean>>()
function reasonsFirst(base: string, model: string): Promise<boolean> {
  const key = base + ' ' + model
  let known = thinkers.get(key)
  if (!known) {
    known = fetch(base + '/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => Array.isArray(j?.capabilities) && j.capabilities.includes('thinking'))
      .catch(() => { thinkers.delete(key); return false }) // Ollama not running: ask again next time
    thinkers.set(key, known)
  }
  return known
}

export async function chat(req: ChatRequest): Promise<string> {
  const model = settings.aiChatModel
  if (!model) throw new Error('no model is set (Settings > Local AI)')
  const base = settings.aiUrl.replace(/\/+$/, '')
  const thinks = await reasonsFirst(base, model)
  let res: Response
  try {
    res = await fetch(base + '/api/chat', {
      method: 'POST', signal: req.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, stream: true, keep_alive: '15m',
        // Asked for explicitly, so the reasoning arrives apart from the answer instead of mixed into it.
        ...(thinks ? { think: true } : {}),
        messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
        options: { temperature: req.temperature ?? 0.2, num_predict: req.maxTokens + (thinks ? THINKING_TOKENS : 0), num_ctx: CONTEXT_TOKENS }
      })
    })
  } catch (e) {
    if (req.signal.aborted) throw e
    throw new Error(`Ollama is not reachable at ${settings.aiUrl}`)
  }
  if (!res.ok || !res.body) {
    const detail = await res.json().then((j) => String(j?.error ?? ''), () => '')
    if (res.status === 404) throw new Error(`model "${model}" is not installed (run: ollama pull ${model})`)
    throw new Error(detail || `Ollama answered ${res.status}`)
  }
  // The answer arrives as one JSON object per line.
  const reader = res.body.getReader(), decoder = new TextDecoder()
  let pending = '', text = '', reasoned = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    pending += decoder.decode(value, { stream: true })
    for (let nl = pending.indexOf('\n'); nl >= 0; nl = pending.indexOf('\n')) {
      const line = pending.slice(0, nl).trim()
      pending = pending.slice(nl + 1)
      if (!line) continue
      const j = JSON.parse(line)
      if (j.error) throw new Error(String(j.error))
      if (j.message?.thinking) { reasoned = true; if (!text) req.onThinking?.() }
      if (j.message?.content) { text += j.message.content; req.onText?.(text) }
    }
  }
  if (!text.trim()) {
    throw new Error(reasoned
      ? `"${model}" spent its whole reply reasoning and gave no answer. Try again, or use a model that answers directly, such as qwen2.5-coder:3b (Settings > Local AI)`
      : `"${model}" returned an empty reply`)
  }
  return text
}
