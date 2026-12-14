/** The local Piper tier end to end: provision, synthesize, play, clean up. */
import { describe, expect, it } from 'vitest'
import type { AssetDownloader, AssetExtractor } from '../src/voice/local-tts-assets.ts'
import { LocalSpeech } from '../src/voice/local-speech.ts'
import type { LocalTtsSpawn } from '../src/voice/local-tts-process.ts'
import { resolveLocalTtsSettings } from '../src/voice/local-tts-settings.ts'
import { fakeChild, memoryFs, seedVoice, type FakeChild, type MemoryFs } from './local-tts-fakes.ts'

interface Harness {
  readonly speech: LocalSpeech
  readonly fs: MemoryFs
  readonly children: FakeChild[]
  readonly calls: Array<{ binary: string; args: readonly string[] }>
  readonly downloads: string[]
  readonly extractions: string[]
  readonly diagnostics: string[]
  readonly binary: string
  readonly modelDir: string
}

function harness(options: {
  readonly runtime?: boolean
  readonly voice?: boolean
  readonly download?: AssetDownloader
  readonly remove?: () => Promise<void>
} = {}): Harness {
  const fs = memoryFs()
  const settings = resolveLocalTtsSettings({ DSH_PIXIES_TTS_HOME: '/cache' }, '/userdata', '/tmp')
  if (options.runtime !== false) fs.files.set(settings.binary, new Uint8Array([0]))
  if (options.voice !== false) seedVoice(fs, settings.modelDir)
  const children: FakeChild[] = []
  const calls: Array<{ binary: string; args: readonly string[] }> = []
  const downloads: string[] = []
  const extractions: string[] = []
  const diagnostics: string[] = []
  const spawn: LocalTtsSpawn = (binary, args) => {
    calls.push({ binary, args })
    const child = fakeChild()
    children.push(child)
    return child
  }
  const download: AssetDownloader = options.download ?? (async (url) => {
    downloads.push(url)
    return new Uint8Array([7])
  })
  const extract: AssetExtractor = async (archive, destination) => {
    extractions.push(`${archive} -> ${destination}`)
    seedVoice(fs, settings.modelDir)
  }
  const speech = new LocalSpeech({
    settings,
    fs: options.remove === undefined ? fs : { ...fs, remove: options.remove },
    download,
    extract,
    spawnProcess: spawn,
    onDiagnostic: (message) => { diagnostics.push(message) },
  })
  return {
    speech, fs, children, calls, downloads, extractions, diagnostics,
    binary: settings.binary, modelDir: settings.modelDir,
  }
}

const flush = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 0) }) }

describe('LocalSpeech', () => {
  it('synthesizes one utterance, plays it and removes the temp file', async () => {
    const h = harness()
    const pending = h.speech.speak('你好。')
    await flush()
    expect(h.speech.active).toBe(true)
    expect(h.calls[0]?.binary).toBe(h.binary)
    expect(h.calls[0]?.args).toContain('--output-filename=/tmp/pixies-tts-1.wav')
    expect(h.fs.dirs.has('/tmp')).toBe(true)
    h.children[0]?.exit(0)
    await flush()
    expect(h.calls[1]).toEqual({ binary: '/usr/bin/afplay', args: ['/tmp/pixies-tts-1.wav'] })
    h.children[1]?.exit(0)
    await expect(pending).resolves.toBeUndefined()
    expect(h.fs.removed).toEqual(['/tmp/pixies-tts-1.wav'])
    expect(h.speech.active).toBe(false)
  })

  it('downloads the weights on first use and reuses them afterwards', async () => {
    const h = harness({ voice: false })
    const first = h.speech.speak('第一句。')
    await flush()
    expect(h.downloads).toEqual(['https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-zh_CN-huayan-medium.tar.bz2'])
    expect(h.extractions).toEqual(['/cache/voice.tar.bz2.partial -> /cache/models'])
    h.children[0]?.exit(0)
    await flush()
    h.children[1]?.exit(0)
    await expect(first).resolves.toBeUndefined()

    const second = h.speech.speak('第二句。')
    await flush()
    expect(h.downloads).toHaveLength(1)
    h.children[2]?.exit(0)
    await flush()
    h.children[3]?.exit(0)
    await expect(second).resolves.toBeUndefined()
  })

  it('rejects when the runtime is missing and retries provisioning next time', async () => {
    let attempt = 0
    const h = harness({
      runtime: false,
      voice: false,
      download: async () => {
        attempt += 1
        if (attempt === 1) throw new Error('offline')
        return new Uint8Array([7])
      },
    })
    await expect(h.speech.speak('你好。')).rejects.toThrow('offline')
    expect(h.children).toHaveLength(0)
    await expect(h.speech.speak('你好。')).rejects.toThrow(/DSH_PIXIES_SHERPA_BIN/u)
  })

  it('stops silently when cancelled before synthesis starts', async () => {
    const h = harness()
    const pending = h.speech.speak('你好。')
    h.speech.cancel()
    await expect(pending).resolves.toBeUndefined()
    expect(h.children).toHaveLength(0)
    expect(h.fs.removed).toEqual([])
  })

  it('kills a running synthesis and never starts playback', async () => {
    const h = harness()
    const pending = h.speech.speak('你好。')
    await flush()
    h.speech.cancel()
    expect(h.children[0]?.kills).toBe(1)
    h.children[0]?.exit(null, 'SIGTERM')
    await expect(pending).rejects.toThrow(/engine exited/u)
    expect(h.calls).toHaveLength(1)
    expect(h.fs.removed).toEqual(['/tmp/pixies-tts-1.wav'])
  })

  it('reports a temp file it cannot remove', async () => {
    const h = harness({ remove: async () => { throw new Error('busy') } })
    const pending = h.speech.speak('你好。')
    await flush()
    h.children[0]?.exit(0)
    await flush()
    h.children[1]?.exit(0)
    await expect(pending).resolves.toBeUndefined()
    expect(h.diagnostics).toEqual(['local tts: could not remove /tmp/pixies-tts-1.wav: busy'])
  })
})
