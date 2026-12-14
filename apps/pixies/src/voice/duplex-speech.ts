/**
 * Playback routed through the capture process when that process can cancel the
 * shell's own voice from the microphone signal, with the standalone players as
 * the fallback. Without this routing the VAD never sees silence while a reply
 * plays and a spoken interruption cannot open its own round.
 * @module @deepseek-ai/dsh-pixies-app/voice/duplex-speech
 */
import type { PixiesPlaybackRequest } from '../speech.ts'
import type { PixiesVoiceEvent } from '../voice.ts'
import { describeError } from './local-tts-process.ts'
import type { SystemSpeech } from './tts-controller.ts'
import type { WavPlayerFace } from './wav-player.ts'

/** The capture process as a playback host. */
export interface DuplexHost {
  /** Whether the host renders playback with echo cancellation. */
  readonly duplex: boolean
  /** Whether a playback request is in flight. */
  readonly speaking: boolean
  /**
   * Play one announcement.
   * @param request - what to play, and where its own events go.
   * @returns a promise that settles on the playback's terminal state.
   */
  playback(request: PixiesPlaybackRequest): Promise<void>
  /** Cancel the running playback. */
  cancelSpeech(): void
}

/** Dependencies of {@link DuplexSpeech}. */
export interface DuplexSpeechDeps {
  /** The capture process. */
  readonly host: DuplexHost
  /** Locale used for synthesized playback. */
  readonly locale: string
  /** Where this face's own events go. */
  readonly onEvent: (event: PixiesVoiceEvent) => void
  /** Standalone player used when the host cannot cancel echo. */
  readonly fallback: SystemSpeech
  /** Where a failed in-process playback is reported. */
  readonly onDiagnostic?: (message: string) => void
}

/** The system-voice face that plays through the capture process when it can. */
export class DuplexSpeech implements SystemSpeech {
  private readonly deps: DuplexSpeechDeps

  constructor(deps: DuplexSpeechDeps) {
    this.deps = deps
  }

  /** Whether an utterance is currently running on either path. */
  get active(): boolean {
    return this.deps.host.speaking || this.deps.fallback.active
  }

  /**
   * Speak one reply through the capture process, falling back to the
   * standalone player when that process cannot render it.
   * @param text - the reply to speak.
   */
  speak(text: string): void {
    if (!this.deps.host.duplex) {
      this.deps.fallback.speak(text)
      return
    }
    void this.deps.host.playback({
      kind: 'text',
      text,
      locale: this.deps.locale,
      onEvent: (event) => { this.deps.onEvent(event) },
    }).catch((error: unknown) => {
      this.deps.onDiagnostic?.(`in-process playback failed, using the standalone player: ${describeError(error)}`)
      this.deps.fallback.speak(text)
    })
  }

  /** Stop the running utterance on whichever path owns it. */
  cancel(): void {
    this.deps.host.cancelSpeech()
    this.deps.fallback.cancel()
  }

  /** Stop and detach for app quit. */
  dispose(): void {
    this.deps.host.cancelSpeech()
    this.deps.fallback.dispose()
  }
}

/** Dependencies of {@link RoutedWavPlayer}. */
export interface RoutedWavPlayerDeps {
  /** The capture process. */
  readonly host: DuplexHost
  /** Standalone player used when the host cannot cancel echo. */
  readonly fallback: WavPlayerFace
}

/** The local tier's WAV player that prefers the capture process. */
export class RoutedWavPlayer implements WavPlayerFace {
  private readonly deps: RoutedWavPlayerDeps

  constructor(deps: RoutedWavPlayerDeps) {
    this.deps = deps
  }

  /** Whether a playback is currently running on either path. */
  get active(): boolean {
    return this.deps.host.speaking || this.deps.fallback.active
  }

  /**
   * Play one generated WAV file through the capture process, falling back to
   * the standalone player when that process cannot render it.
   * @param file - the file to play.
   * @returns a promise that settles when playback finished.
   */
  play(file: string): Promise<void> {
    if (!this.deps.host.duplex) return this.deps.fallback.play(file)
    return this.deps.host.playback({ kind: 'file', file })
      .catch(() => this.deps.fallback.play(file))
  }

  /** Stop the running playback on whichever path owns it. */
  cancel(): void {
    this.deps.host.cancelSpeech()
    this.deps.fallback.cancel()
  }
}
