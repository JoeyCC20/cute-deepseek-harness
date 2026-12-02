/**
 * Rule prefilter with a fast-model fallback. An obvious task is dispatched
 * without any model call; only pronouns, references, and ambiguous follow-ups
 * pay the model round trip. A button/shortcut stop bypasses the model entirely.
 * @module apps/pixies/voice/intent-router
 */
import { looksAmbiguous, matchesCancelPhrase, unreachable } from './types.ts'
import type { ModelDecision, VoiceIntent } from './types.ts'

/** Injected seams so the router stays testable without a real model. */
export interface IntentRouterDeps {
  /** Fast-model fallback; absence makes an ambiguous utterance a front-line answer. */
  readonly model?: (text: string) => Promise<ModelDecision>
  /** Overrides for the two rule predicates, chiefly for tests. */
  readonly isCancel?: (text: string) => boolean
  readonly isAmbiguous?: (text: string) => boolean
}

/** An intent plus how it was reached, so the caller can observe model usage. */
export interface RouteResult {
  readonly intent: VoiceIntent
  readonly via: 'rule' | 'model' | 'shortcut'
  /** Cumulative fallback calls; obvious tasks must leave this unchanged. */
  readonly modelCalls: number
}

/** Convert a model decision into a model-attributed intent. */
function fromModel(decision: ModelDecision): VoiceIntent {
  switch (decision.kind) {
    case 'spawn': return { kind: 'spawn', text: decision.text }
    case 'answer': return { kind: 'answer', text: decision.text }
    case 'steer': return {
      kind: 'steer',
      text: decision.text,
      ...decision.taskId !== undefined ? { taskId: decision.taskId } : {},
    }
    case 'cancel': return {
      kind: 'cancel',
      source: 'model',
      ...decision.taskId !== undefined ? { taskId: decision.taskId } : {},
    }
    default: return unreachable(decision)
  }
}

export class IntentRouter {
  private readonly isCancel: (text: string) => boolean
  private readonly isAmbiguous: (text: string) => boolean
  private fallbackCalls = 0

  constructor(private readonly deps: IntentRouterDeps = {}) {
    this.isCancel = deps.isCancel ?? matchesCancelPhrase
    this.isAmbiguous = deps.isAmbiguous ?? looksAmbiguous
  }

  /** Cumulative number of fast-model calls. */
  get modelCalls(): number {
    return this.fallbackCalls
  }

  /**
   * Resolve one final transcript into an intent.
   * @param text - final ASR transcript.
   * @returns the intent and the path that produced it.
   */
  async route(text: string): Promise<RouteResult> {
    const trimmed = text.trim()
    if (this.isCancel(trimmed)) {
      return { intent: { kind: 'cancel', source: 'phrase' }, via: 'rule', modelCalls: this.fallbackCalls }
    }
    if (trimmed.length === 0) {
      return { intent: { kind: 'answer', text: '' }, via: 'rule', modelCalls: this.fallbackCalls }
    }
    if (!this.isAmbiguous(trimmed)) {
      return { intent: { kind: 'spawn', text: trimmed }, via: 'rule', modelCalls: this.fallbackCalls }
    }
    const model = this.deps.model
    if (model === undefined) {
      return { intent: { kind: 'answer', text: trimmed }, via: 'rule', modelCalls: this.fallbackCalls }
    }
    this.fallbackCalls += 1
    const decision = await model(trimmed)
    return { intent: fromModel(decision), via: 'model', modelCalls: this.fallbackCalls }
  }

  /**
   * Deterministic stop from the existing `S` key or a stop button.
   * @param taskId - optional target; omission lets the registry pick the active task.
   * @returns a cancel intent that never consults the model.
   */
  stopShortcut(taskId?: string): RouteResult {
    return {
      intent: {
        kind: 'cancel',
        source: 'shortcut',
        ...taskId !== undefined ? { taskId } : {},
      },
      via: 'shortcut',
      modelCalls: this.fallbackCalls,
    }
  }
}
