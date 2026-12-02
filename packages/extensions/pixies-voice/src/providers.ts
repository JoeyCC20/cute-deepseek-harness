/**
 * Service-definition side of the three provider seams. Implementations arrive
 * with the P1a engine; consumers are the renderer orchestration modules.
 * Every seam is resolved to a complete {@link Spec} before construction, so a
 * consumer never sees a partially defaulted provider.
 * @module @deepseek-ai/dsh-pixies-voice/providers
 */
import type { AsrSpec, TtsSpec, VadSpec } from './config.ts'

/** One endpoint-level decision produced by VAD for a PCM frame. */
export interface VadDecision {
  /** Probability that the frame contains speech, in `[0, 1]`. */
  readonly probability: number
  /** True once the endpoint detector considers the utterance complete. */
  readonly endpoint: boolean
}

/** Streaming speech-to-text seam. */
export interface AsrProvider {
  readonly spec: AsrSpec
  /** Append one 16 kHz mono PCM frame. */
  feed(pcm: Uint8Array): void
  /** Finish the utterance and return its final transcript. */
  final(): Promise<string>
  dispose(): void
}

/** Streaming text-to-speech seam, always consumed sentence by sentence. */
export interface TtsProvider {
  readonly spec: TtsSpec
  /** Synthesize one sentence into PCM chunks, never a whole reply at once. */
  synthesize(sentence: string): AsyncIterable<Uint8Array>
  dispose(): void
}

/** Voice-activity and endpoint-detection seam. */
export interface VadProvider {
  readonly spec: VadSpec
  feed(pcm: Uint8Array): VadDecision
  dispose(): void
}

/** The three seams one deployment must resolve together. */
export interface VoiceProviders {
  readonly asr: AsrProvider
  readonly tts: TtsProvider
  readonly vad: VadProvider
}
