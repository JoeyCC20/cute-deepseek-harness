/** Voice settings wire guards and bridge resolution. */
import { describe, expect, it } from 'vitest'
import {
  readVoiceSettings,
  resolvePixiesVoiceSettingsBridge,
} from '../src/client/voice-settings-bridge.ts'

describe('readVoiceSettings', () => {
  it('accepts one complete snapshot', () => {
    expect(readVoiceSettings({ enabled: true, active: false, overridden: true }))
      .toEqual({ enabled: true, active: false, overridden: true })
  })

  it('rejects partial, hostile and non-object payloads', () => {
    for (const value of [
      undefined, null, 3, [], {}, { enabled: true },
      { enabled: 'yes', active: true, overridden: false },
      { enabled: true, active: 1, overridden: false },
      { enabled: true, active: false, overridden: 0 },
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
