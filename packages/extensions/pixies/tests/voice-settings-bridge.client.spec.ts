/** Voice settings wire guards and bridge resolution. */
import { describe, expect, it } from 'vitest'
import {
  readVoiceSettings,
  resolvePixiesVoiceSettingsBridge,
} from '../src/client/voice-settings-bridge.ts'

describe('readVoiceSettings', () => {
  it('accepts one complete snapshot', () => {
    expect(readVoiceSettings({
      enabled: true, active: false, overridden: true,
      tts: 'piper', ttsActive: 'system', ttsOverridden: true,
    })).toEqual({
      enabled: true, active: false, overridden: true,
      tts: 'piper', ttsActive: 'system', ttsOverridden: true,
    })
  })

  it('keeps the system voice for a shell that predates the tier fields', () => {
    expect(readVoiceSettings({ enabled: false, active: false, overridden: false }))
      .toEqual({
        enabled: false, active: false, overridden: false,
        tts: 'system', ttsActive: 'system', ttsOverridden: false,
      })
    expect(readVoiceSettings({ enabled: false, active: false, overridden: false, tts: 'piper' }))
      .toEqual({
        enabled: false, active: false, overridden: false,
        tts: 'piper', ttsActive: 'piper', ttsOverridden: false,
      })
  })

  it('carries a standing pipeline notice only as a non-empty string', () => {
    const base = {
      enabled: true, active: true, overridden: false,
      tts: 'piper', ttsActive: 'piper', ttsOverridden: false,
    }
    expect(readVoiceSettings({ ...base, ttsNotice: 'runtime is missing' }))
      .toEqual({ ...base, ttsNotice: 'runtime is missing' })
    for (const notice of ['', 7, null]) {
      expect(readVoiceSettings({ ...base, ttsNotice: notice })).toEqual(base)
    }
  })

  it('rejects partial, hostile and non-object payloads', () => {
    for (const value of [
      undefined, null, 3, [], {}, { enabled: true },
      { enabled: 'yes', active: true, overridden: false },
      { enabled: true, active: 1, overridden: false },
      { enabled: true, active: false, overridden: 0 },
      { enabled: true, active: false, overridden: false, tts: 'kokoro' },
      { enabled: true, active: false, overridden: false, tts: 7 },
      { enabled: true, active: false, overridden: false, ttsActive: 'kokoro' },
      { enabled: true, active: false, overridden: false, ttsOverridden: 'yes' },
    ]) {
      expect(readVoiceSettings(value)).toBeUndefined()
    }
  })
})

describe('resolvePixiesVoiceSettingsBridge', () => {
  it('returns undefined outside the Electron shell', () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    delete globals.dshPixies
    expect(resolvePixiesVoiceSettingsBridge()).toBeUndefined()
    if (previous !== undefined) globals.dshPixies = previous
  })

  it('requires all three methods', () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    const bridge = {
      getVoiceSettings: async () => ({}),
      setVoiceSettings: async () => ({}),
      onVoiceSettings: () => () => {},
    }
    globals.dshPixies = bridge
    expect(resolvePixiesVoiceSettingsBridge()).toBe(bridge)
    globals.dshPixies = { getVoiceSettings: bridge.getVoiceSettings }
    expect(resolvePixiesVoiceSettingsBridge()).toBeUndefined()
    if (previous === undefined) delete globals.dshPixies
    else globals.dshPixies = previous
  })
})
