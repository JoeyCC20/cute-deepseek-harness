/**
 * One-shot sherpa-onnx synthesis: one child process per utterance, because the
 * shipped CLI loads its weights per process and offers no streaming mode.
 * @module @deepseek-ai/dsh-pixies-app/voice/local-tts-engine
 */
import type { LocalTtsAssets } from './local-tts-assets.ts'
import { describeError, type LocalTtsChild, type LocalTtsSpawn } from './local-tts-process.ts'
import { nodeLocalTtsSpawn } from './local-tts-process.ts'

/** Dependencies of {@link LocalTtsEngine}. */
export interface LocalTtsEngineDeps {
  /** Resolved runtime and weight paths. */
  readonly assets: LocalTtsAssets
  /** Threads the runtime runs the network on. */
  readonly threads: number
  /** Spawn override for tests; defaults to a real child process. */
  readonly spawnProcess?: LocalTtsSpawn
}

/** Synthesizes one utterance into a WAV file through sherpa-onnx. */
export class LocalTtsEngine {
  private readonly deps: LocalTtsEngineDeps
  private readonly spawn: LocalTtsSpawn
  private child: LocalTtsChild | undefined

  constructor(deps: LocalTtsEngineDeps) {
    this.deps = deps
    this.spawn = deps.spawnProcess ?? nodeLocalTtsSpawn
  }

  /** Whether a synthesis child is currently alive. */
  get active(): boolean {
    return this.child !== undefined
  }

  /**
   * Synthesize one utterance.
   * @param text - the sentence to speak.
   * @param outputFile - WAV file the runtime writes.
   * @returns a promise that settles when the runtime exits.
   */
  synthesize(text: string, outputFile: string): Promise<void> {
    this.cancel()
    const { assets } = this.deps
    let child: LocalTtsChild
    try {
      child = this.spawn(assets.binary, [
        `--num-threads=${String(this.deps.threads)}`,
        `--vits-model=${assets.model}`,
        `--vits-tokens=${assets.tokens}`,
        `--vits-data-dir=${assets.dataDir}`,
        `--output-filename=${outputFile}`,
        text,
      ])
    } catch (error: unknown) {
      return Promise.reject(new Error(`local tts engine could not start: ${describeError(error)}`))
    }
    this.child = child
    return new Promise<void>((resolve, reject) => {
      let stderr = ''
      let settled = false
      const settle = (finish: () => void): void => {
        if (settled) return
        settled = true
        if (this.child === child) this.child = undefined
        finish()
      }
      child.onStdout(() => {
        // The runtime writes its progress to stderr; stdout carries no contract.
      })
      child.onStderr((chunk) => { stderr = `${stderr}${chunk}`.slice(-2048) })
      child.onError((error) => {
        settle(() => { reject(new Error(`local tts engine process error: ${error.message}`)) })
      })
      child.onExit((code, signal) => {
        if (code === 0) {
          settle(() => { resolve() })
          return
        }
        const reason = code !== null ? `code ${String(code)}` : `signal ${String(signal)}`
        const detail = stderr.trim().slice(0, 300)
        settle(() => { reject(new Error(`local tts engine exited (${reason})${detail === '' ? '' : `: ${detail}`}`)) })
      })
    })
  }

  /** Terminate the running synthesis child, if any. */
  cancel(): void {
    const child = this.child
    if (child === undefined) return
    this.child = undefined
    child.kill()
  }
}
