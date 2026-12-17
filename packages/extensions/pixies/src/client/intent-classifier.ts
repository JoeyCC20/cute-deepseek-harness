/**
 * Fast classification of an ambiguous utterance. The rule prefilter only knows
 * whether an utterance depends on context; deciding what it means costs one
 * short model call on a throwaway session, which is far cheaper than handing the
 * whole instruction to the front-line agent.
 * @module @deepseek-ai/dsh-pixies/client/intent-classifier
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { turnFailureText } from './turn-failure.ts'
import type { VoiceTaskSessionHandle } from './voice-task-session.ts'

/** One decision the classifier may return. */
export interface PixiesRouteDecision {
  readonly kind: 'spawn' | 'answer' | 'steer' | 'cancel'
  readonly text?: string
  readonly taskId?: string
}

/** The preset one classifier session runs: no tool catalog, no long instructions. */
export const ROUTER_AGENT_PRESET = 'minimal'

/** How long one classification waits before the caller falls back. */
export const ROUTER_TIMEOUT_MS = 18_000

/** The instruction one classification sends; JSON only, so parsing stays trivial. */
export const ROUTER_PROMPT = [
  'You route one spoken instruction for a voice assistant.',
  'Reply with ONE JSON object and nothing else.',
  'Shapes: {"kind":"spawn","text":"<the task to run in the background>"}',
  '{"kind":"answer","text":"<the reply to speak, already written>"}',
  '{"kind":"steer","text":"<a correction to the running task>"}',
  '{"kind":"cancel"}',
  'The obvious cases are already decided by rules: greetings, acknowledgements,',
  'and clear tool requests never reach you. What reaches you is the rest.',
  'Use "steer" only when the instruction corrects work already running,',
  '"cancel" only when it asks to stop, and "spawn" when answering needs tools,',
  'files, the web, or time.',
  'Use "answer" when you can reply yourself without any tool. Its "text" is',
  'what will be spoken to the user, so write the finished reply in one or two',
  'spoken sentences (no markdown, no lists, no links) — never a restatement of',
  'the question.',
  'Instruction:',
].join('\n')

/** One model route the classifier may run on. */
export interface PixiesRouterSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** The Host operations one classification needs. */
export interface PixiesIntentClassifierDeps {
  readonly createSession: () => Promise<SessionId>
  readonly selectModel: (request: {
    readonly sessionId: SessionId
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }) => Promise<RemoteResult<unknown>>
  readonly openSession: (sessionId: SessionId) => Promise<VoiceTaskSessionHandle>
  /** Which route to classify with; `null` means the deployment default. */
  readonly resolveSelection: () => Promise<PixiesRouterSelection | null>
}

/**
 * Narrow one model answer into a decision.
 * @param text - the assistant message the classifier session produced.
 * @returns the decision, or null when the answer is not one usable JSON object.
 */
export function parseRouteDecision(text: string): PixiesRouteDecision | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const kind = record.kind
  if (kind !== 'spawn' && kind !== 'answer' && kind !== 'steer' && kind !== 'cancel') return null
  const taskId = typeof record.taskId === 'string' && record.taskId !== '' ? record.taskId : undefined
  if (kind === 'cancel') return { kind, ...taskId === undefined ? {} : { taskId } }
  const instruction = typeof record.text === 'string' ? record.text.trim() : ''
  if (instruction === '') return null
  return { kind, text: instruction, ...taskId === undefined ? {} : { taskId } }
}

/**
 * Classify one utterance on a throwaway session.
 * @param deps - session creation, model selection and session opening.
 * @param text - the recognized utterance.
 * @returns the decision, or null when the model did not answer usably in time.
 */
export async function classifyIntent(
  deps: PixiesIntentClassifierDeps,
  text: string,
): Promise<PixiesRouteDecision | null> {
  let handle: VoiceTaskSessionHandle | undefined
  try {
    const sessionId = await deps.createSession()
    const selection = await deps.resolveSelection()
    if (selection !== null) {
      const applied = await deps.selectModel({ sessionId, ...selection })
      if (!applied.ok) return null
    }
    const opened = await deps.openSession(sessionId)
    handle = opened
    const answer = await new Promise<string | null>((resolve) => {
      const state: {
        settled: boolean
        timer: ReturnType<typeof setTimeout> | undefined
        off: (() => void) | undefined
      } = { settled: false, timer: undefined, off: undefined }
      const finish = (result: string | null): void => {
        if (state.settled) return
        state.settled = true
        if (state.timer !== undefined) clearTimeout(state.timer)
        state.off?.()
        resolve(result)
      }
      let reply = ''
      state.off = opened.subscribe((event) => {
        if (event.type === 'assistant/message') {
          const data = event.data as { message?: { content?: unknown } } | undefined
          const content = data?.message?.content
          if (Array.isArray(content)) {
            for (const block of content) {
              const item = block as { type?: unknown; text?: unknown }
              if (item.type === 'text' && typeof item.text === 'string') reply += item.text
            }
          }
          return
        }
        if (event.type !== 'turn/end') return
        finish(turnFailureText(event.data) === undefined ? reply : null)
      })
      state.timer = setTimeout(() => { finish(null) }, ROUTER_TIMEOUT_MS)
      void opened.prompt(`${ROUTER_PROMPT}\n${text}`).then((rejected) => {
        if (rejected !== null) finish(null)
      }).catch(() => { finish(null) })
    })
    return answer === null ? null : parseRouteDecision(answer)
  } catch {
    return null
  } finally {
    handle?.release()
  }
}
