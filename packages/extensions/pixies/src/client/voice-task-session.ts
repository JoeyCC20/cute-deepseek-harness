/**
 * Renderer-owned lifetime of the background task sessions. One task owns one
 * freshly created session, a live-event follower with its own watermark, and a
 * single completion notice at `turn/end`. The main process only ever sees
 * task ids and notices; `ctx.sessions` never crosses the IPC boundary.
 * @module @deepseek-ai/dsh-pixies/client/voice-task-session
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { turnFailureText } from './turn-failure.ts'
import { spokenReplyText } from './voice-summary.ts'
import {
  assistantMessageText, type VoiceTaskLifecycle, type VoiceTaskSessionOps,
} from './voice-task-bridge.ts'

/** One durable session event as observed by a task follower. */
export interface VoiceTaskEvent {
  readonly seq: number
  readonly type: string
  readonly data: unknown
}

/** A retained task session, opened from the real client sessions face. */
export interface VoiceTaskSessionHandle {
  readonly sessionId: SessionId
  /** Subscribe to live durable events, seeded past the opening snapshot. */
  readonly subscribe: (listener: (event: VoiceTaskEvent) => void) => () => void
  /** Send the task prompt; an error string means the prompt was rejected. */
  readonly prompt: (text: string) => Promise<string | null>
  /** Interrupt the running turn and replace it with a new instruction. */
  readonly steer: (text: string) => Promise<string | null>
  /** Cancel the running turn. */
  readonly cancel: () => Promise<void>
  /** Release the retained reference. */
  readonly release: () => void
}

/** Host operations the task-session bridge needs, provided by the plugin face. */
export interface VoiceTaskSessionDeps {
  /** Create the fresh task session; a task never reuses the front line. */
  readonly createSession: () => Promise<SessionId>
  /** Retain and open the created session before its prompt is sent. */
  readonly openSession: (sessionId: SessionId) => Promise<VoiceTaskSessionHandle>
  /** Apply the configured background model to the new session. */
  readonly applyTaskModel: (sessionId: SessionId) => Promise<void>
  /**
   * Report a model re-application that failed for one live task session. The
   * running turn keeps its previous route, so this is a visible diagnostic
   * rather than a task failure.
   */
  readonly reportModelRefreshFailure: (sessionId: SessionId, reason: string) => void
  /** Prompt the front-line session to answer a follow-up. */
  readonly promptFront: (text: string) => Promise<void>
  /**
   * Append a result summary as a durable `user/message` without starting a
   * turn.
   * @returns a failure reason, or null when the summary was committed.
   */
  readonly appendFrontMessage: (text: string) => Promise<string | null>
  /** Speak one result through the existing reply-playback bridge. */
  readonly speak: (text: string) => void
  /** Stop reply playback immediately. */
  readonly stopPlayback: () => void
  /**
   * Observe every live event of one task session before the follower folds it.
   * The transcript feed consumes this to show a task's own work rows.
   */
  readonly onTaskEvent?: (taskId: string, sessionId: SessionId, event: VoiceTaskEvent) => void
}

/** Mutable follower state shared between `start()` and a later steer. */
interface TaskFollowerState {
  settled: boolean
  /** Turn ends belonging to a turn that a steer already interrupted. */
  ignoredTurnEnds: number
  reply: string
}

interface ActiveTask {
  readonly handle: VoiceTaskSessionHandle
  readonly state: TaskFollowerState
}

/** Bridge operations plus their teardown. */
export interface PixiesVoiceTaskSessions extends VoiceTaskSessionOps {
  /**
   * Re-apply the configured background model to every live task session. An
   * adapter or credential change can retire the route a running task selected,
   * and a task never re-reads the catalog on its own.
   */
  readonly refreshTaskModels: () => Promise<void>
  readonly dispose: () => void
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the session operations consumed by `startPixiesVoiceTaskBridge`.
 * @param deps - host session operations and the playback sinks.
 * @returns the operations, the model refresh, and a disposer that releases every
 * retained session.
 */
export function createPixiesVoiceTaskSessions(deps: VoiceTaskSessionDeps): PixiesVoiceTaskSessions {
  const active = new Map<string, ActiveTask>()
  let disposed = false

  const release = (taskId: string): void => {
    const entry = active.get(taskId)
    if (entry === undefined) return
    active.delete(taskId)
    entry.handle.release()
  }

  const start = async (taskId: string, text: string, hooks: VoiceTaskLifecycle): Promise<void> => {
    let handle: VoiceTaskSessionHandle | undefined
    let tracked = false
    let disposeEvents: (() => void) | undefined
    let cleanedUp = false
    // A mutable record, not local booleans: TypeScript's control flow would
    // otherwise narrow the flags to their initial values outside the closures.
    const state: TaskFollowerState = { settled: false, ignoredTurnEnds: 0, reply: '' }
    /** Idempotent: a completion notice can race with a rejected prompt. */
    const cleanup = (): void => {
      if (cleanedUp) return
      cleanedUp = true
      disposeEvents?.()
      if (tracked) release(taskId)
      else handle?.release()
    }
    try {
      const sessionId = await deps.createSession()
      // Bind before the model lookup or the prompt: a cancel must be able to
      // reach this session even while it is still being configured.
      hooks.onBound(sessionId)
      await deps.applyTaskModel(sessionId)
      handle = await deps.openSession(sessionId)
      if (disposed) {
        cleanup()
        hooks.onFailure('voice task bridge disposed')
        return
      }
      const opened = handle
      active.set(taskId, { handle: opened, state })
      tracked = true
      const settle = (failure: string | undefined): void => {
        if (state.settled) return
        state.settled = true
        const summary = spokenReplyText(state.reply).trim()
        // An empty summary would never produce a TTS terminal event and would
        // stall the arbiter, so report it as a failure instead of a completion.
        if (summary === '') hooks.onFailure(failure ?? 'task session produced no speakable result')
        else hooks.onComplete(summary)
        cleanup()
      }
      disposeEvents = opened.subscribe((event) => {
        deps.onTaskEvent?.(taskId, opened.sessionId, event)
        if (event.type === 'assistant/message') {
          // A new turn has begun, so the interrupted turn is already over even
          // if its `turn/end` never arrived.
          state.ignoredTurnEnds = 0
          const part = assistantMessageText(event)
          if (part !== '') state.reply = state.reply === '' ? part : `${state.reply}\n${part}`
          return
        }
        if (event.type !== 'turn/end') return
        // Only the turn a steer aborted may be skipped, and only while nothing
        // has been produced since: a result that arrived must never be
        // swallowed, or the task would never complete and never be announced.
        if (state.ignoredTurnEnds > 0 && state.reply === '') {
          state.ignoredTurnEnds -= 1
          return
        }
        state.ignoredTurnEnds = 0
        settle(turnFailureText(event.data))
      })
      const promptFailure = await opened.prompt(text)
      if (promptFailure !== null) settle(promptFailure)
    } catch (error: unknown) {
      cleanup()
      if (!state.settled) hooks.onFailure(failureText(error))
    }
  }

  const applyTaskModels = async (): Promise<void> => {
    for (const [taskId, entry] of [...active]) {
      // An earlier await can retire this task through cancel, settle or dispose.
      if (disposed || active.get(taskId) !== entry) continue
      try {
        await deps.applyTaskModel(entry.handle.sessionId)
      } catch (error: unknown) {
        deps.reportModelRefreshFailure(entry.handle.sessionId, failureText(error))
      }
    }
  }

  // Invalidations arrive as separate events, so one chain keeps a single
  // catalog read in flight and lets the last read win.
  let refreshes: Promise<void> = Promise.resolve()

  const refreshTaskModels = (): Promise<void> => {
    // The same step on both sides: a rejected link must not poison later ones.
    refreshes = refreshes.then(applyTaskModels, applyTaskModels)
    return refreshes
  }

  /** Resolve an active task by its id, falling back to the Host session id. */
  const findActive = (taskId: string, sessionId: string): ActiveTask | undefined =>
    active.get(taskId) ?? [...active.values()].find(entry => entry.handle.sessionId === sessionId)

  const cancel = async (taskId: string, sessionId: string): Promise<void> => {
    const entry = findActive(taskId, sessionId)
    if (entry === undefined) return
    try {
      await entry.handle.cancel()
    } finally {
      for (const [id, value] of active) {
        if (value === entry) release(id)
      }
    }
  }

  const steer = async (taskId: string, sessionId: string, text: string): Promise<string | null> => {
    const entry = findActive(taskId, sessionId)
    if (entry === undefined) return null
    // `prompt(text, 'steer')` interrupts the current turn. Its `turn/end`
    // belongs to the aborted turn, so the follower must not settle on it.
    entry.state.ignoredTurnEnds += 1
    entry.state.reply = ''
    return await entry.handle.steer(text)
  }

  return {
    start,
    cancel,
    steer,
    promptFront: text => deps.promptFront(text),
    appendFront: text => deps.appendFrontMessage(text),
    speak: (_taskId, text) => { deps.speak(text) },
    stopPlayback: () => { deps.stopPlayback() },
    refreshTaskModels,
    dispose: () => {
      disposed = true
      for (const taskId of [...active.keys()]) release(taskId)
    },
  }
}
