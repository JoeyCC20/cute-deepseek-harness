/**
 * Weight and runtime provisioning for the local Piper tier. A missing runtime
 * is a deployment error unless an explicit runtime URL opts into downloading
 * it; missing weights are downloaded once and then reused from the cache.
 * @module @deepseek-ai/dsh-pixies-app/voice/local-tts-assets
 */
import { join } from 'node:path'
import type { LocalTtsSettings } from './local-tts-settings.ts'

/** File-system face the provisioner needs; injected so tests stay in memory. */
export interface AssetFileSystem {
  /** Whether one path exists. */
  exists(path: string): boolean
  /** Names directly inside one directory. */
  readdir(directory: string): readonly string[]
  /** Create one directory, including its parents. */
  mkdir(directory: string): Promise<void>
  /** Write one file. */
  writeFile(path: string, data: Uint8Array): Promise<void>
  /** Move one file into place. */
  rename(from: string, to: string): Promise<void>
  /** Delete one file; a missing file is not an error. */
  remove(path: string): Promise<void>
}

/** Download one archive; rejects when the response is not a success. */
export type AssetDownloader = (url: string) => Promise<Uint8Array>

/** Extract one archive into a directory, dropping leading path components. */
export type AssetExtractor = (archive: string, destination: string, stripComponents: number) => Promise<void>

/** Resolved paths one synthesis needs. */
export interface LocalTtsAssets {
  /** sherpa-onnx offline TTS binary. */
  readonly binary: string
  /** Voice ONNX weights. */
  readonly model: string
  /** Token table that ships with the voice package. */
  readonly tokens: string
  /** espeak-ng data directory that ships with the voice package. */
  readonly dataDir: string
}

/** Dependencies of {@link ensureLocalTtsAssets}. */
export interface LocalTtsAssetDeps {
  /** Resolved local-tier settings. */
  readonly settings: LocalTtsSettings
  /** File-system face. */
  readonly fs: AssetFileSystem
  /** Archive downloader. */
  readonly download: AssetDownloader
  /** Archive extractor. */
  readonly extract: AssetExtractor
}

async function provision(
  deps: LocalTtsAssetDeps,
  archive: string,
  destination: string,
  url: string,
  stripComponents: number,
): Promise<void> {
  const { fs } = deps
  await fs.mkdir(destination)
  const partial = `${archive}.partial`
  await fs.writeFile(partial, await deps.download(url))
  await deps.extract(partial, destination, stripComponents)
  await fs.remove(partial)
}

function voiceModel(fs: AssetFileSystem, modelDir: string): string {
  const candidates = fs.readdir(modelDir).filter(name => name.endsWith('.onnx'))
  if (candidates.length !== 1) {
    throw new Error(`local tts: expected exactly one .onnx in ${modelDir}, found ${String(candidates.length)}`)
  }
  return join(modelDir, candidates[0] ?? '')
}

/**
 * Make the local tier runnable: download the weights when they are missing and
 * fail loudly when the runtime is neither installed nor downloadable.
 * @param deps - settings plus the file-system, download and extract faces.
 * @returns the resolved runtime and weight paths.
 */
export async function ensureLocalTtsAssets(deps: LocalTtsAssetDeps): Promise<LocalTtsAssets> {
  const { fs, settings } = deps
  if (!fs.exists(settings.binary)) {
    if (settings.runtimeURL === '') {
      throw new Error(
        `local tts: runtime is missing at ${settings.binary}; `
        + 'set DSH_PIXIES_SHERPA_BIN or DSH_PIXIES_TTS_RUNTIME_URL',
      )
    }
    await provision(deps, join(settings.root, 'runtime.tar.bz2'), join(settings.root, 'runtime'), settings.runtimeURL, 1)
    if (!fs.exists(settings.binary)) {
      throw new Error(`local tts: runtime archive did not provide ${settings.binary}`)
    }
  }
  const tokens = join(settings.modelDir, 'tokens.txt')
  const dataDir = join(settings.modelDir, 'espeak-ng-data')
  if (!fs.exists(tokens) || !fs.exists(dataDir)) {
    await provision(
      deps,
      join(settings.root, 'voice.tar.bz2'),
      join(settings.root, 'models'),
      settings.modelURL,
      0,
    )
  }
  if (!fs.exists(tokens) || !fs.exists(dataDir)) {
    throw new Error(`local tts: voice archive did not provide tokens.txt and espeak-ng-data in ${settings.modelDir}`)
  }
  return { binary: settings.binary, model: voiceModel(fs, settings.modelDir), tokens, dataDir }
}
