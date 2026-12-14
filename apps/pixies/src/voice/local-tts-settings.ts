/**
 * Where the local Piper tier finds its runtime, weights and player. Every
 * deployment-varying choice is an environment override, and a malformed
 * override fails at launch instead of silently changing the audio path.
 * @module @deepseek-ai/dsh-pixies-app/voice/local-tts-settings
 */
import { join } from 'node:path'

/** sherpa-onnx binary that synthesizes one utterance into a WAV file. */
export const SHERPA_TTS_BINARY = 'sherpa-onnx-offline-tts'
/** Voice package the local tier downloads when nothing is cached yet. */
export const DEFAULT_PIPER_VOICE = 'vits-piper-zh_CN-huayan-medium'
/** Threads the runtime uses; four is the measured low-latency setting. */
export const DEFAULT_TTS_THREADS = 4
/** Release the weights come from; sherpa-onnx v2 dropped the piper frontend. */
export const TTS_MODEL_BASE_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models'
/** macOS player that plays one generated WAV file. */
export const DEFAULT_PLAYER_BINARY = '/usr/bin/afplay'

/** Everything the local tier needs to synthesize and play one utterance. */
export interface LocalTtsSettings {
  /** Cache root holding the runtime and the downloaded weights. */
  readonly root: string
  /** Directory one voice package is extracted into. */
  readonly modelDir: string
  /** sherpa-onnx offline TTS binary. */
  readonly binary: string
  /** Archive the weights are downloaded from. */
  readonly modelURL: string
  /** Archive the runtime is downloaded from; empty means "never download". */
  readonly runtimeURL: string
  /** Threads the runtime runs the network on. */
  readonly threads: number
  /** Player binary for the generated WAV file. */
  readonly playerBinary: string
  /** Directory generated WAV files are written to. */
  readonly tempDir: string
}

function threads(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_TTS_THREADS
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 64) {
    throw new Error(`pixies: DSH_PIXIES_TTS_THREADS must be an integer from 1 through 64, got ${JSON.stringify(value)}`)
  }
  return parsed
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value
}

/**
 * Resolve the local tier's paths and overrides.
 * @param env - the process environment.
 * @param userData - Electron's `userData` directory.
 * @param tempDir - directory for generated WAV files.
 * @returns the complete local-tier settings.
 */
export function resolveLocalTtsSettings(
  env: Record<string, string | undefined>,
  userData: string,
  tempDir: string,
): LocalTtsSettings {
  const root = nonEmpty(env.DSH_PIXIES_TTS_HOME) ?? join(userData, 'pixies-voice')
  const voice = nonEmpty(env.DSH_PIXIES_TTS_VOICE) ?? DEFAULT_PIPER_VOICE
  return {
    root,
    modelDir: join(root, 'models', voice),
    binary: nonEmpty(env.DSH_PIXIES_SHERPA_BIN) ?? join(root, 'runtime', 'bin', SHERPA_TTS_BINARY),
    modelURL: nonEmpty(env.DSH_PIXIES_TTS_MODEL_URL) ?? `${TTS_MODEL_BASE_URL}/${voice}.tar.bz2`,
    runtimeURL: nonEmpty(env.DSH_PIXIES_TTS_RUNTIME_URL) ?? '',
    threads: threads(env.DSH_PIXIES_TTS_THREADS),
    playerBinary: nonEmpty(env.DSH_PIXIES_AFPLAY_BIN) ?? DEFAULT_PLAYER_BINARY,
    tempDir,
  }
}
