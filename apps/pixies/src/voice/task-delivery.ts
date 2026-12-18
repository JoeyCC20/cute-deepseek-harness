/**
 * Task-result delivery: the markers a task session may append, the rule-based
 * cleanup for a result that is not speakable as written, the lexical urgency
 * floor, and the sentence-boundary resume used when a queued notice interrupts
 * an announcement. Every literal comes from the voice contract.
 * @module apps/pixies/voice/task-delivery
 */
import type { Delivery, Urgency, VoiceContract } from './voice-contract.ts'

/** One parsed task result. */
export interface TaskDelivery {
  /** The result without its markers. */
  readonly text: string
  /** Whether the task declared the text speakable, or the shape decided it. */
  readonly delivery: Delivery
  /** The declared urgency, or the default when no usable marker was present. */
  readonly urgency: Urgency
  /** Whether the task actually wrote usable markers. */
  readonly marked: boolean
}

/** Sentence terminators a resume may cut at. */
const SENTENCE_ENDS = '。！？!?\n'

function markerPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`<<${escaped}=([^>\\n]*)>>`, 'giu')
}

/**
 * Parse one task result into its speakable text plus delivery and urgency.
 * @param summary - the result as the task session reported it.
 * @param contract - the configured markers, values and default urgency.
 * @returns the parsed delivery; unmarked results fall back to the shape rule.
 */
export function parseTaskDelivery(summary: string, contract: VoiceContract): TaskDelivery {
  const deliveryPattern = markerPattern(contract.markers.delivery)
  const urgencyPattern = markerPattern(contract.markers.urgency)
  const deliveryMatch = deliveryPattern.exec(summary)
  const urgencyMatch = urgencyPattern.exec(summary)
  const text = summary
    .replace(markerPattern(contract.markers.delivery), '')
    .replace(markerPattern(contract.markers.urgency), '')
    .trim()
  const declaredDelivery = deliveryMatch?.[1]?.trim()
  const declaredUrgency = urgencyMatch?.[1]?.trim()
  const delivery = contract.deliveryValues.find(value => value === declaredDelivery)
  const urgency = contract.urgencyValues.find(value => value === declaredUrgency)
  return {
    text,
    delivery: delivery ?? (looksSpeakable(text) ? 'speakable' : 'raw'),
    urgency: urgency ?? 'next',
    marked: delivery !== undefined || urgency !== undefined,
  }
}

/** Whether a text reads as one or two plain spoken sentences. */
function looksSpeakable(text: string): boolean {
  if (text === '') return false
  if (/https?:\/\/|\[[^\]]*\]\([^)]*\)|```|\||^\s*[-*+]\s|^\s*#/mu.test(text)) return false
  const sentences = text.split(/[。！？!?\n]/u).filter(part => part.trim() !== '')
  return sentences.length <= 2 && text.length <= 160
}

/**
 * Reduce a result that is not speakable as written to something a voice can
 * read: no markdown, no links, no list bullets, and at most the configured
 * number of sentences and characters. This is a rule-based floor; a later
 * layer may rewrite the result properly instead.
 * @param text - the result without markers.
 * @param contract - the configured cleanup limits.
 * @returns the cleaned text.
 */
export function cleanForSpeech(text: string, contract: VoiceContract): string {
  const { maxSentences, maxChars, urlReplacement } = contract.clean
  const stripped = text
    .replace(/```[\s\S]*?```/gu, '\n')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/https?:\/\/\S+/giu, urlReplacement)
    .replace(/^\s*[-*+>]\s+/gmu, '')
    .replace(/^\s*#{1,6}\s+/gmu, '')
    .replace(/\|/gu, ' ')
    .replace(/[*_~]{1,3}/gu, '')
  // A line break ends a spoken sentence just like a terminator does, so a list
  // cannot smuggle its whole body past the sentence limit.
  const sentences = stripped
    .split(/[。！？!?\n]/u)
    .map(part => part.replace(/\s+/gu, ' ').trim())
    .filter(part => part !== '')
    .slice(0, maxSentences)
  if (sentences.length === 0) return ''
  const joined = sentences.join('。')
  return joined.length > maxChars ? `${joined.slice(0, maxChars).trim()}…` : `${joined}。`
}

/**
 * The urgency floor an instruction's own wording demands.
 * @param text - the recognized instruction.
 * @param contract - the configured lexicon.
 * @returns `'now'` when the instruction asks for immediacy, otherwise undefined.
 */
export function detectUrgency(text: string, contract: VoiceContract): Urgency | undefined {
  return contract.urgencyLexicon.some(word => text.includes(word)) ? 'now' : undefined
}

/** The stronger of two urgencies; an absent one never weakens the other. */
export function maxUrgency(left: Urgency | undefined, right: Urgency | undefined): Urgency {
  const rank: Record<Urgency, number> = { idle: 0, next: 1, now: 2 }
  const candidates = [left, right].filter((value): value is Urgency => value !== undefined)
  if (candidates.length === 0) return 'next'
  return candidates.reduce((best, value) => (rank[value] > rank[best] ? value : best), candidates[0] ?? 'next')
}

/**
 * Whether one utterance answers a retry offer.
 * @param text - the recognized utterance.
 * @param phrases - the configured accept and reject phrases.
 * @returns `'accept'`, `'reject'`, or undefined when the utterance is something else.
 */
export function retryAnswer(
  text: string,
  phrases: VoiceContract['retry'],
): 'accept' | 'reject' | undefined {
  const trimmed = text.trim()
  if (phrases.accept.some(phrase => trimmed === phrase)) return 'accept'
  if (phrases.reject.some(phrase => trimmed === phrase)) return 'reject'
  return undefined
}

/**
 * The part of an announcement that is still unspoken, cut at a sentence
 * boundary so a resumed announcement never repeats a half-spoken sentence.
 * @param text - the announcement that was interrupted.
 * @param elapsedMs - how long it had been playing.
 * @param contract - the configured speaking rate and minimum remainder.
 * @returns the remaining text, or undefined when too little is left to resume.
 */
export function remainingSpeech(
  text: string,
  elapsedMs: number,
  contract: VoiceContract,
): string | undefined {
  const { charsPerSecond, minRemainingChars } = contract.resume
  const spoken = Math.max(0, Math.floor((elapsedMs / 1000) * charsPerSecond))
  if (spoken <= 0) return text
  let cut = -1
  for (let index = Math.min(spoken, text.length - 1); index >= 0; index -= 1) {
    if (SENTENCE_ENDS.includes(text[index] ?? '')) {
      cut = index + 1
      break
    }
  }
  if (cut < 0) return spoken >= text.length ? undefined : text
  const rest = text.slice(cut).trim()
  return rest.length < minRemainingChars ? undefined : rest
}

/**
 * Whether an utterance is small talk the pipeline answers without any model.
 * Only the opener is matched and only while the utterance stays short, so
 * "好的，帮我查一下今天的天气" still dispatches work.
 * @param text - the recognized utterance.
 * @param contract - the configured prefixes and length limit.
 * @returns whether the configured reply answers it directly.
 */
export function isChatter(text: string, contract: VoiceContract): boolean {
  if (text.length > contract.chatter.maxChars) return false
  const lowered = text.toLowerCase()
  return contract.chatter.prefixes.some(prefix => lowered.startsWith(prefix))
}

/** Whether an utterance opens with small talk, whatever its length. */
export function opensWithChatter(text: string, contract: VoiceContract): boolean {
  const lowered = text.toLowerCase()
  return contract.chatter.prefixes.some(prefix => lowered.startsWith(prefix))
}

/** What the rule layer concluded about one utterance. */
export type RouteHint = 'task' | 'chat' | 'unknown'

/** Text that only ever means "go look something up or change something". */
const EXTERNAL_SHAPE = /https?:\/\/|`[^`]+`|\/[\w.-]+\/[\w./-]+/u

/**
 * The rule layer's verdict. It is deliberately conservative: a task signal wins
 * over a chat signal, and anything it cannot classify stays `unknown` so the
 * classifier decides instead of a guess.
 * @param text - the recognized utterance.
 * @param contract - the configured routing vocabulary.
 * @returns `'task'` (dispatch without asking a model), `'chat'` (needs a reply,
 * never a background task) or `'unknown'` (the classifier decides).
 */
export function routeHint(text: string, contract: VoiceContract): RouteHint {
  const { taskVerbs, externalWords, chatVerbs, chatMaxChars } = contract.routing
  const lowered = text.toLowerCase()
  const hits = (words: readonly string[]): boolean =>
    words.some(word => lowered.includes(word.toLowerCase()))
  if (hits(taskVerbs) || hits(externalWords) || EXTERNAL_SHAPE.test(text)) return 'task'
  if (hits(chatVerbs) && text.length <= chatMaxChars) return 'chat'
  return 'unknown'
}

/**
 * Prefix a result that took long enough to deserve an apology.
 * @param text - the line about to be spoken.
 * @param elapsedMs - how long the task ran.
 * @param contract - the configured phrase and threshold.
 * @returns the line, prefixed when the wait was long.
 */
export function prefixLongWait(text: string, elapsedMs: number, contract: VoiceContract): string {
  if (contract.phrases.longWait === '' || elapsedMs < contract.longWaitSeconds * 1000) return text
  return `${contract.phrases.longWait}，${text}`
}

/**
 * The prompt one task session receives: earlier results it would otherwise not
 * see, the instruction, and the contract. A follow-up like "再读一首" lands in a
 * fresh session, so without the preamble it has no idea what came before.
 * @param instruction - the user's instruction.
 * @param contract - the configured preamble and closing contract.
 * @param context - earlier results, newest last; empty for the first task.
 * @returns the prompt to send.
 */
export function buildTaskPrompt(
  instruction: string,
  contract: VoiceContract,
  context: readonly string[] = [],
): string {
  const kept = context.slice(-contract.contextResults)
  const preamble = kept.length === 0
    ? ''
    : `${contract.contextPrompt.replace('{context}', kept.join('\n---\n'))}\n\n`
  return `${preamble}${instruction}\n\n${contract.contractPrompt}`
}

/** The prompt one steered task receives; the contract is restated so it survives. */
export function buildSteerPrompt(instruction: string, contract: VoiceContract): string {
  return `${instruction}\n\n${contract.contractPrompt}`
}

/** Fill `{reason}` in a configured phrase. */
export function fillReason(phrase: string, reason: string): string {
  return phrase.replace('{reason}', reason)
}
