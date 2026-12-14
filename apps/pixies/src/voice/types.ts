/**
 * Shared value types for the renderer-side voice orchestration.
 * Events in, effects out; no Electron, React, or Cordis imports live here.
 * Mirrors `CANCEL_SOURCES` in `@deepseek-ai/dsh-pixies-voice` without making
 * the renderer depend on a Host plugin package.
 * @module apps/pixies/voice/types
 */

/** Where an explicit cancel came from. */
export type CancelSource = 'phrase' | 'model' | 'shortcut'

/** One resolved utterance intent. */
export type VoiceIntent =
  | { readonly kind: 'spawn'; readonly text: string }
  | { readonly kind: 'cancel'; readonly source: CancelSource; readonly taskId?: string }
  | { readonly kind: 'steer'; readonly text: string; readonly taskId?: string }
  | { readonly kind: 'answer'; readonly text: string }

/** What the fast model may answer when the rule prefilter is unsure. */
export type ModelDecision =
  | { readonly kind: 'spawn'; readonly text: string }
  | { readonly kind: 'cancel'; readonly taskId?: string }
  | { readonly kind: 'steer'; readonly text: string; readonly taskId?: string }
  | { readonly kind: 'answer'; readonly text: string }

/** Standalone cancel commands, matched as whole phrases rather than substrings. */
const CANCEL_PATTERN = /^(?:停|停止|取消)(?:一下|了吧|吧)?(?:[，。！,.!?\s]|$)|^(?:别做了|不要了|算了)(?:[，。！,.!?\s]|$)|^(?:stop|cancel)\b/iu

/** Markers that make an utterance context-dependent enough to need the model. */
const AMBIGUOUS_MARKERS = ['它', '那个', '这个', '刚才', '为什么', '结果', '怎么样', '上面', '继续', '呢'] as const

/**
 * Openers that make an utterance small talk rather than work. Sending these to
 * a background task session cost a greeting two tool calls and seven seconds.
 * Only the opener is matched, so "好的，帮我查天气" still dispatches by rule.
 */
const CHATTER_PREFIXES = [
  '你好', '您好', '哈喽', '嗨', '在吗', '在不在', '谢谢', '多谢', '感谢',
  '好的', '收到', '明白', '知道了', '辛苦', 'hello', 'hi',
] as const

/**
 * Whether an utterance is an explicit cancel command. Matching is anchored so
 * ordinary words starting with 停 (停车场, 停留) do not cancel a running task.
 * @param text - trimmed utterance.
 * @returns true for a standalone cancel command.
 */
export function matchesCancelPhrase(text: string): boolean {
  return CANCEL_PATTERN.test(text)
}

/**
 * Whether an utterance depends on prior context, or opens with small talk, and
 * therefore needs the model fallback.
 * @param text - trimmed utterance.
 * @returns true for a pronoun, reference or follow-up marker, an empty
 * utterance, or one that opens with small talk.
 */
export function looksAmbiguous(text: string): boolean {
  if (text.length === 0) return true
  if (AMBIGUOUS_MARKERS.some(marker => text.includes(marker))) return true
  const lowered = text.toLowerCase()
  return CHATTER_PREFIXES.some(prefix => lowered.startsWith(prefix))
}

/** Exhaustiveness guard for discriminated unions. */
export function unreachable(value: never): never {
  throw new Error(`unreachable voice state: ${JSON.stringify(value)}`)
}
