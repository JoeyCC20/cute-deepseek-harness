/** Voice preference parsing, the launch-time modes and their override policy. */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VOICE_SETTINGS,
  parseVoiceSettings,
  resolveTtsTier,
  resolveVoiceOrchestrator,
  voiceSettingsView,
} from '../src/voice-settings.ts'

describe('parseVoiceSettings', () => {
  it('keeps the half-duplex round and the system voice as defaults', () => {
    expect(DEFAULT_VOICE_SETTINGS).toEqual({ enabled: false, tts: 'system' })
    for (const value of [undefined, null, [], 'on', 1]) {
      expect(parseVoiceSettings(value)).toEqual(DEFAULT_VOICE_SETTINGS)
    }
    expect(parseVoiceSettings({})).toEqual(DEFAULT_VOICE_SETTINGS)
  })

  it('accepts only a boolean switch and a known tier, field by field', () => {
    expect(parseVoiceSettings({ enabled: true, tts: 'piper' })).toEqual({ enabled: true, tts: 'piper' })
    expect(parseVoiceSettings({ enabled: false, active: true, overridden: true }))
      .toEqual({ enabled: false, tts: 'system' })
    expect(parseVoiceSettings({ enabled: 'yes', tts: 'piper' })).toEqual({ enabled: false, tts: 'piper' })
    expect(parseVoiceSettings({ enabled: true, tts: 'kokoro' })).toEqual({ enabled: true, tts: 'system' })
    expect(parseVoiceSettings({ enabled: true, tts: 7 })).toEqual({ enabled: true, tts: 'system' })
  })
})

describe('resolveVoiceOrchestrator', () => {
  it('uses the persisted preference when the env var is absent or unrecognised', () => {
    expect(resolveVoiceOrchestrator({ enabled: false, tts: 'system' }, undefined)).toBe(false)
    expect(resolveVoiceOrchestrator({ enabled: true, tts: 'system' }, undefined)).toBe(true)
    expect(resolveVoiceOrchestrator({ enabled: true, tts: 'system' }, 'yes')).toBe(true)
    expect(resolveVoiceOrchestrator({ enabled: false, tts: 'system' }, '')).toBe(false)
  })

  it('lets an explicit env var force the mode in both directions', () => {
    expect(resolveVoiceOrchestrator({ enabled: false, tts: 'system' }, '1')).toBe(true)
    expect(resolveVoiceOrchestrator({ enabled: true, tts: 'system' }, '0')).toBe(false)
  })
})

describe('resolveTtsTier', () => {
  it('uses the persisted tier unless a recognised env value wins', () => {
    expect(resolveTtsTier({ enabled: false, tts: 'piper' }, undefined)).toBe('piper')
    expect(resolveTtsTier({ enabled: false, tts: 'piper' }, 'system')).toBe('system')
    expect(resolveTtsTier({ enabled: false, tts: 'system' }, 'piper')).toBe('piper')
    expect(resolveTtsTier({ enabled: false, tts: 'piper' }, 'kokoro')).toBe('piper')
    expect(resolveTtsTier({ enabled: false, tts: 'piper' }, '')).toBe('piper')
  })
})

describe('voiceSettingsView', () => {
  it('reports both preferences, both active modes and both override flags', () => {
    expect(voiceSettingsView({ enabled: true, tts: 'piper' }, undefined, undefined))
      .toEqual({
        enabled: true, tts: 'piper', active: true, overridden: false,
        ttsActive: 'piper', ttsOverridden: false,
      })
    expect(voiceSettingsView({ enabled: false, tts: 'system' }, '1', 'piper'))
      .toEqual({
        enabled: false, tts: 'system', active: true, overridden: true,
        ttsActive: 'piper', ttsOverridden: true,
      })
    expect(voiceSettingsView({ enabled: true, tts: 'piper' }, '0', 'kokoro'))
      .toEqual({
        enabled: true, tts: 'piper', active: false, overridden: true,
        ttsActive: 'piper', ttsOverridden: false,
      })
  })

  it('carries a standing pipeline notice only when there is one', () => {
    expect(voiceSettingsView({ enabled: true, tts: 'piper' }, undefined, undefined, 'runtime is missing'))
      .toEqual({
        enabled: true, tts: 'piper', active: true, overridden: false,
        ttsActive: 'piper', ttsOverridden: false, ttsNotice: 'runtime is missing',
      })
    expect(voiceSettingsView({ enabled: true, tts: 'piper' }, undefined, undefined, ''))
      .not.toHaveProperty('ttsNotice')
  })
})
