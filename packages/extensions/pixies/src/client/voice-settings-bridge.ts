/**
 * Renderer-side face of the full-duplex voice preference bridge. The main
 * process owns the settings file and the launch-time mode; this module only
 * narrows wire payloads and checks that the three methods are present.
 * @module @deepseek-ai/dsh-pixies/client/voice-settings-bridge
 */

/** Settings snapshot as returned by the main process. */
export interface PixiesVoiceSettingsView {
  /** Persisted preference for the next launch. */
  readonly enabled: boolean
  /** Mode actually running in this process. */
  readonly active: boolean
  /** Whether an explicit environment override currently wins. */
  readonly overridden: boolean
}

/** Structural face of `window.dshPixies` methods the voice section needs. */
export interface PixiesVoiceSettingsBridge {
  /** Read the persisted preference and active mode. */
  readonly getVoiceSettings: () => Promise<unknown>
  /** Persist a preference and receive the validated snapshot. */
  readonly setVoiceSettings: (value: unknown) => Promise<unknown>
  /** Observe preference changes made in another window. */
  readonly onVoiceSettings: (listener: (settings: unknown) => void) => () => void
}

/**
 * Narrow one IPC settings payload. The main process owns defaults, so an
 * unexpected shape yields `undefined` rather than a guessed value.
 * @param value - IPC result.
 * @returns the snapshot, or undefined when the shape is not a settings object.
 */
export function readVoiceSettings(value: unknown): PixiesVoiceSettingsView | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.enabled !== 'boolean'
    || typeof record.active !== 'boolean'
    || typeof record.overridden !== 'boolean') return undefined
  return {
    enabled: record.enabled,
    active: record.active,
    overridden: record.overridden,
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
