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
import {
  cleanForSpeech, fillReason, maxUrgency, parseTaskDelivery, prefixLongWait, retryAnswer,
} from './task-delivery.ts'
import { VoiceTaskRegistry } from './voice-task-registry.ts'
import { unreachable } from './types.ts'
import type { ArbiterEffect, DropReason, SpeechItem } from './speech-arbiter.ts'
import type { TaskEffect, TaskPhase, VoiceRegistryState } from './voice-task-registry.ts'
import type { CancelSource, VoiceIntent } from './types.ts'
import type { TaskRouter } from './task-router.ts'
import type { Urgency, VoiceContract } from './voice-contract.ts'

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
  /**
   * The configured conventions (markers, urgency, timeout, phrases). Absence
   * keeps the previous behaviour: raw summaries, no urgency, no timeout.
   */
  readonly contract?: VoiceContract
  /** Injected clock for deterministic elapsed-time tests. */
  readonly now?: () => number
  /**
   * Whether a new instruction should interrupt the announcement that is
   * currently playing. Defaults to interrupting for anything that changes the
   * work (a new task, a steer, a cancel) and to leaving a front-line answer
   * playing unless the instruction demands immediacy.
   */
  readonly shouldInterruptPlayback?: (context: PlaybackInterruptionContext) => boolean
  /**
   * Whether a result whose playback was interrupted is still worth announcing
   * once the interrupting reply finished. Defaults to re-announcing it; a
   * rejection is final for that interruption.
   */
  readonly shouldRespeak?: (item: SpeechItem) => boolean
}

/** What one new instruction looks like to the playback-interruption policy. */
export interface PlaybackInterruptionContext {
  /** The intent the new instruction resolved to. */
  readonly intent: VoiceIntent
  /** The result currently being spoken, if any. */
  readonly speaking: SpeechItem | undefined
  /** Results waiting behind it. */
  readonly queued: readonly SpeechItem[]
}

/**
 * Default interruption policy: an instruction that changes the work makes the
 * running announcement stale, while a front-line answer does not — unless the
 * instruction itself demands immediacy.
 * @param context - the new instruction and the current playback state.
 * @returns whether the current playback must be interrupted.
 */
export function interruptsChangingWork(context: PlaybackInterruptionContext): boolean {
  return context.intent.kind !== 'answer' || context.intent.urgency === 'now'
}

export interface VoiceOrchestratorState {
  readonly tasks: VoiceRegistryState
  readonly speaking: string | undefined
  readonly queuedSpeech: readonly string[]
  /** Results barge-in set aside, awaiting a re-announce decision. */
  readonly interruptedSpeech: readonly string[]
}

/** Events in, side effects out; no Electron, session, or audio imports. */
export class VoiceOrchestrator {
  private readonly effects: VoiceSideEffects
  private readonly intents: IntentRouter
  private readonly tasks: VoiceTaskRegistry
  private readonly arbiter: SpeechArbiter
  private readonly router: TaskRouter
  private readonly contract: VoiceContract | undefined
  private readonly shouldRespeak: (item: SpeechItem) => boolean
  private readonly shouldInterruptPlayback: (context: PlaybackInterruptionContext) => boolean
  private counter = 0
  /** Announcements the renderer produced outside the task pool. */
  private replies = 0
  /** The pipeline's own notices (timeout, failure, retry answers). */
  private notices = 0
  /** Each task's instruction, so a retry can re-run it. */
  private readonly instructions = new Map<string, string>()
  /** Each task's lexical urgency floor. */
  private readonly urgencyFloors = new Map<string, Urgency>()
  /** One "still running" timer per unfinished task. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** When each task was dispatched, so a long wait can be acknowledged. */
  private readonly startedAt = new Map<string, number>()
  private readonly now: () => number
  /** The failure the pipeline offered to retry, until answered or dropped. */
  private pendingRetry: string | undefined
  /**
   * Whether an announcement that was not itself a re-announcement started since
   * the last barge-in. Interrupted results are only re-evaluated once such a
   * fresh reply finished, never right after the interruption itself.
   */
  private freshAnnouncement = false

  constructor(deps: VoiceOrchestratorDeps) {
    this.effects = deps.effects
    this.intents = deps.intents ?? new IntentRouter()
    this.tasks = deps.tasks ?? new VoiceTaskRegistry()
    this.contract = deps.contract
    this.now = deps.now ?? Date.now
    this.arbiter = deps.arbiter ?? new SpeechArbiter({
      ...deps.contract === undefined ? {} : { contract: deps.contract },
    })
    this.router = deps.router ?? new CreateOnlyTaskRouter()
    this.shouldRespeak = deps.shouldRespeak ?? (() => true)
    this.shouldInterruptPlayback = deps.shouldInterruptPlayback ?? interruptsChangingWork
  }

  /** Release every pending timer (tests and shutdown). */
  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.pendingRetry = undefined
  }

  /** Immutable snapshot for the presenter and tests. */
  get state(): VoiceOrchestratorState {
    return {
      tasks: this.tasks.state,
      speaking: this.arbiter.state.speaking?.taskId,
      queuedSpeech: this.arbiter.state.queued.map(item => item.taskId),
      interruptedSpeech: this.arbiter.state.interrupted.map(item => item.taskId),
    }
  }

  /** Resolve one final transcript and apply the resulting intent. */
  async onFinalTranscript(text: string): Promise<VoiceIntent> {
    const contract = this.contract
    if (contract !== undefined && this.pendingRetry !== undefined) {
      const answer = retryAnswer(text, contract.retry)
      if (answer !== undefined) {
        const instruction = this.pendingRetry
        this.pendingRetry = undefined
        this.announceNotice(answer === 'accept'
          ? contract.phrases.retryAccepted
          : contract.phrases.retryRejected)
        if (answer === 'accept') await this.spawn(instruction)
        return { kind: 'answer', text: '' }
      }
    }
    const { intent } = await this.intents.route(text)
    this.considerPlaybackInterruption(intent)
    if (intent.kind === 'spawn') {
      await this.spawn(intent.text, intent.urgency)
      return intent
    }
    if (intent.kind === 'answer' && intent.direct === true) {
      // The reply is already written (small talk, or the fast classifier's
      // answer), so it is announced as it is instead of costing a front-line
      // turn that would answer the same thing seconds later.
      this.announceReply(intent.reply ?? intent.text)
      return intent
    }
    this.applyNonSpawnIntent(intent)
    return intent
  }

  /**
   * Evaluate a new instruction against the running announcement and interrupt it
   * when the policy says the announcement went stale. Interrupted results are
   * set aside, not lost: they are re-evaluated once the reply to this
   * instruction has been spoken.
   */
  private considerPlaybackInterruption(intent: VoiceIntent): void {
    const { speaking, queued } = this.arbiter.state
    if (speaking === undefined && queued.length === 0) return
    if (!this.shouldInterruptPlayback({ intent, speaking, queued })) return
    this.freshAnnouncement = false
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'barge-in' }))
  }

  /** Deterministic stop from `Cmd/Ctrl+Shift+S` or a stop button. */
  stopShortcut(taskId?: string): void {
    const { intent } = this.intents.stopShortcut(taskId)
    this.applyNonSpawnIntent(intent)
    this.pendingRetry = undefined
    // An explicit stop means silence: nothing interrupted may come back later.
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'discard-interrupted' }))
  }

  /** Bind the real session id after the renderer's asynchronous create. */
  onSessionBound(taskId: string, sessionId: string): void {
    this.tasks.dispatch({ kind: 'bind', taskId, sessionId })
  }

  /** One TaskFollower observed `turn/end` for its task. */
  onTaskCompleted(taskId: string, summary: string): void {
    this.clearTimer(taskId)
    this.runTaskEffects(this.tasks.dispatch({ kind: 'completed', taskId, summary }))
  }

  /** A task session failed before it could report a result. */
  onTaskFailed(taskId: string, reason: string): void {
    this.clearTimer(taskId)
    this.startedAt.delete(taskId)
    const instruction = this.instructions.get(taskId)
    this.runTaskEffects(this.tasks.dispatch({ kind: 'failed', taskId, reason }))
    const contract = this.contract
    if (contract === undefined) return
    this.announceNotice(fillReason(contract.phrases.failure, reason))
    // The offer survives until the user answers it or stops explicitly.
    if (instruction !== undefined) this.pendingRetry = instruction
  }

  /** TTS finished speaking one result. */
  onSpeakDone(taskId: string): void {
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'speak-done', taskId }))
    this.runTaskEffects(this.tasks.dispatch({ kind: 'spoken', taskId }))
    this.considerInterrupted()
  }

  /**
   * Once the interrupting reply has been spoken and nothing else is waiting,
   * decide whether the results barge-in set aside are still worth announcing.
   * A rejected result is discarded for good; an accepted one is re-queued as a
   * brand-new speak instruction.
   */
  private considerInterrupted(): void {
    const { speaking, queued, interrupted } = this.arbiter.state
    if (!this.freshAnnouncement) return
    if (speaking !== undefined || queued.length > 0 || interrupted.length === 0) return
    const resume: string[] = []
    const discard: string[] = []
    for (const item of interrupted) {
      if (this.shouldRespeak(item)) resume.push(item.taskId)
      else discard.push(item.taskId)
    }
    if (discard.length > 0) {
      this.runArbiterEffects(this.arbiter.dispatch({ kind: 'discard-interrupted', taskIds: discard }))
    }
    if (resume.length > 0) {
      this.runArbiterEffects(this.arbiter.dispatch({ kind: 'resume-interrupted', taskIds: resume }))
    }
  }

  /** A new user utterance: stop playback only, never cancel task sessions. */
  onBargeIn(): void {
    this.freshAnnouncement = false
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'barge-in' }))
  }

  /**
   * Announce a reply the shell produced outside the task pool (a front-line
   * answer the renderer speaks). The arbiter owns it like any result, so a new
   * instruction can interrupt it and it can be re-announced afterwards.
   * @param text - the reply to speak.
   */
  announceReply(text: string): void {
    this.replies += 1
    this.runArbiterEffects(this.arbiter.dispatch({
      kind: 'ready', taskId: `reply-${String(this.replies)}`, summary: text, queueNotice: false,
    }))
  }

  /** Speak one of the pipeline's own notices; it never announces itself. */
  private announceNotice(text: string): void {
    if (text === '') return
    this.notices += 1
    this.runArbiterEffects(this.arbiter.dispatch({
      kind: 'ready', taskId: `voice-notice-${String(this.notices)}`, summary: text, queueNotice: false,
    }))
  }

  private startTimer(taskId: string): void {
    const contract = this.contract
    if (contract === undefined) return
    this.clearTimer(taskId)
    const timer = setTimeout(() => {
      this.timers.delete(taskId)
      this.announceNotice(contract.phrases.timeout)
    }, contract.timeoutSeconds * 1000)
    this.timers.set(taskId, timer)
  }

  private clearTimer(taskId: string): void {
    const timer = this.timers.get(taskId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.timers.delete(taskId)
  }

  /**
   * The shell stopped playback on purpose (voice replies switched off, an
   * explicit stop): nothing that was speaking or waiting may come back later.
   */
  cancelPlayback(): void {
    this.freshAnnouncement = false
    this.pendingRetry = undefined
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'barge-in' }))
    this.runArbiterEffects(this.arbiter.dispatch({ kind: 'discard-interrupted' }))
  }

  private async spawn(text: string, urgency?: Urgency): Promise<void> {
    this.counter += 1
    const taskId = `voice-task-${String(this.counter)}`
    const decision = await this.router.route({ text, tasks: this.tasks.state.tasks.flatMap(task =>
      task.summary !== undefined
        ? [{ taskId: task.taskId, sessionId: task.sessionId, summary: task.summary }]
        : []) })
    if (decision.kind !== 'new-session') {
      throw new Error(`pixies voice: semantic routing ${decision.kind} is not implemented until P3`)
    }
    this.instructions.set(taskId, text)
    this.startedAt.set(taskId, this.now())
    if (urgency !== undefined) this.urgencyFloors.set(taskId, urgency)
    this.runTaskEffects(this.tasks.dispatch({ kind: 'submit', taskId, sessionId: '', text }))
    this.startTimer(taskId)
    // Dispatching to the background takes a while, so say so instead of leaving
    // the user in silence until the result arrives.
    this.announceNotice(this.contract?.phrases.dispatch ?? '')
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
        case 'notify': {
          const contract = this.contract
          if (contract === undefined) {
            this.runArbiterEffects(this.arbiter.dispatch({
              kind: 'ready', taskId: effect.taskId, summary: effect.summary,
            }))
            this.effects.appendUserMessage(`[任务 ${effect.taskId} 完成] ${effect.summary}`)
            break
          }
          const parsed = parseTaskDelivery(effect.summary, contract)
          const spoken = parsed.delivery === 'speakable'
            ? parsed.text
            : cleanForSpeech(parsed.text, contract)
          const urgency = maxUrgency(parsed.urgency, this.urgencyFloors.get(effect.taskId))
          const started = this.startedAt.get(effect.taskId)
          const line = started === undefined
            ? spoken
            : prefixLongWait(spoken, this.now() - started, contract)
          this.runArbiterEffects(this.arbiter.dispatch({
            kind: 'ready', taskId: effect.taskId, summary: line, urgency,
          }))
          // The front line remembers the whole result, not the spoken line.
          this.effects.appendUserMessage(`[任务 ${effect.taskId} 完成] ${effect.summary}`)
          this.instructions.delete(effect.taskId)
          this.urgencyFloors.delete(effect.taskId)
          this.startedAt.delete(effect.taskId)
          break
        }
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
          // The rest of an announcement a queued notice interrupted is the same
          // announcement: no phase transition and no fresh-announcement credit.
          if (effect.continuation === true) {
            this.effects.speak(effect.taskId, effect.summary)
            break
          }
          // A re-announcement re-opens the finished result first, so the phase
          // walk (READY → SPEAKING → DONE) stays legal.
          if (effect.resumed) {
            this.runTaskEffects(this.tasks.dispatch({ kind: 'respeak', taskId: effect.taskId }))
          } else {
            this.freshAnnouncement = true
          }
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
