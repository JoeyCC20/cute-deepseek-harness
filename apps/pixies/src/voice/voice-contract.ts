/**
 * The voice contract: every convention the voice pipeline shares with a task
 * session, kept in one configuration file instead of scattered through code.
 * Nothing here hardcodes a phrase, a marker or a limit; a missing or unusable
 * file leaves the pipeline on its previous behaviour (raw summaries, no
 * urgency, no timeout), so a packaging mistake degrades instead of breaking
 * speech.
 * @module apps/pixies/voice/voice-contract
 */
import { readFileSync } from 'node:fs'

/** How soon a result must be announced. */
export type Urgency = 'now' | 'next' | 'idle'

/** Whether a result can be spoken as the task wrote it. */
export type Delivery = 'speakable' | 'raw'

/** Every convention one deployment configures. */
export interface VoiceContract {
  /** Appended to a task instruction so its reply carries the markers. */
  readonly contractPrompt: string
  /** Prepended to a task instruction, with `{context}` filled in, when earlier results exist. */
  readonly contextPrompt: string
  /** How many earlier results that preamble carries. */
  readonly contextResults: number
  /** How long a task may run before its result is prefixed with `phrases.longWait`. */
  readonly longWaitSeconds: number
  /** Marker names the reply may carry, without the `<<` / `>>` wrapper. */
  readonly markers: { readonly delivery: string; readonly urgency: string }
  /** Accepted `delivery` marker values. */
  readonly deliveryValues: readonly Delivery[]
  /** Accepted `urgency` marker values. */
  readonly urgencyValues: readonly Urgency[]
  /** Words in an instruction that raise its urgency floor to `now`. */
  readonly urgencyLexicon: readonly string[]
  /** Seconds before an unfinished task is reported as still running. */
  readonly timeoutSeconds: number
  /** Fixed phrases, with `{reason}` filled in for a failure. */
  readonly phrases: {
    readonly timeout: string
    readonly failure: string
    readonly queueNotice: string
    /** Spoken the moment an instruction is dispatched to a background task. */
    readonly dispatch: string
    /** Prefixed to a result that took longer than `longWaitSeconds`. */
    readonly longWait: string
    readonly retryAccepted: string
    readonly retryRejected: string
  }
  /** Utterances that accept or decline a retry offer. */
  readonly retry: { readonly accept: readonly string[]; readonly reject: readonly string[] }
  /** Limits the rule-based cleanup applies to a result that is not speakable. */
  readonly clean: { readonly maxSentences: number; readonly maxChars: number; readonly urlReplacement: string }
  /** How a queued notice resumes the announcement it interrupted. */
  readonly resume: { readonly charsPerSecond: number; readonly minRemainingChars: number }
  /**
   * Rule-layer routing vocabulary. A strong task signal dispatches to the
   * background without asking a model; a strong chat signal still needs the
   * model to write the reply, but rules out a background task; anything else
   * goes to the classifier as the fallback.
   */
  readonly routing: {
    readonly taskVerbs: readonly string[]
    readonly externalWords: readonly string[]
    readonly chatVerbs: readonly string[]
    readonly chatMaxChars: number
  }
  /**
   * Small talk that needs no model at all: an utterance this short that opens
   * with one of these words is answered with `reply` and never reaches an LLM.
   */
  readonly chatter: {
    readonly prefixes: readonly string[]
    readonly maxChars: number
    readonly reply: string
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function strings(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  return value.every((item): item is string => typeof item === 'string' && item !== '')
    ? value
    : undefined
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function deliveryValues(value: unknown): readonly Delivery[] | undefined {
  const all = strings(value)
  if (all === undefined) return undefined
  // An unknown value must invalidate the field: silently dropping it would
  // change which markers the pipeline accepts.
  return all.every((item): item is Delivery => item === 'speakable' || item === 'raw') ? all : undefined
}

function chatterPrefixes(value: unknown): readonly string[] | undefined {
  return strings(value)
}

function urgencyValues(value: unknown): readonly Urgency[] | undefined {
  const all = strings(value)
  if (all === undefined) return undefined
  return all.every((item): item is Urgency =>
    item === 'now' || item === 'next' || item === 'idle') ? all : undefined
}

/**
 * Read one complete configuration payload. Every field must be usable: a
 * half-written file must not enable half of the pipeline.
 * @param value - decoded JSON.
 * @returns the contract, or undefined when any field is missing or unusable.
 */
export function parseVoiceContract(value: unknown): VoiceContract | undefined {
  const root = record(value)
  if (root === undefined) return undefined
  const markers = record(root.markers)
  const phrases = record(root.phrases)
  const retry = record(root.retry)
  const clean = record(root.clean)
  const resume = record(root.resume)
  const markerDelivery = text(markers?.delivery)
  const markerUrgency = text(markers?.urgency)
  const phraseTimeout = text(phrases?.timeout)
  const phraseFailure = text(phrases?.failure)
  const phraseQueueNotice = text(phrases?.queueNotice)
  const phraseDispatch = text(phrases?.dispatch)
  const phraseLongWait = text(phrases?.longWait)
  const phraseRetryAccepted = text(phrases?.retryAccepted)
  const phraseRetryRejected = text(phrases?.retryRejected)
  const retryAccept = strings(retry?.accept)
  const retryReject = strings(retry?.reject)
  const maxSentences = positive(clean?.maxSentences)
  const maxChars = positive(clean?.maxChars)
  const urlReplacement = text(clean?.urlReplacement)
  const charsPerSecond = positive(resume?.charsPerSecond)
  const minRemainingChars = positive(resume?.minRemainingChars)
  const routing = record(root.routing)
  const taskVerbs = strings(routing?.taskVerbs)
  const externalWords = strings(routing?.externalWords)
  const chatVerbs = strings(routing?.chatVerbs)
  const chatMaxChars = positive(routing?.chatMaxChars)
  const chatter = record(root.chatter)
  const prefixes = chatterPrefixes(chatter?.prefixes)
  const chatterMaxChars = positive(chatter?.maxChars)
  const chatterReply = text(chatter?.reply)
  const contractPrompt = text(root.contractPrompt)
  const contextPrompt = text(root.contextPrompt)
  const contextResults = positive(root.contextResults)
  const longWaitSeconds = positive(root.longWaitSeconds)
  const delivery = deliveryValues(root.deliveryValues)
  const urgency = urgencyValues(root.urgencyValues)
  const lexicon = strings(root.urgencyLexicon)
  const timeoutSeconds = positive(root.timeoutSeconds)
  if (contractPrompt === undefined || contextPrompt === undefined || contextResults === undefined
    || markerDelivery === undefined || markerUrgency === undefined
    || delivery === undefined || urgency === undefined || lexicon === undefined
    || timeoutSeconds === undefined || phraseTimeout === undefined || phraseFailure === undefined
    || phraseQueueNotice === undefined || phraseDispatch === undefined
    || phraseLongWait === undefined || longWaitSeconds === undefined
    || phraseRetryAccepted === undefined
    || phraseRetryRejected === undefined || retryAccept === undefined || retryReject === undefined
    || maxSentences === undefined || maxChars === undefined || urlReplacement === undefined
    || charsPerSecond === undefined || minRemainingChars === undefined
    || prefixes === undefined || chatterMaxChars === undefined || chatterReply === undefined
    || taskVerbs === undefined || externalWords === undefined || chatVerbs === undefined
    || chatMaxChars === undefined) return undefined
  return {
    contractPrompt,
    contextPrompt,
    contextResults,
    longWaitSeconds,
    markers: { delivery: markerDelivery, urgency: markerUrgency },
    deliveryValues: delivery,
    urgencyValues: urgency,
    urgencyLexicon: lexicon,
    timeoutSeconds,
    phrases: {
      timeout: phraseTimeout,
      failure: phraseFailure,
      queueNotice: phraseQueueNotice,
      dispatch: phraseDispatch,
      longWait: phraseLongWait,
      retryAccepted: phraseRetryAccepted,
      retryRejected: phraseRetryRejected,
    },
    retry: { accept: retryAccept, reject: retryReject },
    clean: { maxSentences, maxChars, urlReplacement },
    resume: { charsPerSecond, minRemainingChars },
    chatter: { prefixes, maxChars: chatterMaxChars, reply: chatterReply },
    routing: { taskVerbs, externalWords, chatVerbs, chatMaxChars },
  }
}

/**
 * Layer one override on a complete contract, field by field. An unusable field
 * keeps the base value, so a partially broken override never drops a convention.
 * @param base - the repository contract.
 * @param value - decoded JSON from the user-data override.
 * @returns the merged contract.
 */
export function mergeVoiceContract(base: VoiceContract, value: unknown): VoiceContract {
  const root = record(value)
  if (root === undefined) return base
  const markers = record(root.markers)
  const phrases = record(root.phrases)
  const retry = record(root.retry)
  const clean = record(root.clean)
  const resume = record(root.resume)
  const chatter = record(root.chatter)
  const routing = record(root.routing)
  return {
    contractPrompt: text(root.contractPrompt) ?? base.contractPrompt,
    contextPrompt: text(root.contextPrompt) ?? base.contextPrompt,
    contextResults: positive(root.contextResults) ?? base.contextResults,
    longWaitSeconds: positive(root.longWaitSeconds) ?? base.longWaitSeconds,
    markers: {
      delivery: text(markers?.delivery) ?? base.markers.delivery,
      urgency: text(markers?.urgency) ?? base.markers.urgency,
    },
    deliveryValues: deliveryValues(root.deliveryValues) ?? base.deliveryValues,
    urgencyValues: urgencyValues(root.urgencyValues) ?? base.urgencyValues,
    urgencyLexicon: strings(root.urgencyLexicon) ?? base.urgencyLexicon,
    timeoutSeconds: positive(root.timeoutSeconds) ?? base.timeoutSeconds,
    phrases: {
      timeout: text(phrases?.timeout) ?? base.phrases.timeout,
      failure: text(phrases?.failure) ?? base.phrases.failure,
      queueNotice: text(phrases?.queueNotice) ?? base.phrases.queueNotice,
      dispatch: text(phrases?.dispatch) ?? base.phrases.dispatch,
      longWait: text(phrases?.longWait) ?? base.phrases.longWait,
      retryAccepted: text(phrases?.retryAccepted) ?? base.phrases.retryAccepted,
      retryRejected: text(phrases?.retryRejected) ?? base.phrases.retryRejected,
    },
    retry: {
      accept: strings(retry?.accept) ?? base.retry.accept,
      reject: strings(retry?.reject) ?? base.retry.reject,
    },
    clean: {
      maxSentences: positive(clean?.maxSentences) ?? base.clean.maxSentences,
      maxChars: positive(clean?.maxChars) ?? base.clean.maxChars,
      urlReplacement: text(clean?.urlReplacement) ?? base.clean.urlReplacement,
    },
    resume: {
      charsPerSecond: positive(resume?.charsPerSecond) ?? base.resume.charsPerSecond,
      minRemainingChars: positive(resume?.minRemainingChars) ?? base.resume.minRemainingChars,
    },
    chatter: {
      prefixes: chatterPrefixes(chatter?.prefixes) ?? base.chatter.prefixes,
      maxChars: positive(chatter?.maxChars) ?? base.chatter.maxChars,
      reply: text(chatter?.reply) ?? base.chatter.reply,
    },
    routing: {
      taskVerbs: strings(routing?.taskVerbs) ?? base.routing.taskVerbs,
      externalWords: strings(routing?.externalWords) ?? base.routing.externalWords,
      chatVerbs: strings(routing?.chatVerbs) ?? base.routing.chatVerbs,
      chatMaxChars: positive(routing?.chatMaxChars) ?? base.routing.chatMaxChars,
    },
  }
}

/**
 * Read the repository default and layer the user-data override on top.
 * @param options - the two candidate files; either may be missing.
 * @returns the contract, or undefined when the repository file is unusable.
 */
export function loadVoiceContract(options: {
  readonly repositoryPath: string
  readonly userPath: string
}): VoiceContract | undefined {
  const read = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as unknown
    } catch {
      return undefined
    }
  }
  const base = parseVoiceContract(read(options.repositoryPath))
  if (base === undefined) return undefined
  return mergeVoiceContract(base, read(options.userPath))
}
