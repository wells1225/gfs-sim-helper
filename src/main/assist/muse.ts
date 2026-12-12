import type { AssistAnswer, AssistPreview } from '../../shared/model.ts'
import { ASSIST_SYSTEM_PROMPT } from './index.ts'

// The authenticated transport owns the fixed Meta Responses endpoint, credentials,
// redirect policy and bounded JSON read. No renderer-supplied URL or headers.
export interface MuseRequest {
  model: 'muse-ember-1.1'
  input: string
  instructions: string
  max_output_tokens: number
  reasoning: { effort: 'low' }
  store: false
}

export type MuseTransport = (request: MuseRequest, signal: AbortSignal) => Promise<{ status: number; body: unknown }>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function answerText(body: unknown): string | null {
  if (!record(body) || body.status !== 'completed' || !Array.isArray(body.output)) return null
  const parts: string[] = []
  for (const item of body.output) {
    if (!record(item) || item.type !== 'message' || item.role !== 'assistant') continue
    if (!Array.isArray(item.content)) return null
    for (const part of item.content) {
      if (!record(part) || part.type !== 'output_text' || typeof part.text !== 'string') return null
      parts.push(part.text)
    }
  }
  const text = parts.join('\n').trim()
  return text && text.length <= 8000 ? text : null
}

export async function askMuse(send: MuseTransport, preview: AssistPreview): Promise<AssistAnswer> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 45_000)
  try {
    const { status, body } = await Promise.race([
      send(
        {
          model: 'muse-ember-1.1',
          input: preview.text,
          instructions: ASSIST_SYSTEM_PROMPT,
          max_output_tokens: 2048,
          reasoning: { effort: 'low' },
          store: false
        },
        controller.signal
      ),
      new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(), { once: true }))
    ])
    if (status === 401 || status === 403) return { status: 'no-answer', why: 'key-rejected' }
    if (status === 429) return { status: 'no-answer', why: 'limit-reached' }
    if (status !== 200) return { status: 'no-answer', why: 'error' }
    const text = answerText(body)
    return text ? { status: 'answered', text } : { status: 'no-answer', why: 'declined' }
  } catch {
    return { status: 'no-answer', why: 'offline' }
  } finally {
    clearTimeout(timeout)
  }
}
