/**
 * The one spoken-reply entry point. The local Piper tier is tried first when it
 * is selected; any failure falls back to the macOS system voice so a reply is
 * never silently dropped. Exactly one terminal event is emitted per utterance.
 * @module @deepseek-ai/dsh-pixies-app/voice/tts-controller
 */
import { spokenUtterance } from './spoken-policy.ts'
import { spokenText, type PixiesVoiceEvent } from '../voice.ts'
import { describeError } from './local-tts-process.ts'

/** Tiers one deployment may select. */
export const TTS_TIERS = ['system', 'piper'] as const

/** Id of a tier declared in {@link TTS_TIERS}. */
export type PixiesTtsTier = typeof TTS_TIERS[number]

/** The system-voice face this controller falls back to. */
export interface SystemSpeech {
  /** Speak one reply; the implementation emits its own events. */
  speak(text: string): void
  /** Stop the running utterance. */
  cancel(): void
  /** Stop and detach for app quit. */
  dispose(): void
  /** Whether an utterance is currently running. */
  readonly active: boolean
}

/** The local-tier face this controller drives. */
export interface LocalSpeechFace {
  /** Speak one sentence to completion. */
  speak(text: string): Promise<void>
  /** Stop synthesis and playback. */
  cancel(): void
  /** Whether a child is currently alive. */
  readonly active: boolean
}

/** Dependencies of {@link PixiesTtsController}. */
export interface PixiesTtsDeps {
  /** Tier selected for this launch. */
  readonly tier: PixiesTtsTier
  /** Where every spoken-reply event goes. */
  readonly onEvent: (event: PixiesVoiceEvent) => void
  /** System-voice fallback. */
  readonly system: SystemSpeech
  /** Local tier; absent leaves the system voice as the only path. */
  readonly local?: LocalSpeechFace
  /** Where tier switches and fallbacks are reported. */
  readonly onDiagnostic?: (message: string) => void
  /** Called when the local tier finished one utterance, so a fallback notice can clear. */
  readonly onLocalSuccess?: () => void
}

/** Speaks replies through the selected tier with a system-voice fallback. */
export class PixiesTtsController {
  private readonly deps: PixiesTtsDeps
  private generation = 0
  private localActive = false
  private systemActive = false

  constructor(deps: PixiesTtsDeps) {
    this.deps = deps
  }

  /** Whether an utterance is currently running on either tier. */
  get active(): boolean {
    return this.localActive || this.systemActive
  }

  /**
   * Speak one reply, replacing any utterance already in flight.
   * @param text - the assistant's visible reply.
   */
  speak(text: string): void {
    const utterance = spokenText(spokenUtterance(text))
    if (utterance === '') return
    this.cancel()
    this.generation += 1
    const run = this.generation
    const local = this.deps.local
    if (this.deps.tier !== 'piper' || local === undefined) {
      this.systemActive = true
      this.deps.system.speak(text)
      return
    }
    this.localActive = true
    this.deps.onEvent({ type: 'speaking' })
    void local.speak(utterance).then(() => {
      if (run !== this.generation) return
      this.localActive = false
      this.deps.onLocalSuccess?.()
      this.deps.onEvent({ type: 'done' })
    }, (error: unknown) => {
      if (run !== this.generation) return
      this.localActive = false
      this.deps.onDiagnostic?.(`local tts failed, using the system voice: ${describeError(error)}`)
      this.systemActive = true
      this.deps.system.speak(text)
    })
  }

  /** Stop the running utterance on whichever tier owns it. */
  cancel(): void {
    const localWasActive = this.localActive
    const systemWasActive = this.systemActive
    this.generation += 1
    this.localActive = false
    this.systemActive = false
    // Only the owning tier is touched: an idle controller must not kill a tier
    // it does not know to be running.
    if (localWasActive) this.deps.local?.cancel()
    // The system controller emits its own terminal event; the local tier does not.
    if (systemWasActive) this.deps.system.cancel()
    else if (localWasActive) this.deps.onEvent({ type: 'cancelled' })
  }

  /** Stop and permanently detach (app quit). */
  dispose(): void {
    this.cancel()
    this.deps.system.dispose()
  }
}
