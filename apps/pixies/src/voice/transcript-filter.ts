/**
 * Transcript hygiene for the recognizer. Two failure modes are filtered here:
 * recognizer hallucinations on noise or silence (a bare interjection), and the
 * shell hearing its own announcement while it is still playing.
 * @module @deepseek-ai/dsh-pixies-app/voice/transcript-filter
 */

/** Bare interjections a recognizer hallucinates on noise or silence. */
export const HALLUCINATED_INTERJECTIONS: ReadonlySet<string> = new Set([
  '嗯', '嗯嗯', '啊', '啊啊', '哦', '哦哦', '呃', '呃呃', '唔', '哎', '诶', '欸', '额',
])

/**
 * Shortest run of characters the running announcement does not contain that may
 * still count as a spoken interruption. A recognizer that mishears our own voice
 * yields one or two stray characters; a real instruction yields more.
 */
export const MIN_NOVEL_CHARS = 3

/** Verdict for one transcript heard while an announcement is playing. */
export interface EchoVerdict {
  /** Whether the transcript carries nothing beyond the running announcement. */
  readonly echo: boolean
  /** The longest part of the transcript the announcement does not contain. */
  readonly novel: string
}

/**
 * Strip everything that carries no meaning for comparison.
 * @param text - raw recognized or spoken text.
 * @returns lowercase letters, digits and CJK only.
 */
export function normalizeTranscript(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}

/**
 * Whether one transcript is recognizer noise rather than an utterance.
 * @param text - raw recognized text.
 * @returns true for blank text and for a bare hallucinated interjection.
 */
export function isNoiseTranscript(text: string): boolean {
  const normalized = normalizeTranscript(text)
  return normalized === '' || HALLUCINATED_INTERJECTIONS.has(normalized)
}

function bigrams(text: string): string[] {
  const grams: string[] = []
  for (let index = 0; index + 1 < text.length; index += 1) {
    grams.push(text.slice(index, index + 2))
  }
  return grams
}

/**
 * Judge one transcript against the announcement that is currently playing. A
 * recognizer fed both voices at once returns them merged, so an interruption is
 * the longest stretch of characters the announcement does not contain — not the
 * share of the whole transcript.
 * @param transcript - raw recognized text.
 * @param spoken - the announcement being played, if any.
 * @returns whether it is only an echo, and the part that is not.
 */
export function judgeTranscript(transcript: string, spoken: string | undefined): EchoVerdict {
  const heard = normalizeTranscript(transcript)
  if (heard === '') return { echo: true, novel: '' }
  const said = spoken === undefined ? '' : normalizeTranscript(spoken)
  if (said === '') return { echo: false, novel: heard }
  if (said.includes(heard)) return { echo: true, novel: '' }
  const saidGrams = new Set(bigrams(said))
  const heardGrams = bigrams(heard)
  let bestStart = 0
  let bestLength = 0
  let runStart = -1
  for (let index = 0; index <= heardGrams.length; index += 1) {
    const gram = heardGrams[index]
    if (gram !== undefined && !saidGrams.has(gram)) {
      if (runStart < 0) runStart = index
      const length = index - runStart + 1
      if (length > bestLength) {
        bestStart = runStart
        bestLength = length
      }
    } else {
      runStart = -1
    }
  }
  // A run of n unheard bigrams spans n + 1 characters.
  const novel = bestLength === 0 ? '' : heard.slice(bestStart, bestStart + bestLength + 1)
  return novel.length >= MIN_NOVEL_CHARS
    ? { echo: false, novel }
    : { echo: true, novel: '' }
}
