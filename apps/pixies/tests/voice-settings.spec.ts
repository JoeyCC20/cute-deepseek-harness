/** Full-duplex preference parsing and the launch-time override policy. */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VOICE_SETTINGS,
  parseVoiceSettings,
  resolveVoiceOrchestrator,
  voiceSettingsView,
} from '../src/voice-settings.ts'

describe('parseVoiceSettings', () => {
  it('keeps the half-duplex round as the default', () => {
    expect(DEFAULT_VOICE_SETTINGS).toEqual({ enabled: false })
    for (const value of [undefined, null, [], 'on', 1]) {
      expect(parseVoiceSettings(value)).toEqual(DEFAULT_VOICE_SETTINGS)
    }
    expect(parseVoiceSettings({})).toEqual(DEFAULT_VOICE_SETTINGS)
  })

  it('accepts only a boolean switch and ignores every other field', () => {
    expect(parseVoiceSettings({ enabled: true })).toEqual({ enabled: true })
    expect(parseVoiceSettings({ enabled: false, active: true, overridden: true }))
      .toEqual({ enabled: false })
    expect(parseVoiceSettings({ enabled: 'yes' })).toEqual(DEFAULT_VOICE_SETTINGS)
  })
})

describe('resolveVoiceOrchestrator', () => {
  it('uses the persisted preference when the env var is absent or unrecognised', () => {
    expect(resolveVoiceOrchestrator({ enabled: false }, undefined)).toBe(false)
    expect(resolveVoiceOrchestrator({ enabled: true }, undefined)).toBe(true)
    expect(resolveVoiceOrchestrator({ enabled: true }, 'yes')).toBe(true)
    expect(resolveVoiceOrchestrator({ enabled: false }, '')).toBe(false)
  })

  it('lets an explicit env var force the mode in both directions', () => {
    expect(resolveVoiceOrchestrator({ enabled: false }, '1')).toBe(true)
    expect(resolveVoiceOrchestrator({ enabled: true }, '0')).toBe(false)
  })
})

describe('voiceSettingsView', () => {
  it('reports the preference, the active mode and whether env won', () => {
    expect(voiceSettingsView({ enabled: true }, undefined))
      .toEqual({ enabled: true, active: true, overridden: false })
    expect(voiceSettingsView({ enabled: false }, '1'))
      .toEqual({ enabled: false, active: true, overridden: true })
    expect(voiceSettingsView({ enabled: true }, '0'))
      .toEqual({ enabled: true, active: false, overridden: true })
  })
})
