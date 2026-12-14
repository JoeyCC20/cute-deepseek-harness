/**
 * Renderer-side face of the voice preference bridge. The main process owns the
 * settings file and both launch-time modes; this module only narrows wire
 * payloads and checks that the three methods are present.
 * @module @deepseek-ai/dsh-pixies/client/voice-settings-bridge
 */

/** Spoken-reply tiers the shell accepts. */
export const PIXIES_TTS_TIERS = ['system', 'piper'] as const

/** Id of a tier declared in {@link PIXIES_TTS_TIERS}. */
export type PixiesTtsTier = typeof PIXIES_TTS_TIERS[number]

/** Settings snapshot as returned by the main process. */
export interface PixiesVoiceSettingsView {
  /** Persisted full-duplex preference for the next launch. */
  readonly enabled: boolean
  /** Orchestrator mode actually running in this process. */
  readonly active: boolean
  /** Whether an explicit environment override currently wins. */
  readonly overridden: boolean
  /** Persisted spoken-reply tier for the next launch. */
  readonly tts: PixiesTtsTier
  /** Spoken-reply tier actually running in this process. */
  readonly ttsActive: PixiesTtsTier
  /** Whether an explicit environment override currently wins the tier. */
  readonly ttsOverridden: boolean
  /** Why the selected tier could not be used in this process, if it could not. */
  readonly ttsNotice?: string
}

/** Structural face of `window.dshPixies` methods the voice section needs. */
export interface PixiesVoiceSettingsBridge {
  /** Read the persisted preferences and active modes. */
  readonly getVoiceSettings: () => Promise<unknown>
  /** Persist preferences and receive the validated snapshot. */
  readonly setVoiceSettings: (value: unknown) => Promise<unknown>
  /** Observe preference changes made in another window. */
  readonly onVoiceSettings: (listener: (settings: unknown) => void) => () => void
}

function tierOf(value: unknown): PixiesTtsTier | undefined {
  if (typeof value !== 'string') return undefined
  return PIXIES_TTS_TIERS.find(candidate => candidate === value)
}

function booleanOf(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

/**
 * Narrow one IPC settings payload. The main process owns defaults, so an
 * unexpected shape yields `undefined` rather than a guessed value; a shell that
 * predates the tier fields keeps the system voice.
 * @param value - IPC result.
 * @returns the snapshot, or undefined when the shape is not a settings object.
 */
export function readVoiceSettings(value: unknown): PixiesVoiceSettingsView | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const enabled = booleanOf(record.enabled)
  const active = booleanOf(record.active)
  const overridden = booleanOf(record.overridden)
  if (enabled === undefined || active === undefined || overridden === undefined) return undefined
  const tts = record.tts === undefined ? 'system' : tierOf(record.tts)
  if (tts === undefined) return undefined
  const ttsActive = record.ttsActive === undefined ? tts : tierOf(record.ttsActive)
  if (ttsActive === undefined) return undefined
  const ttsOverridden = record.ttsOverridden === undefined ? false : booleanOf(record.ttsOverridden)
  if (ttsOverridden === undefined) return undefined
  const ttsNotice = typeof record.ttsNotice === 'string' && record.ttsNotice !== '' ? record.ttsNotice : undefined
  return {
    enabled, active, overridden, tts, ttsActive, ttsOverridden,
    ...ttsNotice !== undefined ? { ttsNotice } : {},
  }
}

/**
 * Read the voice settings bridge from the global scope when every method is
 * present. An older shell without these methods leaves the section inert.
 * @returns the bridge, or undefined outside the Pixies Electron shell.
 */
export function resolvePixiesVoiceSettingsBridge(): PixiesVoiceSettingsBridge | undefined {
  const candidate: unknown = (globalThis as Record<string, unknown>).dshPixies
  if (typeof candidate !== 'object' || candidate === null) return undefined
  const bridge = candidate as Record<string, unknown>
  if (typeof bridge.getVoiceSettings !== 'function'
    || typeof bridge.setVoiceSettings !== 'function'
    || typeof bridge.onVoiceSettings !== 'function') return undefined
  return candidate as PixiesVoiceSettingsBridge
}
