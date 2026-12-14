/** Weight and runtime provisioning for the local Piper tier. */
import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ensureLocalTtsAssets, type AssetDownloader, type AssetExtractor, type AssetFileSystem,
} from '../src/voice/local-tts-assets.ts'
import { resolveLocalTtsSettings, type LocalTtsSettings } from '../src/voice/local-tts-settings.ts'

interface MemoryFs extends AssetFileSystem {
  readonly files: Map<string, Uint8Array>
  readonly dirs: Set<string>
  readonly removed: string[]
}

function memoryFs(): MemoryFs {
  const files = new Map<string, Uint8Array>()
  const dirs = new Set<string>()
  const removed: string[] = []
  const fs: MemoryFs = {
    files,
    dirs,
    removed,
    exists: path => files.has(path) || dirs.has(path),
    readdir: (directory) => {
      const prefix = directory.endsWith(sep) ? directory : `${directory}${sep}`
      const names = new Set<string>()
      for (const key of [...files.keys(), ...dirs]) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (rest !== '') names.add(rest.split(sep)[0] ?? rest)
      }
      return [...names]
    },
    mkdir: async (directory) => { dirs.add(directory) },
    writeFile: async (path, data) => { files.set(path, data) },
    rename: async (from, to) => {
      const data = files.get(from)
      if (data === undefined) throw new Error(`missing ${from}`)
      files.set(to, data)
      files.delete(from)
    },
    remove: async (path) => {
      files.delete(path)
      removed.push(path)
    },
  }
  return fs
}

function settings(overrides: Record<string, string> = {}): LocalTtsSettings {
  return resolveLocalTtsSettings({ DSH_PIXIES_TTS_HOME: '/cache', ...overrides }, '/userdata', '/tmp')
}

const VOICE = 'zh_CN-huayan-medium.onnx'

function seedVoice(fs: MemoryFs, modelDir: string, models: readonly string[] = [VOICE]): void {
  fs.dirs.add(modelDir)
  fs.dirs.add(join(modelDir, 'espeak-ng-data'))
  fs.files.set(join(modelDir, 'tokens.txt'), new Uint8Array([1]))
  for (const model of models) fs.files.set(join(modelDir, model), new Uint8Array([2]))
}

describe('ensureLocalTtsAssets', () => {
  it('reuses a cached runtime and voice without downloading', async () => {
    const fs = memoryFs()
    const local = settings()
    fs.files.set(local.binary, new Uint8Array([0]))
    seedVoice(fs, local.modelDir)
    const download: AssetDownloader = async () => { throw new Error('must not download') }
    const extract: AssetExtractor = async () => { throw new Error('must not extract') }
    await expect(ensureLocalTtsAssets({ settings: local, fs, download, extract })).resolves.toEqual({
      binary: local.binary,
      model: join(local.modelDir, VOICE),
      tokens: join(local.modelDir, 'tokens.txt'),
      dataDir: join(local.modelDir, 'espeak-ng-data'),
    })
  })

  it('downloads and extracts the voice when the weights are missing', async () => {
    const fs = memoryFs()
    const local = settings()
    fs.files.set(local.binary, new Uint8Array([0]))
    const downloads: string[] = []
    const extracted: Array<{ archive: string; destination: string; strip: number }> = []
    const download: AssetDownloader = async (url) => {
      downloads.push(url)
      return new Uint8Array([7])
    }
    const extract: AssetExtractor = async (archive, destination, strip) => {
      extracted.push({ archive, destination, strip })
      seedVoice(fs, local.modelDir)
    }
    const assets = await ensureLocalTtsAssets({ settings: local, fs, download, extract })
    expect(downloads).toEqual([local.modelURL])
    expect(extracted).toEqual([{
      archive: join(local.root, 'voice.tar.bz2.partial'), destination: join(local.root, 'models'), strip: 0,
    }])
    expect(assets.model).toBe(join(local.modelDir, VOICE))
    expect(fs.removed).toEqual([join(local.root, 'voice.tar.bz2.partial')])
  })

  it('fails loudly when the runtime is neither installed nor downloadable', async () => {
    const fs = memoryFs()
    const local = settings()
    seedVoice(fs, local.modelDir)
    await expect(ensureLocalTtsAssets({
      settings: local,
      fs,
      download: async () => new Uint8Array([0]),
      extract: async () => undefined,
    })).rejects.toThrow(/DSH_PIXIES_SHERPA_BIN/u)
  })

  it('downloads the runtime only when an explicit URL opts in', async () => {
    const fs = memoryFs()
    const local = settings({ DSH_PIXIES_TTS_RUNTIME_URL: 'https://example.com/runtime.tar.bz2' })
    const extracted: Array<{ destination: string; strip: number }> = []
    const extract: AssetExtractor = async (_archive, destination, strip) => {
      extracted.push({ destination, strip })
      fs.files.set(local.binary, new Uint8Array([0]))
      seedVoice(fs, local.modelDir)
    }
    const assets = await ensureLocalTtsAssets({
      settings: local, fs, download: async () => new Uint8Array([7]), extract,
    })
    expect(extracted).toEqual([{ destination: join(local.root, 'runtime'), strip: 1 }])
    expect(assets.binary).toBe(local.binary)
  })

  it('rejects a runtime archive that does not provide the binary', async () => {
    const fs = memoryFs()
    const local = settings({ DSH_PIXIES_TTS_RUNTIME_URL: 'https://example.com/runtime.tar.bz2' })
    seedVoice(fs, local.modelDir)
    await expect(ensureLocalTtsAssets({
      settings: local, fs, download: async () => new Uint8Array([7]), extract: async () => undefined,
    })).rejects.toThrow(/did not provide/u)
  })

  it('rejects a voice archive without tokens and espeak data', async () => {
    const fs = memoryFs()
    const local = settings()
    fs.files.set(local.binary, new Uint8Array([0]))
    await expect(ensureLocalTtsAssets({
      settings: local, fs, download: async () => new Uint8Array([7]), extract: async () => undefined,
    })).rejects.toThrow(/tokens\.txt and espeak-ng-data/u)
  })

  it('requires exactly one ONNX model in the voice directory', async () => {
    const fs = memoryFs()
    const local = settings()
    fs.files.set(local.binary, new Uint8Array([0]))
    seedVoice(fs, local.modelDir, ['a.onnx', 'b.onnx'])
    await expect(ensureLocalTtsAssets({
      settings: local, fs, download: async () => new Uint8Array([0]), extract: async () => undefined,
    })).rejects.toThrow(/exactly one \.onnx/u)
  })
})
