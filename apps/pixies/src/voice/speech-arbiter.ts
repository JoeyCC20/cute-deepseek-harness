/**
 * Output-side arbiter: completed results arrive in any order but are spoken
 * one at a time, in completion order. Barge-in stops playback and clears the
 * pending speech queue; it never cancels a task session (that is the
 * registry's job, and only for an explicit cancel).
 * @module apps/pixies/voice/speech-arbiter
 */
import { unreachable } from './types.ts'

/** One result waiting to be spoken, timestamped when it became ready. */
export interface SpeechItem {
  readonly taskId: string
  readonly summary: string
  readonly at: number
}

export type DropReason = 'duplicate' | 'expired' | 'overflow' | 'barge-in' | 'cancelled'

export type ArbiterEvent =
  | { readonly kind: 'ready'; readonly taskId: string; readonly summary: string }
  | { readonly kind: 'speak-done'; readonly taskId: string }
  | { readonly kind: 'barge-in' }
  | { readonly kind: 'drop'; readonly taskId: string }

export type ArbiterEffect =
  | { readonly kind: 'speak'; readonly taskId: string; readonly summary: string }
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
}

export interface ArbiterState {
  readonly speaking: SpeechItem | undefined
  readonly queued: readonly SpeechItem[]
}

/** Events in, effects out; TTS playback is driven entirely by `speak` effects. */
export class SpeechArbiter {
  private queue: SpeechItem[] = []
  private speaking: SpeechItem | undefined
  private readonly maxQueue: number
  private readonly speechTtlMs: number
  private readonly dedupe: boolean
  private readonly now: () => number

  constructor(deps: ArbiterDeps = {}) {
    this.maxQueue = deps.maxQueue ?? 16
    this.speechTtlMs = deps.speechTtlMs ?? 60_000
    this.dedupe = deps.dedupe ?? true
    this.now = deps.now ?? Date.now
  }

  /** Immutable snapshot for the presenter and tests. */
  get state(): ArbiterState {
    return { speaking: this.speaking, queued: [...this.queue] }
  }

  /** Apply one event and return the effects the caller must execute, in order. */
  dispatch(event: ArbiterEvent): readonly ArbiterEffect[] {
    const effects: ArbiterEffect[] = []
    switch (event.kind) {
      case 'ready': this.ready(event, effects); break
      case 'speak-done': this.speakDone(event.taskId, effects); break
      case 'barge-in': this.bargeIn(effects); break
      case 'drop': this.drop(event.taskId, effects); break
      default: unreachable(event)
    }
    return effects
  }

  private ready(event: Extract<ArbiterEvent, { kind: 'ready' }>, effects: ArbiterEffect[]): void {
    const item: SpeechItem = {
      taskId: event.taskId, summary: event.summary, at: this.now(),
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
    this.queue.push(item)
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
      effects.push({ kind: 'speak', taskId: item.taskId, summary: item.summary })
    }
  }

  private speakDone(taskId: string, effects: ArbiterEffect[]): void {
    if (this.speaking?.taskId !== taskId) return
    this.speaking = undefined
    this.pump(effects)
  }

  private bargeIn(effects: ArbiterEffect[]): void {
    effects.push({ kind: 'stop-playback' })
    if (this.speaking !== undefined) {
      effects.push({ kind: 'drop', taskId: this.speaking.taskId, reason: 'barge-in' })
      this.speaking = undefined
    }
    for (const item of this.queue) {
      effects.push({ kind: 'drop', taskId: item.taskId, reason: 'barge-in' })
    }
    this.queue = []
  }

  private drop(taskId: string, effects: ArbiterEffect[]): void {
    const kept: SpeechItem[] = []
    for (const item of this.queue) {
      if (item.taskId === taskId) effects.push({ kind: 'drop', taskId, reason: 'cancelled' })
      else kept.push(item)
    }
    this.queue = kept
    if (this.speaking?.taskId !== taskId) return
    effects.push({ kind: 'stop-playback' })
    effects.push({ kind: 'drop', taskId, reason: 'cancelled' })
    this.speaking = undefined
    this.pump(effects)
  }
}
