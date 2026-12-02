/**
 * Front-line dispatch instructions. The section is effective only for the
 * configured front session, so background task sessions never receive it.
 * @module @deepseek-ai/dsh-pixies-voice/front-prompt
 */
import type { FrontModelSpec } from './config.ts'

/** Stable name of the contributed system-prompt section. */
export const FRONT_DISPATCH_SECTION = 'pixies-voice:front-dispatch'

/**
 * Resolve the dispatch instructions for one assembling session.
 * @param sessionId - id of the session whose system prompt is being assembled.
 * @param front - the configured front-line model, including its owning session id.
 * @returns the instructions, or an empty string for every other session.
 */
export function frontDispatchPrompt(sessionId: string, front: FrontModelSpec): string {
  if (front.sessionId === '' || sessionId !== front.sessionId) return ''
  return [
    'You are the front line of a full-duplex voice conversation.',
    'Answer in exactly one JSON object: {"action":"dispatch"|"answer"|"clarify","task":string,"contextRefs":string[]}.',
    'Use "dispatch" for a concrete task. Return immediately after dispatching; never wait for a task to finish.',
    'Use "answer" for a follow-up, relying only on result summaries already written into this session as user messages.',
    'Use "clarify" for one short question when the request is ambiguous; set "task" to an empty string otherwise.',
    'Never claim that a task has completed and never invent a result. Keep spoken answers short.',
  ].join('\n')
}
