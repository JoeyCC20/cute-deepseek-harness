/**
 * Output-side arbiter: completed results arrive in any order but are spoken
 * one at a time, in completion order. Barge-in stops playback and moves the
 * pending speech aside as `interrupted`; it never cancels a task session (that
 * is the registry's job, and only for an explicit cancel). An interrupted
 * result is never resumed in place: the owner decides whether it is still worth
 * announcing, and then either re-queues it as a brand-new speak instruction
 * (`resume-interrupted`) or drops it for good (`discard-interrupted`).
 *
 * Urgency decides what a new result does to the running announcement: `now`
 * barges in, `next` queues behind it (after saying so, and continuing the
 * interrupted announcement from a sentence boundary), and `idle` only speaks
 * when nothing else is waiting.
 * @module apps/pixies/voice/speech-arbiter
 */
import { remainingSpeech } from './task-delivery.ts'
import { unreachable } from './types.ts'
import type { Urgency, VoiceContract } from './voice-contract.ts'

/** One result waiting to be spoken, timestamped when it became ready. */
export interface SpeechItem {
  readonly taskId: string
  readonly summary: string
  readonly at: number
}

/** A queued result plus how it must be announced. */
interface QueuedSpeech extends SpeechItem {
  readonly resumed: boolean
  /** The rest of an announcement a queued notice interrupted. */
  readonly continuation: boolean
}

export type DropReason =
  | 'duplicate' | 'expired' | 'overflow' | 'barge-in' | 'cancelled' | 'idle'

export type ArbiterEvent =
  | {
    readonly kind: 'ready'
    readonly taskId: string
    readonly summary: string
    readonly urgency?: Urgency
    /** False for the pipeline's own notices, which must not announce themselves. */
    readonly queueNotice?: boolean
  }
  | { readonly kind: 'speak-done'; readonly taskId: string }
  | { readonly kind: 'barge-in' }
  | { readonly kind: 'drop'; readonly taskId: string }
  | { readonly kind: 'resume-interrupted'; readonly taskIds: readonly string[] }
  | { readonly kind: 'discard-interrupted'; readonly taskIds?: readonly string[] }

export type ArbiterEffect =
  | {
    readonly kind: 'speak'
    readonly taskId: string
    readonly summary: string
    readonly resumed: boolean
    /** The same announcement continuing, so no phase transition belongs to it. */
    readonly continuation?: boolean
  }
  | { readonly kind: 'stop-playback' }
  | { readonly kind: 'drop'; readonly taskId: string; readonly reason: DropReason }

export interface ArbiterDeps {
  /** Maximum waiting results; a full queue drops the newest arrival. */
  readonly maxQueue?: number
  /** Results older than this many milliseconds are not spoken. */
  readonly speechTtlMs?: number
  /** Collapse repeated completion notices for the same taskId. */
  readonly dedupe?: boolean
  /** Injected clock for deterministic expiry tests. */
  readonly now?: () => number
  /** Queue-notice wording and the resume rate; absence keeps silent queueing. */
  readonly contract?: VoiceContract
}

export interface ArbiterState {
  readonly speaking: SpeechItem | undefined
  readonly queued: readonly SpeechItem[]
  /** Results barge-in set aside, awaiting a re-announce or a discard decision. */
  readonly interrupted: readonly SpeechItem[]
}

/** Events in, effects out; TTS playback is driven entirely by `speak` effects. */
export class SpeechArbiter {
  private queue: QueuedSpeech[] = []
  private speaking: QueuedSpeech | undefined
  private interrupted: SpeechItem[] = []
  private notices = 0
  private readonly maxQueue: number
  private readonly speechTtlMs: number
  private readonly dedupe: boolean
  private readonly now: () => number
  private readonly contract: VoiceContract | undefined

  constructor(deps: ArbiterDeps = {}) {
    this.maxQueue = deps.maxQueue ?? 16
    this.speechTtlMs = deps.speechTtlMs ?? 60_000
    this.dedupe = deps.dedupe ?? true
    this.now = deps.now ?? Date.now
    this.contract = deps.contract
  }

  /** Immutable snapshot for the presenter and tests. */
  get state(): ArbiterState {
    return { speaking: this.speaking, queued: [...this.queue], interrupted: [...this.interrupted] }
  }

  /** Apply one event and return the effects the caller must execute, in order. */
  dispatch(event: ArbiterEvent): readonly ArbiterEffect[] {
    const effects: ArbiterEffect[] = []
    switch (event.kind) {
      case 'ready': this.ready(event, effects); break
      case 'speak-done': this.speakDone(event.taskId, effects); break
      case 'barge-in': this.bargeIn(effects); break
      case 'drop': this.drop(event.taskId, effects); break
      case 'resume-interrupted': this.resumeInterrupted(event.taskIds, effects); break
      case 'discard-interrupted': this.discardInterrupted(event.taskIds, effects); break
      default: unreachable(event)
    }
    return effects
  }

  private ready(event: Extract<ArbiterEvent, { kind: 'ready' }>, effects: ArbiterEffect[]): void {
    const item: QueuedSpeech = {
      taskId: event.taskId, summary: event.summary, at: this.now(), resumed: false, continuation: false,
    }
    if (this.dedupe
      && (this.speaking?.taskId === item.taskId || this.queue.some(entry => entry.taskId === item.taskId))) {
      effects.push({ kind: 'drop', taskId: item.taskId, reason: 'duplicate' })
      return
    }
    if (this.queue.length >= this.maxQueue) {
      effects.push({ kind: 'drop', taskId: item.taskId, reason: 'overflow' })
      return
    }
    const busy = this.speaking !== undefined || this.queue.length > 0
    const urgency = event.urgency ?? 'next'
    if (busy && urgency === 'idle') {
      // Nothing is urgent enough to wait behind the current announcement.
      effects.push({ kind: 'drop', taskId: item.taskId, reason: 'idle' })
      return
    }
    if (busy && urgency === 'now') {
      this.bargeIn(effects)
    } else if (this.speaking !== undefined && event.queueNotice !== false && this.contract !== undefined) {
      this.announceQueued(item, effects)
      return
    }
    this.queue.push(item)
    this.pump(effects)
  }

  /**
   * A result that must wait says so first: the running announcement stops, the
   * notice is spoken, and the announcement then continues from a sentence
   * boundary, so the wait is never silent and nothing is repeated.
   */
  private announceQueued(item: QueuedSpeech, effects: ArbiterEffect[]): void {
    const current = this.speaking
    const contract = this.contract
    if (current === undefined || contract === undefined) {
      this.queue.push(item)
      this.pump(effects)
      return
    }
    const rest = remainingSpeech(current.summary, this.now() - current.at, contract)
    this.notices += 1
    const notice: QueuedSpeech = {
      taskId: `notice-${String(this.notices)}`,
      summary: contract.phrases.queueNotice,
      at: this.now(),
      resumed: false,
      continuation: false,
    }
    const continuation: QueuedSpeech[] = rest === undefined
      ? []
      : [{
        taskId: current.taskId, summary: rest, at: this.now(), resumed: false, continuation: true,
      }]
    effects.push({ kind: 'stop-playback' })
    this.speaking = undefined
    this.queue = [notice, ...continuation, ...this.queue, item]
    this.pump(effects)
  }

  private pump(effects: ArbiterEffect[]): void {
    while (this.speaking === undefined) {
      const item = this.queue.shift()
      if (item === undefined) break
      if (this.now() - item.at > this.speechTtlMs) {
        effects.push({ kind: 'drop', taskId: item.taskId, reason: 'expired' })
        continue
      }
      this.speaking = item
      effects.push({
        kind: 'speak',
        taskId: item.taskId,
        summary: item.summary,
        resumed: item.resumed,
        ...item.continuation ? { continuation: true } : {},
      })
    }
  }

  private speakDone(taskId: string, effects: ArbiterEffect[]): void {
    if (this.speaking?.taskId !== taskId) return
    this.speaking = undefined
    this.pump(effects)
  }

  private bargeIn(effects: ArbiterEffect[]): void {
    effects.push({ kind: 'stop-playback' })
    const moved: QueuedSpeech[] = []
    if (this.speaking !== undefined) moved.push(this.speaking)
    moved.push(...this.queue)
    for (const item of moved) {
      // One interruption per task: a second barge-in must not duplicate it.
      if (!this.interrupted.some(entry => entry.taskId === item.taskId)) {
        this.interrupted.push({ taskId: item.taskId, summary: item.summary, at: item.at })
      }
      effects.push({ kind: 'drop', taskId: item.taskId, reason: 'barge-in' })
    }
    this.speaking = undefined
    this.queue = []
  }

  private drop(taskId: string, effects: ArbiterEffect[]): void {
    if (this.interrupted.some(item => item.taskId === taskId)) {
      this.interrupted = this.interrupted.filter(item => item.taskId !== taskId)
      effects.push({ kind: 'drop', taskId, reason: 'cancelled' })
    }
    for (const item of this.queue) {
      if (item.taskId === taskId) effects.push({ kind: 'drop', taskId, reason: 'cancelled' })
    }
    this.queue = this.queue.filter(item => item.taskId !== taskId)
    if (this.speaking?.taskId !== taskId) return
    effects.push({ kind: 'stop-playback' })
    effects.push({ kind: 'drop', taskId, reason: 'cancelled' })
    this.speaking = undefined
    this.pump(effects)
  }

  private resumeInterrupted(taskIds: readonly string[], effects: ArbiterEffect[]): void {
    const wanted = new Set(taskIds)
    const kept: SpeechItem[] = []
    for (const item of this.interrupted) {
      if (!wanted.has(item.taskId)) {
        kept.push(item)
        continue
      }
      // Already announced or waiting: re-announcing it would duplicate it.
      if (this.speaking?.taskId === item.taskId
        || this.queue.some(entry => entry.taskId === item.taskId)) continue
      // A fresh timestamp: this is a new speak instruction, not a stale one.
      this.queue.push({
        taskId: item.taskId, summary: item.summary, at: this.now(), resumed: true, continuation: false,
      })
    }
    this.interrupted = kept
    this.pump(effects)
  }

  private discardInterrupted(taskIds: readonly string[] | undefined, effects: ArbiterEffect[]): void {
    const wanted = taskIds === undefined ? undefined : new Set(taskIds)
    const kept: SpeechItem[] = []
    for (const item of this.interrupted) {
      if (wanted === undefined || wanted.has(item.taskId)) {
        effects.push({ kind: 'drop', taskId: item.taskId, reason: 'cancelled' })
        continue
      }
      kept.push(item)
    }
    this.interrupted = kept
  }
}
