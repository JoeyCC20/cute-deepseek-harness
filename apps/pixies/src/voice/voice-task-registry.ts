/**
 * Execution-side task registry: `1 main line + N task sessions`. It owns the
 * taskId ↔ sessionId mapping, the state machine, the concurrency gate, and
 * directed cancel. Completion notices leave as `notify` effects for the
 * SpeechArbiter; nothing here wakes the front-line agent.
 * @module apps/pixies/voice/voice-task-registry
 */
import { unreachable } from './types.ts'
import type { CancelSource } from './types.ts'

export type TaskPhase =
  | 'RECEIVED' | 'RUNNING' | 'READY' | 'SPEAKING' | 'DONE'
  | 'CANCELLED' | 'FAILED' | 'EXPIRED'

/** Immutable view of one task. */
export interface VoiceTaskSnapshot {
  readonly taskId: string
  readonly sessionId: string
  readonly text: string
  readonly phase: TaskPhase
  readonly summary?: string
}

interface MutableTask {
  readonly taskId: string
  sessionId: string
  readonly text: string
  phase: TaskPhase
  summary?: string
}

export type TaskEvent =
  | { readonly kind: 'submit'; readonly taskId: string; readonly sessionId: string; readonly text: string }
  /** Binds the real session id after an asynchronous `sessions.create()`. */
  | { readonly kind: 'bind'; readonly taskId: string; readonly sessionId: string }
  | { readonly kind: 'started'; readonly taskId: string }
  | { readonly kind: 'completed'; readonly taskId: string; readonly summary: string }
  | { readonly kind: 'failed'; readonly taskId: string; readonly reason: string }
  | { readonly kind: 'speak-start'; readonly taskId: string }
  | { readonly kind: 'spoken'; readonly taskId: string }
  /** Re-announce an already finished result whose playback was interrupted. */
  | { readonly kind: 'respeak'; readonly taskId: string }
  | { readonly kind: 'cancel'; readonly source: CancelSource; readonly taskId?: string }
  | { readonly kind: 'expire'; readonly taskId: string }

export type TaskEffect =
  | { readonly kind: 'start'; readonly taskId: string; readonly sessionId: string; readonly text: string }
  | { readonly kind: 'cancel-session'; readonly taskId: string; readonly sessionId: string; readonly source: CancelSource }
  | { readonly kind: 'notify'; readonly taskId: string; readonly summary: string }
  | { readonly kind: 'drop-speech'; readonly taskId: string }
  | { readonly kind: 'phase'; readonly taskId: string; readonly phase: TaskPhase }
  | { readonly kind: 'reject'; readonly taskId: string }

export interface VoiceRegistryDeps {
  /** Maximum simultaneously running task sessions. Defaults to 3. */
  readonly maxConcurrentTasks?: number
  /** What a full pool does with a new task. Defaults to queueing. */
  readonly overflowPolicy?: 'queue' | 'reject'
}

export interface VoiceRegistryState {
  readonly tasks: readonly VoiceTaskSnapshot[]
  readonly running: readonly string[]
  readonly queued: readonly string[]
}

const TERMINAL: ReadonlySet<TaskPhase> = new Set<TaskPhase>(['DONE', 'CANCELLED', 'FAILED', 'EXPIRED'])

/** Events in, effects out; callers execute the effects against real sessions. */
export class VoiceTaskRegistry {
  private readonly tasks = new Map<string, MutableTask>()
  private readonly running = new Set<string>()
  private queue: string[] = []
  private readonly max: number
  private readonly overflow: 'queue' | 'reject'

  constructor(deps: VoiceRegistryDeps = {}) {
    this.max = deps.maxConcurrentTasks ?? 3
    this.overflow = deps.overflowPolicy ?? 'queue'
  }

  /** Immutable snapshot for the presenter and tests. */
  get state(): VoiceRegistryState {
    return {
      tasks: [...this.tasks.values()].map(task => ({
        taskId: task.taskId,
        sessionId: task.sessionId,
        text: task.text,
        phase: task.phase,
        ...task.summary !== undefined ? { summary: task.summary } : {},
      })),
      running: [...this.running],
      queued: [...this.queue],
    }
  }

  /** Apply one event and return the effects the caller must execute, in order. */
  dispatch(event: TaskEvent): readonly TaskEffect[] {
    const effects: TaskEffect[] = []
    switch (event.kind) {
      case 'submit': this.submit(event, effects); break
      case 'bind': this.bind(event); break
      case 'started': this.toPhase(event.taskId, 'RUNNING', effects); break
      case 'completed': this.complete(event, effects); break
      case 'failed': this.fail(event, effects); break
      case 'speak-start': this.toPhase(event.taskId, 'SPEAKING', effects); break
      case 'spoken': this.spoken(event.taskId, effects); break
      case 'respeak': this.respeak(event.taskId, effects); break
      case 'cancel': this.cancel(event, effects); break
      case 'expire': this.expire(event.taskId, effects); break
      default: unreachable(event)
    }
    return effects
  }

  private submit(event: Extract<TaskEvent, { kind: 'submit' }>, effects: TaskEffect[]): void {
    if (this.tasks.has(event.taskId)) {
      effects.push({ kind: 'reject', taskId: event.taskId })
      return
    }
    const task: MutableTask = {
      taskId: event.taskId, sessionId: event.sessionId, text: event.text, phase: 'RECEIVED',
    }
    this.tasks.set(event.taskId, task)
    effects.push({ kind: 'phase', taskId: event.taskId, phase: 'RECEIVED' })
    if (this.running.size >= this.max && this.overflow === 'reject') {
      task.phase = 'FAILED'
      effects.push({ kind: 'phase', taskId: event.taskId, phase: 'FAILED' })
      effects.push({ kind: 'reject', taskId: event.taskId })
      return
    }
    this.queue.push(event.taskId)
    this.pump(effects)
  }

  private bind(event: Extract<TaskEvent, { kind: 'bind' }>): void {
    const task = this.tasks.get(event.taskId)
    if (task === undefined || TERMINAL.has(task.phase)) return
    task.sessionId = event.sessionId
  }

  private pump(effects: TaskEffect[]): void {
    while (this.running.size < this.max) {
      const taskId = this.queue.shift()
      if (taskId === undefined) break
      const task = this.tasks.get(taskId)
      if (task === undefined || task.phase !== 'RECEIVED') continue
      task.phase = 'RUNNING'
      this.running.add(taskId)
      effects.push({ kind: 'phase', taskId, phase: 'RUNNING' })
      effects.push({ kind: 'start', taskId, sessionId: task.sessionId, text: task.text })
    }
  }

  private toPhase(taskId: string, phase: TaskPhase, effects: TaskEffect[]): void {
    const task = this.tasks.get(taskId)
    if (task === undefined || task.phase === phase || TERMINAL.has(task.phase)) return
    task.phase = phase
    effects.push({ kind: 'phase', taskId, phase })
  }

  private complete(event: Extract<TaskEvent, { kind: 'completed' }>, effects: TaskEffect[]): void {
    const task = this.tasks.get(event.taskId)
    if (task === undefined || TERMINAL.has(task.phase) || task.phase === 'READY') return
    task.phase = 'READY'
    task.summary = event.summary
    this.running.delete(event.taskId)
    effects.push({ kind: 'phase', taskId: event.taskId, phase: 'READY' })
    effects.push({ kind: 'notify', taskId: event.taskId, summary: event.summary })
    this.pump(effects)
  }

  private fail(event: Extract<TaskEvent, { kind: 'failed' }>, effects: TaskEffect[]): void {
    const task = this.tasks.get(event.taskId)
    if (task === undefined || TERMINAL.has(task.phase)) return
    task.phase = 'FAILED'
    this.running.delete(event.taskId)
    effects.push({ kind: 'phase', taskId: event.taskId, phase: 'FAILED' })
    this.pump(effects)
  }

  private spoken(taskId: string, effects: TaskEffect[]): void {
    this.toPhase(taskId, 'DONE', effects)
    this.running.delete(taskId)
    this.pump(effects)
  }

  /**
   * Re-open a finished result so an interrupted announcement can be spoken
   * again as a new instruction. Only an already spoken result qualifies; a
   * cancelled or failed task stays terminal.
   */
  private respeak(taskId: string, effects: TaskEffect[]): void {
    const task = this.tasks.get(taskId)
    if (task === undefined || task.phase !== 'DONE') return
    task.phase = 'READY'
    effects.push({ kind: 'phase', taskId, phase: 'READY' })
  }

  /** The active task: the one being spoken, else the most recently started. */
  private activeTaskId(): string | undefined {
    for (const task of this.tasks.values()) {
      if (task.phase === 'SPEAKING') return task.taskId
    }
    const running = [...this.running]
    return running[running.length - 1]
  }

  private cancel(event: Extract<TaskEvent, { kind: 'cancel' }>, effects: TaskEffect[]): void {
    const taskId = event.taskId ?? this.activeTaskId()
    // No active task is an ordinary idle stop, not a configuration failure.
    if (taskId === undefined) return
    const task = this.tasks.get(taskId)
    if (task === undefined || TERMINAL.has(task.phase)) return
    task.phase = 'CANCELLED'
    this.running.delete(taskId)
    this.queue = this.queue.filter(id => id !== taskId)
    effects.push({ kind: 'phase', taskId, phase: 'CANCELLED' })
    effects.push({ kind: 'cancel-session', taskId, sessionId: task.sessionId, source: event.source })
    effects.push({ kind: 'drop-speech', taskId })
    this.pump(effects)
  }

  private expire(taskId: string, effects: TaskEffect[]): void {
    const task = this.tasks.get(taskId)
    if (task === undefined || TERMINAL.has(task.phase)) return
    task.phase = 'EXPIRED'
    this.running.delete(taskId)
    this.queue = this.queue.filter(id => id !== taskId)
    effects.push({ kind: 'phase', taskId, phase: 'EXPIRED' })
    effects.push({ kind: 'drop-speech', taskId })
    this.pump(effects)
  }
}
