/** Local-tier path and override resolution. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PIPER_VOICE, DEFAULT_TTS_THREADS, SHERPA_TTS_BINARY, TTS_MODEL_BASE_URL,
  resolveLocalTtsSettings,
} from '../src/voice/local-tts-settings.ts'

const USER_DATA = '/users/me/Library/Application Support/Pixies'
const TEMP = '/tmp'

describe('resolveLocalTtsSettings', () => {
  it('derives every path from the userData cache root', () => {
    const settings = resolveLocalTtsSettings({}, USER_DATA, TEMP)
    const root = join(USER_DATA, 'pixies-voice')
    expect(settings).toEqual({
      root,
      modelDir: join(root, 'models', DEFAULT_PIPER_VOICE),
      binary: join(root, 'runtime', 'bin', SHERPA_TTS_BINARY),
      modelURL: `${TTS_MODEL_BASE_URL}/${DEFAULT_PIPER_VOICE}.tar.bz2`,
      runtimeURL: '',
      threads: DEFAULT_TTS_THREADS,
      playerBinary: '/usr/bin/afplay',
      tempDir: TEMP,
    })
  })

  it('lets the environment override root, voice, binary, urls, threads and player', () => {
    const settings = resolveLocalTtsSettings({
      DSH_PIXIES_TTS_HOME: '/cache',
      DSH_PIXIES_TTS_VOICE: 'vits-piper-en_US-lessac-medium',
      DSH_PIXIES_SHERPA_BIN: '/opt/sherpa/sherpa-onnx-offline-tts',
      DSH_PIXIES_TTS_MODEL_URL: 'https://example.com/voice.tar.bz2',
      DSH_PIXIES_TTS_RUNTIME_URL: 'https://example.com/runtime.tar.bz2',
      DSH_PIXIES_TTS_THREADS: '8',
      DSH_PIXIES_AFPLAY_BIN: '/usr/local/bin/afplay',
    }, USER_DATA, TEMP)
    expect(settings.root).toBe('/cache')
    expect(settings.modelDir).toBe(join('/cache', 'models', 'vits-piper-en_US-lessac-medium'))
    expect(settings.binary).toBe('/opt/sherpa/sherpa-onnx-offline-tts')
    expect(settings.modelURL).toBe('https://example.com/voice.tar.bz2')
    expect(settings.runtimeURL).toBe('https://example.com/runtime.tar.bz2')
    expect(settings.threads).toBe(8)
    expect(settings.playerBinary).toBe('/usr/local/bin/afplay')
  })

  it('treats empty overrides as absent', () => {
    const settings = resolveLocalTtsSettings({
      DSH_PIXIES_TTS_HOME: '', DSH_PIXIES_SHERPA_BIN: '', DSH_PIXIES_TTS_THREADS: '',
    }, USER_DATA, TEMP)
    expect(settings.root).toBe(join(USER_DATA, 'pixies-voice'))
    expect(settings.threads).toBe(DEFAULT_TTS_THREADS)
  })

  it('fails loudly on a malformed thread count', () => {
    for (const value of ['0', '-1', 'many', '2.5', '65']) {
      expect(() => resolveLocalTtsSettings({ DSH_PIXIES_TTS_THREADS: value }, USER_DATA, TEMP))
        .toThrow(/DSH_PIXIES_TTS_THREADS/u)
    }
  })
})
