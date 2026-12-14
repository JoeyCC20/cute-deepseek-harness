/**
 * Child-process face shared by the local TTS engine and the WAV player. The
 * narrow interface keeps tests free of `ChildProcess` casts and lets one
 * injectable spawn serve both sides.
 * @module @deepseek-ai/dsh-pixies-app/voice/local-tts-process
 */
import { spawn } from 'node:child_process'

/** The subset of one child process the local tier observes. */
export interface LocalTtsChild {
  /** Observe decoded stdout text. */
  onStdout(listener: (chunk: string) => void): void
  /** Observe decoded stderr text. */
  onStderr(listener: (chunk: string) => void): void
  /** Observe process termination. */
  onExit(listener: (code: number | null, signal: string | null) => void): void
  /** Observe a spawn or stream failure. */
  onError(listener: (error: Error) => void): void
  /** Ask the child to terminate. */
  kill(): void
}

/** Injectable spawn signature for the local tier. */
export type LocalTtsSpawn = (binary: string, args: readonly string[]) => LocalTtsChild

/**
 * Describe one unknown failure value for a diagnostic message.
 * @param error - the caught value.
 * @returns its message, or its string form.
 */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Spawn one real child process behind {@link LocalTtsChild}.
 * @param binary - executable to run.
 * @param args - its arguments.
 * @returns the observable child face.
 */
export function nodeLocalTtsSpawn(binary: string, args: readonly string[]): LocalTtsChild {
  const child = spawn(binary, [...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  return {
    onStdout: (listener) => { child.stdout.on('data', listener) },
    onStderr: (listener) => { child.stderr.on('data', listener) },
    onExit: (listener) => { child.once('exit', listener) },
    onError: (listener) => { child.once('error', listener) },
    kill: () => { child.kill('SIGTERM') },
  }
}
