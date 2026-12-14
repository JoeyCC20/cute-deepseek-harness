/**
 * Marks when the shell is speaking. While a reply is being spoken — and for a
 * short cooldown after it ends — a recognized transcript is compared against the
 * announcement instead of being delivered, so the agent never acts on its own
 * voice while a spoken interruption still gets through.
 * @module @deepseek-ai/dsh-pixies-app/voice/self-capture-gate
 */

/** Cooldown after the last terminal voice event, in milliseconds. */
export const DEFAULT_SELF_CAPTURE_COOLDOWN_MS = 400

/** Dependencies of {@link SelfCaptureGate}. */
export interface SelfCaptureGateDeps {
  /** Cooldown after playback ends, in milliseconds. */
  readonly cooldownMs?: number
  /** Injected clock for deterministic tests. */
  readonly now?: () => number
}

/** Decides whether a recognized event may reach the orchestrator and the UI. */
export class SelfCaptureGate {
  private readonly cooldownMs: number
  private readonly now: () => number
  private playing = false
  private cooldownUntil = 0

  constructor(deps: SelfCaptureGateDeps = {}) {
    this.cooldownMs = deps.cooldownMs ?? DEFAULT_SELF_CAPTURE_COOLDOWN_MS
    this.now = deps.now ?? Date.now
  }

  /** Whether a recognized event may be delivered right now. */
  get accepting(): boolean {
    return !this.playing && this.now() >= this.cooldownUntil
  }

  /** Mark the start of a spoken reply. */
  playbackStarted(): void {
    this.playing = true
  }

  /** Mark the end of a spoken reply and open the cooldown window. */
  playbackFinished(): void {
    this.playing = false
    this.cooldownUntil = this.now() + this.cooldownMs
  }
}
