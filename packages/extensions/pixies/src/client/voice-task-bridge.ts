/**
 * Wire contract between the main process's `VoiceOrchestrator` and the
 * renderer's session face. Main owns audio and shortcuts; the renderer owns
 * `sessions.create()` / `prompt()` / `cancel()`, so task sessions are created
 * here and their real ids are reported back before any cancel can target them.
 * @module @deepseek-ai/dsh-pixies/client/voice-task-bridge
 */

/** Main → renderer commands. */
export type PixiesVoiceTaskEvent =
  | { readonly type: 'start'; readonly taskId: string; readonly text: string }
  | { readonly type: 'cancel'; readonly taskId: string; readonly sessionId: string; readonly source: string }
  | { readonly type: 'steer'; readonly taskId: string; readonly sessionId: string; readonly text: string }
  | { readonly type: 'user-message'; readonly text: string }
  | { readonly type: 'answer'; readonly text: string }
  | { readonly type: 'speak'; readonly taskId: string; readonly text: string }
  | { readonly type: 'stop-playback' }
  | { readonly type: 'task-state'; readonly tasks: readonly PixiesTaskGroup[] }
  /** The main process owns routing; `false` keeps the half-duplex round. */
  | { readonly type: 'mode'; readonly orchestrated: boolean }

/** Task phases the renderer may display; mirrors the main-process registry. */
export type PixiesTaskPhase =
  | 'RECEIVED' | 'RUNNING' | 'READY' | 'SPEAKING' | 'DONE'
  | 'CANCELLED' | 'FAILED' | 'EXPIRED'

/** One task group projected by the main process's task presenter. */
export interface PixiesTaskGroup {
  readonly taskId: string
  /** Empty until the renderer reports the real host session id. */
  readonly sessionId: string
  /** The original spoken request. */
  readonly text: string
  readonly phase: PixiesTaskPhase
  /** Present once the task reported a speakable result. */
  readonly summary?: string
  /** Still running, ready, or being spoken; terminal groups stay as history. */
  readonly active: boolean
  /** Owns the audio output right now. */
  readonly speaking: boolean
  /** Waiting behind the speaking task in the arbiter queue. */
  readonly queuedSpeech: boolean
}

/** Non-secret Host tunables the renderer relays to the Electron main process. */
export interface PixiesOrchestrationSpecs {
  /** Maximum simultaneously running task sessions. */
  readonly maxConcurrentTasks: number
  /** What a full pool does with a new task. */
  readonly overflowPolicy: 'queue' | 'reject'
  /** Maximum waiting results before the arbiter drops the newest arrival. */
  readonly maxQueue: number
  /** Milliseconds after which a pending result is too old to speak. */
  readonly speechTtlMs: number
  /** Whether repeated completion notices for one task collapse. */
  readonly dedupe: boolean
}

/** Renderer → main notices. */
export type PixiesVoiceTaskNotice =
  | { readonly type: 'session-bound'; readonly taskId: string; readonly sessionId: string }
  | { readonly type: 'completed'; readonly taskId: string; readonly summary: string }
  | { readonly type: 'failed'; readonly taskId: string; readonly reason: string }
  | { readonly type: 'diagnostic'; readonly source: string; readonly reason: string }
  | { readonly type: 'orchestration-specs'; readonly specs: PixiesOrchestrationSpecs }
  /** One typed utterance; main routes it exactly like a final transcript. */
  | { readonly type: 'utterance'; readonly text: string }

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Narrow one relayed orchestration snapshot at a wire boundary. A malformed
 * tunable leaves the Electron launch-time defaults in charge.
 * @param value - untrusted nested IPC payload.
 * @returns whether every tunable has the documented type and range.
 */
export function isPixiesOrchestrationSpecs(value: unknown): value is PixiesOrchestrationSpecs {
  const object = record(value)
  if (object === undefined) return false
  const maxConcurrentTasks = object.maxConcurrentTasks
  const maxQueue = object.maxQueue
  const speechTtlMs = object.speechTtlMs
  return typeof maxConcurrentTasks === 'number'
    && Number.isSafeInteger(maxConcurrentTasks) && maxConcurrentTasks > 0
    && (object.overflowPolicy === 'queue' || object.overflowPolicy === 'reject')
    && typeof maxQueue === 'number' && Number.isSafeInteger(maxQueue) && maxQueue > 0
    && typeof speechTtlMs === 'number' && Number.isSafeInteger(speechTtlMs) && speechTtlMs > 0
    && typeof object.dedupe === 'boolean'
}

const TASK_PHASES: ReadonlySet<string> = new Set<string>([
  'RECEIVED', 'RUNNING', 'READY', 'SPEAKING', 'DONE', 'CANCELLED', 'FAILED', 'EXPIRED',
])

/**
 * Narrow one projected task group at the IPC boundary.
 * @param value - untrusted nested IPC payload.
 * @returns whether every field has the documented type.
 */
export function isPixiesTaskGroup(value: unknown): value is PixiesTaskGroup {
  const object = record(value)
  if (object === undefined) return false
  return typeof object.taskId === 'string' && typeof object.sessionId === 'string'
    && typeof object.text === 'string'
    && typeof object.phase === 'string' && TASK_PHASES.has(object.phase)
    && (object.summary === undefined || typeof object.summary === 'string')
    && typeof object.active === 'boolean'
    && typeof object.speaking === 'boolean'
    && typeof object.queuedSpeech === 'boolean'
}

/**
 * Narrow one wire payload; an unknown shape is ignored, never executed.
 * @param value - an untrusted IPC payload.
 * @returns whether the payload is a documented main-to-renderer command.
 */
export function isPixiesVoiceTaskEvent(value: unknown): value is PixiesVoiceTaskEvent {
  const object = record(value)
  if (object === undefined) return false
  switch (object.type) {
    case 'start':
    case 'speak':
      return typeof object.taskId === 'string' && typeof object.text === 'string'
    case 'cancel':
      return typeof object.taskId === 'string' && typeof object.sessionId === 'string'
        && typeof object.source === 'string'
    case 'steer':
      return typeof object.taskId === 'string' && typeof object.sessionId === 'string'
        && typeof object.text === 'string'
    case 'user-message':
    case 'answer':
      return typeof object.text === 'string'
    case 'stop-playback':
      return true
    case 'task-state':
      return Array.isArray(object.tasks) && object.tasks.every(isPixiesTaskGroup)
    case 'mode':
      return typeof object.orchestrated === 'boolean'
    default:
      return false
  }
}

/**
 * Narrow one renderer notice at the main-process IPC boundary.
 * @param value - an untrusted IPC payload.
 * @returns whether the payload is a documented renderer-to-main notice.
 */
export function isPixiesVoiceTaskNotice(value: unknown): value is PixiesVoiceTaskNotice {
  const object = record(value)
  if (object === undefined) return false
  switch (object.type) {
    case 'session-bound':
      return typeof object.taskId === 'string' && typeof object.sessionId === 'string'
    case 'completed':
      return typeof object.taskId === 'string' && typeof object.summary === 'string'
    case 'failed':
      return typeof object.taskId === 'string' && typeof object.reason === 'string'
    case 'diagnostic':
      return typeof object.source === 'string' && typeof object.reason === 'string'
    case 'orchestration-specs':
      return isPixiesOrchestrationSpecs(object.specs)
    case 'utterance':
      return typeof object.text === 'string' && object.text !== ''
    default:
      return false
  }
}

/** Lifecycle events one task session reports back to the orchestrator. */
export interface VoiceTaskLifecycle {
  /** The real host session id, available before the task's first turn. */
  readonly onBound: (sessionId: string) => void
  /** A speakable summary, emitted once at `turn/end`. */
  readonly onComplete: (summary: string) => void
  /** A terminal failure; must not leave the task RUNNING in the registry. */
  readonly onFailure: (reason: string) => void
}

/** Session-side operations, implemented by the plugin's client face. */
export interface VoiceTaskSessionOps {
  /** Create, configure and prompt one task session, reporting its lifecycle. */
  start(taskId: string, text: string, hooks: VoiceTaskLifecycle): Promise<void>
  /** Cancel the task session bound to a taskId. */
  cancel(taskId: string, sessionId: string): Promise<void>
  /**
   * Interrupt one running task session with a fresh prompt.
   * @returns a failure reason, or null when the steer was accepted.
   */
  steer(taskId: string, sessionId: string, text: string): Promise<string | null>
  /** Prompt the front-line session to answer a follow-up. */
  promptFront(text: string): Promise<void>
  /**
   * Write a durable `user/message` result summary to the front-line session
   * without waking its agent.
   * @returns a failure reason, or null when the summary was committed.
   */
  appendFront(text: string): Promise<string | null>
  /** Speak one result through the existing reply-playback bridge. */
  speak(taskId: string, text: string): void
  /** Stop reply playback immediately. */
  stopPlayback(): void
}

/** Channels supplied by the preload bridge plus the session operations they drive. */
export interface VoiceTaskBridgeDeps {
  readonly onVoiceTask?: ((listener: (event: unknown) => void) => () => void) | undefined
  readonly notifyVoiceTask?: ((notice: unknown) => void) | undefined
  /** Receives every projected task-state snapshot, oldest group first. */
  readonly onTaskState?: ((tasks: readonly PixiesTaskGroup[]) => void) | undefined
  /** Receives the main process's routing mode; typed input follows it. */
  readonly onMode?: ((orchestrated: boolean) => void) | undefined
  readonly ops: VoiceTaskSessionOps
}

/**
 * Extract the speakable text of one durable `assistant/message` event. A task
 * result summary is the concatenation of that turn's text blocks.
 * @param event - one session event from a task follower.
 * @returns the text, or an empty string for any other payload.
 */
export function assistantMessageText(event: unknown): string {
  const object = record(event)
  if (object === undefined || object.type !== 'assistant/message') return ''
  const data = record(object.data)
  const message = data === undefined ? undefined : record(data.message)
  if (message === undefined || !Array.isArray(message.content)) return ''
  const parts: string[] = []
  for (const block of message.content) {
    const item = record(block)
    if (item?.type === 'text' && typeof item.text === 'string') parts.push(item.text)
  }
  return parts.join('')
}

function assertNever(value: never): never {
  throw new Error(`unreachable voice task event: ${JSON.stringify(value)}`)
}

/**
 * Subscribe to orchestration commands and translate them into session calls.
 * @param deps - bridge channels and the session operations to execute.
 * @returns a disposer; a no-op when the bridge predates this channel.
 */
export function startPixiesVoiceTaskBridge(deps: VoiceTaskBridgeDeps): () => void {
  const { onVoiceTask, notifyVoiceTask, onTaskState, onMode, ops } = deps
  if (onVoiceTask === undefined) return () => {}
  return onVoiceTask((event: unknown) => {
    if (!isPixiesVoiceTaskEvent(event)) return
    switch (event.type) {
      case 'start': {
        const hooks: VoiceTaskLifecycle = {
          onBound: (sessionId) => {
            notifyVoiceTask?.({ type: 'session-bound', taskId: event.taskId, sessionId })
          },
          onComplete: (summary) => {
            notifyVoiceTask?.({ type: 'completed', taskId: event.taskId, summary })
          },
          onFailure: (reason) => {
            notifyVoiceTask?.({ type: 'failed', taskId: event.taskId, reason })
          },
        }
        void ops.start(event.taskId, event.text, hooks).catch((error: unknown) => {
          hooks.onFailure(error instanceof Error ? error.message : String(error))
        })
        break
      }
      case 'cancel':
        void ops.cancel(event.taskId, event.sessionId).catch(() => undefined)
        break
      case 'steer': {
        const failureOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
        void ops.steer(event.taskId, event.sessionId, event.text)
          .then((failure) => {
            if (failure !== null) notifyVoiceTask?.({ type: 'failed', taskId: event.taskId, reason: failure })
          })
          .catch((error: unknown) => {
            notifyVoiceTask?.({ type: 'failed', taskId: event.taskId, reason: failureOf(error) })
          })
        break
      }
      case 'user-message': {
        const failureOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
        void ops.appendFront(event.text)
          .then((failure) => {
            if (failure !== null) notifyVoiceTask?.({ type: 'diagnostic', source: 'front-journal', reason: failure })
          })
          .catch((error: unknown) => {
            notifyVoiceTask?.({ type: 'diagnostic', source: 'front-journal', reason: failureOf(error) })
          })
        break
      }
      case 'answer':
        void ops.promptFront(event.text).catch(() => undefined)
        break
      case 'speak':
        ops.speak(event.taskId, event.text)
        break
      case 'stop-playback':
        ops.stopPlayback()
        break
      case 'task-state':
        onTaskState?.(event.tasks)
        break
      case 'mode':
        onMode?.(event.orchestrated)
        break
      default:
        assertNever(event)
    }
  })
}
