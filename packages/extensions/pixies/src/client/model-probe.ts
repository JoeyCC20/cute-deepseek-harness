/**
 * One real round-trip against a configured model, used by the settings window's
 * connectivity test. `llm.discoverModels` answers from an adapter's own registry
 * for a catalog route without touching the network, so only a prompt proves
 * that an endpoint, a key and a model id work together.
 * @module @deepseek-ai/dsh-pixies/client/model-probe
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { turnFailureText } from './turn-failure.ts'
import type { VoiceTaskSessionHandle } from './voice-task-session.ts'

/** The prompt one probe sends; short enough that a healthy route answers quickly. */
export const PROBE_PROMPT = 'Reply with the single word OK.'

/**
 * The preset one probe session runs. The standard preset carries the whole tool
 * catalog and agent instructions, which turns a one-word probe into a request a
 * small-tier route rejects on tokens per minute before the model ever sees it;
 * `minimal` keeps the same round-trip down to a fraction of that.
 */
export const PROBE_AGENT_PRESET = 'minimal'

/** How long one probe waits for the endpoint before reporting a timeout. */
export const PROBE_TIMEOUT_MS = 30_000

/** One selection the Host persists as the deployment default. */
export interface PixiesProbeSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** What the Host reports it installed for one Session. */
export interface PixiesProbeInstalled {
  readonly selected: PixiesProbeSelection
}

/** The Host operations one probe needs. */
export interface PixiesModelProbeDeps {
  readonly createSession: () => Promise<SessionId>
  /** The deployment default before the probe, which the probe puts back. */
  readonly readDefaultSelection: () => Promise<PixiesProbeSelection | null>
  readonly selectModel: (request: {
    readonly sessionId: SessionId
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }) => Promise<RemoteResult<PixiesProbeInstalled>>
  readonly openSession: (sessionId: SessionId) => Promise<VoiceTaskSessionHandle>
}

/** Which model one probe exercises. */
export interface PixiesModelProbeRequest {
  readonly provider: string
  readonly model: string
  readonly timeoutMs?: number
}

/** What one probe's settlement reads and writes while its session is open. */
interface ProbeSettlement {
  settled: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  off: (() => void) | undefined
}

/** Render a thrown value as one actionable line. */
function thrownText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Prompt one throwaway session with the selected model and wait for its first
 * assistant message. Every failure line names the route it exercised, because a
 * bare wire error cannot tell which provider answered. Selecting a model also
 * persists the deployment default, so the probe restores the previous default on
 * its own session before releasing it: testing a model must never switch the
 * model every other session runs.
 * @param deps - session creation, default read, model selection and session opening.
 * @param request - the provider and model to exercise.
 * @returns null once the model answered, or one actionable failure line.
 */
export async function probeModelConnection(
  deps: PixiesModelProbeDeps,
  request: PixiesModelProbeRequest,
): Promise<string | null> {
  const timeout = request.timeoutMs ?? PROBE_TIMEOUT_MS
  const route = `${request.provider}/${request.model}`
  const failure = (reason: string): string => `${route}: ${reason}`
  let handle: VoiceTaskSessionHandle | undefined
  let outcome: string | null = null
  try {
    const sessionId = await deps.createSession()
    const previous = await deps.readDefaultSelection()
    const applied = await deps.selectModel({
      sessionId, provider: request.provider, model: request.model,
    })
    if (!applied.ok) {
      outcome = failure(`${applied.error.code}: ${applied.error.message}`)
    } else if (applied.value.selected.provider !== request.provider
      || applied.value.selected.model !== request.model) {
      // A Host that installs something else would answer from another route, so
      // probing on would report that route's verdict as this model's.
      outcome = failure(`host installed ${applied.value.selected.provider}/${applied.value.selected.model}`)
    } else {
      const opened = await deps.openSession(sessionId)
      handle = opened
      outcome = await new Promise<string | null>((resolve) => {
        // A mutable record, not local bindings: an event delivered while
        // subscribing settles the probe before its timer or disposer exists.
        const state: ProbeSettlement = { settled: false, timer: undefined, off: undefined }
        const finish = (result: string | null): void => {
          if (state.settled) return
          state.settled = true
          if (state.timer !== undefined) clearTimeout(state.timer)
          state.off?.()
          resolve(result === null ? null : failure(result))
        }
        state.off = opened.subscribe((event) => {
          // The first assistant message already proves the route answered; a turn
          // that ends without one carries the wire failure text.
          if (event.type === 'assistant/message') { finish(null); return }
          if (event.type !== 'turn/end') return
          finish(turnFailureText(event.data) ?? null)
        })
        state.timer = setTimeout(() => { finish(`no answer within ${String(timeout)} ms`) }, timeout)
        void opened.prompt(PROBE_PROMPT).then((rejected) => {
          if (rejected !== null) finish(rejected)
        }).catch((error: unknown) => { finish(thrownText(error)) })
      })
    }
    if (previous === null) return outcome
    if (previous.provider === request.provider && previous.model === request.model) return outcome
    const restored = await deps.selectModel({ sessionId, ...previous })
    if (!restored.ok && outcome === null) {
      outcome = `default model left on ${route}: ${restored.error.code}: ${restored.error.message}`
    }
  } catch (error: unknown) {
    outcome = failure(thrownText(error))
  } finally {
    handle?.release()
  }
  return outcome
}
