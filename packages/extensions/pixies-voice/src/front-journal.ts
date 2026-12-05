/**
 * Durable result-summary journal for the Pixies front-line session. The client
 * session face only exposes `prompt()`, which always wakes the agent; this
 * Remote writes a `user/message` event with `surfaceOp: 'append'` so a task
 * result is reconstructable from the session log without starting a turn.
 * @module @deepseek-ai/dsh-pixies-voice/front-journal
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: declares `ctx.agents` on the Host Context.
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  Remote, RemoteError, TypertRemoteService, principalOf,
  type Principal,
} from '@deepseek-ai/dsh-typert-protocol'
import type { OrchestrationSpecs } from './config.ts'

/** Upper bound on one injected summary; the arbiter already trims spoken text. */
const MAX_SUMMARY_CHARS = 4096

declare module '@deepseek-ai/cordis' {
  interface Context {
    pixiesVoiceFrontJournal: PixiesVoiceFrontJournal
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** @persistenceAttribution */
    'pixies-voice-result': { kind: 'pixies-voice-result'; principal?: Principal }
  }
}

/** Config a Host deployment supplies when mounting the journal. */
export interface FrontJournalConfig {
  /** Non-secret orchestration tunables exposed to the Electron shell. */
  readonly specs: OrchestrationSpecs
}

/** Host-owned journal; the wire namespace is `pixiesVoice`. */
export class PixiesVoiceFrontJournal extends TypertRemoteService {
  static inject = ['agents']
  private readonly specs: OrchestrationSpecs

  constructor(ctx: Context, config: FrontJournalConfig) {
    super(ctx, 'pixiesVoiceFrontJournal', { namespace: 'pixiesVoice' })
    this.specs = config.specs
  }

  /**
   * Expose the deployment's non-secret orchestration tunables. The Electron
   * main process owns the task registry and speech arbiter but cannot read
   * `cordis.yml`, so the renderer relays this read-only snapshot over its wire.
   * @returns the resolved concurrency and arbiter tunables.
   */
  @Remote({ name: 'getOrchestrationSpecs' })
  getOrchestrationSpecs(): OrchestrationSpecs {
    return this.specs
  }

  /**
   * Append one task-result summary as a durable user message without waking
   * the front-line agent.
   * @param sessionId - front-line session id, authorized by the Gateway.
   * @param text - the summary; surrounding whitespace is dropped.
   * @returns the committed event sequence.
   * @throws {RemoteError} `gateway/bad-request` for an empty or oversized
   *   summary, `session/not-found` when no live root owns that session.
   */
  @Remote({ name: 'appendFrontMessage', resources: { session: sessionId => sessionId } })
  appendFrontMessage(sessionId: SessionId, text: string): number {
    const trimmed = text.trim()
    if (trimmed === '' || trimmed.length > MAX_SUMMARY_CHARS) {
      throw new RemoteError('gateway/bad-request',
        `pixies voice: summary must contain 1..${String(MAX_SUMMARY_CHARS)} characters`, {})
    }
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined || agent.session.header.origin === 'subagent') {
      throw new RemoteError('session/not-found',
        `session "${sessionId}" is not a live front-line session`, { sessionId })
    }
    const principal = principalOf(this.ctx.invocation)
    const message = createUserMessage({
      content: [{ type: 'text', text: trimmed }],
      source: {
        kind: 'pixies-voice-result',
        ...principal !== undefined ? { principal } : {},
      },
    })
    const event = agent.session.append('user/message', message, { surfaceOp: 'append' })
    return event.seq
  }
}
