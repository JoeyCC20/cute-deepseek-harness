/**
 * Assembly of the four voice seams. It translates intents into registry and
 * arbiter events, then turns their effects into injected side effects. The
 * renderer owns `sessions.create()` / `prompt()`; the main process owns audio,
 * so a real session id arrives later through `onSessionBound()`.
 * @module apps/pixies/voice/voice-orchestrator
 */
import { SpeechArbiter } from './speech-arbiter.ts'
import { IntentRouter } from './intent-router.ts'
import { CreateOnlyTaskRouter } from './task-router.ts'
import { VoiceTaskRegistry } from './voice-task-registry.ts'
import { unreachable } from './types.ts'
import type { ArbiterEffect, DropReason } from './speech-arbiter.ts'
import type { TaskEffect, TaskPhase, VoiceRegistryState } from './voice-task-registry.ts'
import type { CancelSource, VoiceIntent } from './types.ts'
import type { TaskRouter } from './task-router.ts'

/** Everything the surrounding process must actually execute. */
export interface VoiceSideEffects {
  /** Create a task session, apply its model, and prompt it with `text`. */
  startTask(taskId: string, text: string): void
  /** Issue a `SessionCancelRequest` for the bound session. */
  cancelSession(taskId: string, sessionId: string, source: CancelSource): void
  /** Interrupt one running task session and prompt it with a new instruction. */
  steerTask(taskId: string, sessionId: string, text: string): void
  /** Speak one completed result; the arbiter guarantees serialization. */
  speak(taskId: string, summary: string): void
  /** Stop TTS playback immediately. */
  stopPlayback(): void
  /**
   * Write a durable `user/message` to the front-line session without starting
   * a turn: only task-result summaries use this; a follow-up prompt writes its
   * own durable message through the prompt RPC.
   */
  appendUserMessage(text: string): void
  /** Answer a follow-up directly from the front-line session. */
  answer(text: string): void
  onPhase?(taskId: string, phase: TaskPhase): void
  onReject?(taskId: string): void
  onDrop?(taskId: string, reason: DropReason): void
}

export interface VoiceOrchestratorDeps {
  readonly effects: VoiceSideEffects
  readonly intents?: IntentRouter
  readonly tasks?: VoiceTaskRegistry
  readonly arbiter?: SpeechArbiter
  readonly router?: TaskRouter
}

export interface VoiceOrchestratorState {
  readonly tasks: VoiceRegistryState
  readonly speaking: string | undefined
  readonly queuedSpeech: readonly string[]
}

/** Events in, side effects out; no Electron, session, or audio imports. */
export class VoiceOrchestrator {
  private readonly effects: VoiceSideEffects
  private readonly intents: IntentRouter
  private readonly tasks: VoiceTaskRegistry
  private readonly arbiter: SpeechArbiter
  private readonly router: TaskRouter
  private counter = 0

  constructor(deps: VoiceOrchestratorDeps) {
    this.effects = deps.effects
    this.intents = deps.intents ?? new IntentRouter()
    this.tasks = deps.tasks ?? new VoiceTaskRegistry()
    this.arbiter = deps.arbiter ?? new SpeechArbiter()
    this.router = deps.router ?? new CreateOnlyTaskRouter()
  }

  /** Immutable snapshot for the presenter and tests. */
  get state(): VoiceOrchestratorState {
    return {
      tasks: this.tasks.state,
      speaking: this.arbiter.state.speaking?.taskId,
      queuedSpeech: this.arbiter.state.queued.map(item => item.taskId),
    }
  }

  /** Resolve one final transcript and apply the resulting intent. */
  async onFinalTranscript(text: string): Promise<VoiceIntent> {
    const { intent } = await this.intents.route(text)
    if (intent.kind === 'spawn') {
      await this.spawn(intent.text)
      return intent
    }
    this.applyNonSpawnIntent(intent)
    return intent
  }

  /** Deterministic stop from `Cmd/Ctrl+Shift+S` or a stop button. */
  stopShortcut(taskId?: string): void {
    const { intent } = this.intents.stopShortcut(taskId)
    this.applyNonSpawnIntent(intent)
  }

  /** Bind the real session id after the renderer's asynchronous create. */
  onSessionBound(taskId: string, sessionId: string): void {
    this.tasks.dispatch({ kind: 'bind', taskId, sessionId })
  }

  /** One TaskFollower observed `turn/end` for its task. */
  onTaskCompleted(taskId: string, summary: string): void {
    this.runTaskEffects(this.tasks.dispatch({ kind: 'completed', taskId, summary }))
  }

  /** A task session failed before it could report a result. */
  onTaskFailed(taskId: string, reason: string): void {
    this.runTaskEffects(this.tasks.dispatch({ kind: 'failed', taskId, reason }))
  }

  /** TTS finished speaking one result. */
  onSpeakDone(taskId: string): void {
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'speak-done', taskId }))
    this.runTaskEffects(this.tasks.dispatch({ kind: 'spoken', taskId }))
  }

  /** A new user utterance: stop playback only, never cancel task sessions. */
  onBargeIn(): void {
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'barge-in' }))
  }

  private async spawn(text: string): Promise<void> {
    this.counter += 1
    const taskId = `voice-task-${String(this.counter)}`
    const decision = await this.router.route({ text, tasks: this.tasks.state.tasks.flatMap(task =>
      task.summary !== undefined
        ? [{ taskId: task.taskId, sessionId: task.sessionId, summary: task.summary }]
        : []) })
    if (decision.kind !== 'new-session') {
      throw new Error(`pixies voice: semantic routing ${decision.kind} is not implemented until P3`)
    }
    this.runTaskEffects(this.tasks.dispatch({ kind: 'submit', taskId, sessionId: '', text }))
  }

  private applyNonSpawnIntent(intent: VoiceIntent): void {
    switch (intent.kind) {
      case 'cancel':
        this.runTaskEffects(this.tasks.dispatch({
          kind: 'cancel',
          source: intent.source,
          ...intent.taskId !== undefined ? { taskId: intent.taskId } : {},
        }))
        break
      case 'steer':
        this.steer(intent.text, intent.taskId)
        break
      case 'answer':
        // `answer()` sends a prompt RPC, which already writes the durable
        // `user/message`. Appending it here too would duplicate the user turn.
        this.effects.answer(intent.text)
        break
      case 'spawn':
        throw new Error('pixies voice: spawn must go through the task router')
      default: unreachable(intent)
    }
  }

  /**
   * Resolve a model steer against the live registry. A steer naming a stale
   * task, or arriving with nothing running, falls back to the front line
   * instead of being dropped or steering an already completed session.
   */
  private steer(text: string, preferredTaskId?: string): void {
    const live = this.tasks.state.tasks.filter(task =>
      (task.phase === 'RECEIVED' || task.phase === 'RUNNING') && task.sessionId !== '')
    const target = preferredTaskId === undefined
      ? live.at(-1)
      : live.find(task => task.taskId === preferredTaskId)
    if (target === undefined) {
      this.effects.answer(text)
      return
    }
    this.effects.steerTask(target.taskId, target.sessionId, text)
  }

  private runTaskEffects(effects: readonly TaskEffect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'start':
          this.effects.startTask(effect.taskId, effect.text)
          break
        case 'cancel-session':
          this.effects.cancelSession(effect.taskId, effect.sessionId, effect.source)
          break
        case 'notify':
          this.runArbiterEffects(this.arbiter.dispatch({
            kind: 'ready', taskId: effect.taskId, summary: effect.summary,
          }))
          this.effects.appendUserMessage(`[任务 ${effect.taskId} 完成] ${effect.summary}`)
          break
        case 'drop-speech':
          this.runArbiterEffects(this.arbiter.dispatch({ kind: 'drop', taskId: effect.taskId }))
          break
        case 'phase':
          this.effects.onPhase?.(effect.taskId, effect.phase)
          break
        case 'reject':
          this.effects.onReject?.(effect.taskId)
          break
        default: unreachable(effect)
      }
    }
  }

  private runArbiterEffects(effects: readonly ArbiterEffect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'speak':
          // Entering SPEAKING before the side effect lets the presenter mark
          // the task that currently owns the audio output.
          this.runTaskEffects(this.tasks.dispatch({ kind: 'speak-start', taskId: effect.taskId }))
          this.effects.speak(effect.taskId, effect.summary)
          break
        case 'stop-playback':
          this.effects.stopPlayback()
          break
        case 'drop':
          this.effects.onDrop?.(effect.taskId, effect.reason)
          break
        default: unreachable(effect)
      }
    }
  }
}
