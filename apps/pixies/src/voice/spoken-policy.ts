/**
 * What may be read aloud. A failure, a rate-limit answer or any other system
 * payload is never read out: the audio gets one short phrase, while the
 * transcript, the task board and the log keep the full text.
 * @module @deepseek-ai/dsh-pixies-app/voice/spoken-policy
 */

/** Spoken instead of any failure, rate-limit or system payload. */
export const FAILURE_UTTERANCE = '出错啦'

/** An HTTP status in front of a payload, as `turn/end` failures report it. */
const STATUS_PREFIX = /^\s*[1-5]\d{2}\s*[:：]/u

/** A JSON error envelope at the start of the text. */
const ERROR_ENVELOPE = /^\s*\{[\s\S]{0,400}?"(error|code|message|type|request_id)"\s*:/u

/** Provider, transport and shell failure vocabulary. */
const FAILURE_VOCABULARY: readonly RegExp[] = [
  /rate.?limit|too many requests/iu,
  /overloaded|temporarily (unavailable|overloaded)|service unavailable/iu,
  /authentication fails|invalid api key|unknown model|permission denied/iu,
  /failed to fetch|internal (server )?error|bad gateway|gateway timeout/iu,
  /session\/prompt failed/iu,
  /限流|服务繁忙|鉴权失败|请求失败|语音输入失败|接口报错/u,
]

/**
 * Decide whether one candidate utterance is a failure or system payload.
 * @param text - the text about to be spoken.
 * @returns true when the audio must be reduced to {@link FAILURE_UTTERANCE}.
 */
export function isFailureNotice(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '') return false
  if (STATUS_PREFIX.test(trimmed) || ERROR_ENVELOPE.test(trimmed)) return true
  return FAILURE_VOCABULARY.some(pattern => pattern.test(trimmed))
}

/**
 * Reduce one candidate utterance to what may be read aloud.
 * @param text - the text about to be spoken.
 * @returns the text itself, or {@link FAILURE_UTTERANCE} for a failure or
 * system payload.
 */
export function spokenUtterance(text: string): string {
  return isFailureNotice(text) ? FAILURE_UTTERANCE : text
}
