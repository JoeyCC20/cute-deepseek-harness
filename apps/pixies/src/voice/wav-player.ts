/**
 * Plays one generated WAV file through the macOS `afplay` player. One child per
 * file keeps barge-in a single `kill()`.
 * @module @deepseek-ai/dsh-pixies-app/voice/wav-player
 */
import { describeError, nodeLocalTtsSpawn, type LocalTtsChild, type LocalTtsSpawn } from './local-tts-process.ts'

/** Dependencies of {@link WavPlayer}. */
export interface WavPlayerDeps {
  /** Player binary. */
  readonly binary: string
  /** Spawn override for tests; defaults to a real child process. */
  readonly spawnProcess?: LocalTtsSpawn
}

/** What the local tier needs from a WAV player. */
export interface WavPlayerFace {
  /** Whether a playback is currently running. */
  readonly active: boolean
  /**
   * Play one WAV file to completion.
   * @param file - the file to play.
   * @returns a promise that settles when playback finished.
   */
  play(file: string): Promise<void>
  /** Stop the running playback, if any. */
  cancel(): void
}

/** Plays generated WAV files one at a time. */
export class WavPlayer implements WavPlayerFace {
  private readonly binary: string
  private readonly spawn: LocalTtsSpawn
  private child: LocalTtsChild | undefined

  constructor(deps: WavPlayerDeps) {
    this.binary = deps.binary
    this.spawn = deps.spawnProcess ?? nodeLocalTtsSpawn
  }

  /** Whether a player child is currently alive. */
  get active(): boolean {
    return this.child !== undefined
  }

  /**
   * Play one WAV file to completion.
   * @param file - the file to play.
   * @returns a promise that settles when the player exits.
   */
  play(file: string): Promise<void> {
    this.cancel()
    let child: LocalTtsChild
    try {
      child = this.spawn(this.binary, [file])
    } catch (error: unknown) {
      return Promise.reject(new Error(`wav player could not start: ${describeError(error)}`))
    }
    this.child = child
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (finish: () => void): void => {
        if (settled) return
        settled = true
        if (this.child === child) this.child = undefined
        finish()
      }
      child.onStdout(() => {
        // The player reports nothing on stdout.
      })
      child.onStderr(() => {
        // A play failure surfaces through the exit code.
      })
      child.onError((error) => {
        settle(() => { reject(new Error(`wav player process error: ${error.message}`)) })
      })
      child.onExit((code, signal) => {
        if (code === 0) {
          settle(() => { resolve() })
          return
        }
        const reason = code !== null ? `code ${String(code)}` : `signal ${String(signal)}`
        settle(() => { reject(new Error(`wav player exited (${reason})`)) })
      })
    })
  }

  /** Stop the running player child, if any. */
  cancel(): void {
    const child = this.child
    if (child === undefined) return
    this.child = undefined
    child.kill()
  }
}
