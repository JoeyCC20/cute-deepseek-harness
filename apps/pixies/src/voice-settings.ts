/**
 * Persisted full-duplex voice preferences for the Pixies Electron shell. The
 * preference takes effect at launch; an explicit environment variable wins so
 * development runs and emergency rollbacks do not need a settings file edit.
 * @module @deepseek-ai/dsh-pixies-app/voice-settings
 */

/** Persisted preference owned by the Electron shell. */
export interface PixiesVoiceSettings {
  /** Whether the full-duplex orchestrator replaces the half-duplex round. */
  readonly enabled: boolean
}

/** File name inside Electron's `userData` directory. */
export const VOICE_SETTINGS_FILE = 'pixies-voice.json'

/** Default: keep the existing half-duplex round. */
export const DEFAULT_VOICE_SETTINGS: PixiesVoiceSettings = Object.freeze({ enabled: false })

/**
 * Parse one settings file or IPC payload. Hostile shapes fall back to the
 * default field by field, so a corrupt file never enables a new pipeline.
 * @param value - decoded JSON or an IPC argument.
 * @returns the validated preference.
 */
export function parseVoiceSettings(value: unknown): PixiesVoiceSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_VOICE_SETTINGS
  const enabled = (value as Record<string, unknown>).enabled
  return { enabled: typeof enabled === 'boolean' ? enabled : DEFAULT_VOICE_SETTINGS.enabled }
}

/** Snapshot for the settings window: the preference and the running mode. */
export interface PixiesVoiceSettingsView extends PixiesVoiceSettings {
  /** Mode actually running in this process. */
  readonly active: boolean
  /** Whether an explicit environment override currently wins. */
  readonly overridden: boolean
}

/**
 * Resolve the launch-time orchestration mode. `1` forces the orchestrator on,
 * `0` forces it off; every other value leaves the persisted setting in charge.
 * @param settings - validated persisted preference.
 * @param env - value of `DSH_PIXIES_VOICE_ORCHESTRATOR`, if present.
 * @returns whether the full-duplex orchestrator runs.
 */
export function resolveVoiceOrchestrator(
  settings: PixiesVoiceSettings,
  env: string | undefined,
): boolean {
  if (env === '1') return true
  if (env === '0') return false
  return settings.enabled
}

/**
 * Build the snapshot the settings window renders. The active mode is a
 * launch-time decision, so persisting a new preference does not change it.
 * @param settings - validated persisted preference.
 * @param env - value of `DSH_PIXIES_VOICE_ORCHESTRATOR`, if present.
 * @returns the preference, active mode and override flag.
 */
export function voiceSettingsView(
  settings: PixiesVoiceSettings,
  env: string | undefined,
): PixiesVoiceSettingsView {
  return {
    enabled: settings.enabled,
    active: resolveVoiceOrchestrator(settings, env),
    overridden: env === '1' || env === '0',
  }
}
