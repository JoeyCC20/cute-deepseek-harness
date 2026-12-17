/**
 * Rule prefilter with a fast-model fallback. The rule layer decides whatever it
 * can decide locally — a cancel phrase, small talk, an obvious task — and hands
 * the rest to the classifier, which is one cheap model call that answers with a
 * four-way decision. A button/shortcut stop bypasses the model entirely.
 * @module apps/pixies/voice/intent-router
 */
import { detectUrgency, isChatter, maxUrgency, opensWithChatter, routeHint } from './task-delivery.ts'
import { looksAmbiguous, matchesCancelPhrase, unreachable } from './types.ts'
import type { ModelDecision, VoiceIntent } from './types.ts'
import type { Urgency, VoiceContract } from './voice-contract.ts'

/** Why one utterance was routed the way it was, for logs and tests. */
export type RouteRule =
  | 'cancel' | 'empty' | 'chatter' | 'task' | 'chat' | 'classifier' | 'default'

/** Injected seams so the router stays testable without a real model. */
export interface IntentRouterDeps {
  /** Fast-model fallback; absence makes an undecided utterance a front-line answer. */
  readonly model?: (text: string) => Promise<ModelDecision>
  /** Overrides for the two rule predicates, chiefly for tests. */
  readonly isCancel?: (text: string) => boolean
  readonly isAmbiguous?: (text: string) => boolean
  /** Supplies the rule vocabulary and the chatter reply; absence keeps the plain default. */
  readonly contract?: VoiceContract
  /** Observes every routing decision; the shell logs it. */
  readonly onDecision?: (decision: { readonly rule: RouteRule; readonly via: 'rule' | 'model'; readonly text: string }) => void
}

/** An intent plus how it was reached, so the caller can observe model usage. */
export interface RouteResult {
  readonly intent: VoiceIntent
  readonly via: 'rule' | 'model' | 'shortcut'
  /** Which rule decided it. */
  readonly rule: RouteRule
  /** Cumulative fallback calls; obvious tasks must leave this unchanged. */
  readonly modelCalls: number
}

/** Attach an urgency only when there is one, so intents stay comparable. */
function withUrgency<T extends object>(intent: T, urgency: Urgency | undefined): T {
  return urgency === undefined ? intent : { ...intent, urgency }
}

/** The stronger of a decision's own urgency and the lexical floor, if any. */
function resolveUrgency(decision: Urgency | undefined, floor: Urgency | undefined): Urgency | undefined {
  return decision === undefined && floor === undefined ? undefined : maxUrgency(decision, floor)
}

/** Convert a model decision into a model-attributed intent. */
function fromModel(decision: ModelDecision, floor: Urgency | undefined): VoiceIntent {
  switch (decision.kind) {
    case 'spawn': return withUrgency({ kind: 'spawn', text: decision.text }, resolveUrgency(decision.urgency, floor))
    case 'answer': return withUrgency({ kind: 'answer', text: decision.text }, resolveUrgency(decision.urgency, floor))
    case 'steer': return withUrgency({
      kind: 'steer',
      text: decision.text,
      ...decision.taskId !== undefined ? { taskId: decision.taskId } : {},
    }, resolveUrgency(decision.urgency, floor))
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
   * @returns the intent, the rule that decided it, and the path that produced it.
   */
  async route(text: string): Promise<RouteResult> {
    const trimmed = text.trim()
    const decide = (intent: VoiceIntent, rule: RouteRule, via: 'rule' | 'model'): RouteResult => {
      this.deps.onDecision?.({ rule, via, text: trimmed })
      return { intent, via, rule, modelCalls: this.fallbackCalls }
    }
    if (this.isCancel(trimmed)) {
      return decide({ kind: 'cancel', source: 'phrase' }, 'cancel', 'rule')
    }
    if (trimmed.length === 0) {
      return decide({ kind: 'answer', text: '' }, 'empty', 'rule')
    }
    // The instruction's own wording is a floor the model may raise, never lower.
    const contract = this.deps.contract
    const floor = contract === undefined ? undefined : detectUrgency(trimmed, contract)
    if (contract !== undefined && isChatter(trimmed, contract)) {
      // Greetings and acknowledgements cost a model round trip for nothing, so
      // the configured reply answers them and nothing else runs.
      return decide(withUrgency({
        kind: 'answer', text: trimmed, direct: true, reply: contract.chatter.reply,
      }, floor), 'chatter', 'rule')
    }
    // A longer utterance that opens with small talk may still carry work.
    const ambiguous = this.isAmbiguous(trimmed)
      || (contract !== undefined && opensWithChatter(trimmed, contract))
    const hint = contract === undefined ? undefined : routeHint(trimmed, contract)
    // Only an unambiguous task signal is decided without a model.
    if (!ambiguous && (hint === 'task' || hint === undefined)) {
      return decide(withUrgency({ kind: 'spawn', text: trimmed }, floor), hint === 'task' ? 'task' : 'default', 'rule')
    }
    const model = this.deps.model
    if (model === undefined) {
      // Without a classifier only the safe directions remain: a conversation
      // goes to the front line, anything undecided becomes a task.
      const conversational = hint === 'chat' || ambiguous
      return decide(
        withUrgency(conversational ? { kind: 'answer', text: trimmed } : { kind: 'spawn', text: trimmed }, floor),
        conversational ? 'chat' : 'default',
        'rule',
      )
    }
    this.fallbackCalls += 1
    const decision = await model(trimmed)
    if (decision.kind === 'answer' && decision.reply !== undefined && decision.reply.trim() !== '') {
      // The classifier already wrote the reply; running a front-line turn on
      // top of it would answer the same thing seconds later.
      return decide(withUrgency({
        kind: 'answer', text: trimmed, direct: true, reply: decision.reply,
      }, floor), 'classifier', 'model')
    }
    if (decision.kind === 'answer') {
      // No reply means the classifier is unavailable: the front line answers,
      // instead of the instruction being read back as if it were the answer.
      return decide(withUrgency({ kind: 'answer', text: trimmed }, floor), 'classifier', 'model')
    }
    return decide(fromModel(decision, floor), 'classifier', 'model')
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
      rule: 'cancel',
      modelCalls: this.fallbackCalls,
    }
  }
}
