/**
 * The local Piper tier end to end: provision weights on first use, synthesize
 * one utterance and play it. Every failure rejects so the caller can fall back
 * to the system voice instead of going silent.
 * @module @deepseek-ai/dsh-pixies-app/voice/local-speech
 */
import { join } from 'node:path'
import {
  ensureLocalTtsAssets, type AssetDownloader, type AssetExtractor, type AssetFileSystem, type LocalTtsAssets,
} from './local-tts-assets.ts'
import { LocalTtsEngine } from './local-tts-engine.ts'
import { describeError, type LocalTtsSpawn } from './local-tts-process.ts'
import type { LocalTtsSettings } from './local-tts-settings.ts'
import { WavPlayer, type WavPlayerFace } from './wav-player.ts'

/** Dependencies of {@link LocalSpeech}. */
export interface LocalSpeechDeps {
  /** Resolved local-tier settings. */
  readonly settings: LocalTtsSettings
  /** File-system face used for provisioning and temp files. */
  readonly fs: AssetFileSystem
  /** Archive downloader. */
  readonly download: AssetDownloader
  /** Archive extractor. */
  readonly extract: AssetExtractor
  /** Player override; defaults to the standalone `afplay` player. */
  readonly player?: WavPlayerFace
  /** Spawn override for tests; defaults to real child processes. */
  readonly spawnProcess?: LocalTtsSpawn
  /** Where non-fatal problems are reported. */
  readonly onDiagnostic?: (message: string) => void
}

/** Speaks one utterance through the local Piper tier. */
export class LocalSpeech {
  private readonly deps: LocalSpeechDeps
  private readonly player: WavPlayerFace
  private engine: LocalTtsEngine | undefined
  private assets: Promise<LocalTtsAssets> | undefined
  private generation = 0
  private counter = 0

  constructor(deps: LocalSpeechDeps) {
    this.deps = deps
    this.player = deps.player ?? new WavPlayer({
      binary: deps.settings.playerBinary,
      ...(deps.spawnProcess === undefined ? {} : { spawnProcess: deps.spawnProcess }),
    })
  }

  /** Whether a synthesis or playback child is currently alive. */
  get active(): boolean {
    return (this.engine?.active ?? false) || this.player.active
  }

  /**
   * Speak one utterance, provisioning the weights on first use.
   * @param text - the sentence to speak.
   * @returns a promise that settles when playback finished or was cancelled.
   */
  async speak(text: string): Promise<void> {
    this.generation += 1
    const run = this.generation
    const assets = await this.ensureAssets()
    if (run !== this.generation) return
    const engine = new LocalTtsEngine({
      assets,
      threads: this.deps.settings.threads,
      ...(this.deps.spawnProcess === undefined ? {} : { spawnProcess: this.deps.spawnProcess }),
    })
    this.engine = engine
    await this.deps.fs.mkdir(this.deps.settings.tempDir)
    this.counter += 1
    const file = join(this.deps.settings.tempDir, `pixies-tts-${String(this.counter)}.wav`)
    try {
      await engine.synthesize(text, file)
      if (run !== this.generation) return
      await this.player.play(file)
    } finally {
      await this.remove(file)
    }
  }

  /** Stop synthesis and playback; a cancelled utterance stops silently. */
  cancel(): void {
    this.generation += 1
    this.engine?.cancel()
    this.player.cancel()
  }

  private async ensureAssets(): Promise<LocalTtsAssets> {
    this.assets ??= ensureLocalTtsAssets({
      settings: this.deps.settings,
      fs: this.deps.fs,
      download: this.deps.download,
      extract: this.deps.extract,
    }).catch((error: unknown) => {
      // A failed download must not poison later attempts.
      this.assets = undefined
      throw error instanceof Error ? error : new Error(describeError(error))
    })
    return this.assets
  }

  private async remove(file: string): Promise<void> {
    try {
      await this.deps.fs.remove(file)
    } catch (error: unknown) {
      this.deps.onDiagnostic?.(`local tts: could not remove ${file}: ${describeError(error)}`)
    }
  }
}
