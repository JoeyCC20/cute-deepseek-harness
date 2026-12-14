/**
 * Persisted voice preferences for the Pixies Electron shell: the full-duplex
 * orchestrator and the spoken-reply tier. Both take effect at launch; an
 * explicit environment variable wins so development runs and emergency
 * rollbacks do not need a settings file edit.
 * @module @deepseek-ai/dsh-pixies-app/voice-settings
 */
import { TTS_TIERS, type PixiesTtsTier } from './voice/tts-controller.ts'

/** Persisted preferences owned by the Electron shell. */
export interface PixiesVoiceSettings {
  /** Whether the full-duplex orchestrator replaces the half-duplex round. */
  readonly enabled: boolean
  /** Spoken-reply tier for the next launch. */
  readonly tts: PixiesTtsTier
}

/** File name inside Electron's `userData` directory. */
export const VOICE_SETTINGS_FILE = 'pixies-voice.json'

/** Default: keep the existing half-duplex round and the system voice. */
export const DEFAULT_VOICE_SETTINGS: PixiesVoiceSettings = Object.freeze({ enabled: false, tts: 'system' })

function tierOf(value: unknown): PixiesTtsTier | undefined {
  if (typeof value !== 'string') return undefined
  return TTS_TIERS.find(candidate => candidate === value)
}

/**
 * Parse one settings file or IPC payload. Hostile shapes fall back to the
 * default field by field, so a corrupt file never enables a new pipeline.
 * @param value - decoded JSON or an IPC argument.
 * @returns the validated preferences.
 */
export function parseVoiceSettings(value: unknown): PixiesVoiceSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_VOICE_SETTINGS
  const record = value as Record<string, unknown>
  const enabled = record.enabled
  return {
    enabled: typeof enabled === 'boolean' ? enabled : DEFAULT_VOICE_SETTINGS.enabled,
    tts: tierOf(record.tts) ?? DEFAULT_VOICE_SETTINGS.tts,
  }
}

/**
 * Resolve the launch-time orchestration mode. `1` forces the orchestrator on,
 * `0` forces it off; every other value leaves the persisted setting in charge.
 * @param settings - validated persisted preferences.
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
 * Resolve the launch-time spoken-reply tier. A recognised `DSH_PIXIES_TTS`
 * value wins in both directions; anything else leaves the preference in charge.
 * @param settings - validated persisted preferences.
 * @param env - value of `DSH_PIXIES_TTS`, if present.
 * @returns the tier this launch speaks through.
 */
export function resolveTtsTier(settings: PixiesVoiceSettings, env: string | undefined): PixiesTtsTier {
  return tierOf(env) ?? settings.tts
}

/** Snapshot for the settings window: the preferences and the running modes. */
export interface PixiesVoiceSettingsView extends PixiesVoiceSettings {
  /** Orchestrator mode actually running in this process. */
  readonly active: boolean
  /** Whether an explicit environment override currently wins. */
  readonly overridden: boolean
  /** Spoken-reply tier actually running in this process. */
  readonly ttsActive: PixiesTtsTier
  /** Whether an explicit environment override currently wins the tier. */
  readonly ttsOverridden: boolean
  /** Why the selected tier could not be used in this process, if it could not. */
  readonly ttsNotice?: string
}

/**
 * Build the snapshot the settings window renders. Both modes are launch-time
 * decisions, so persisting a new preference does not change them.
 * @param settings - validated persisted preferences.
 * @param orchestratorEnv - value of `DSH_PIXIES_VOICE_ORCHESTRATOR`, if present.
 * @param ttsEnv - value of `DSH_PIXIES_TTS`, if present.
 * @param notice - why the selected tier fell back, if it did.
 * @returns the preferences, the active modes and both override flags.
 */
export function voiceSettingsView(
  settings: PixiesVoiceSettings,
  orchestratorEnv: string | undefined,
  ttsEnv: string | undefined,
  notice?: string,
): PixiesVoiceSettingsView {
  return {
    enabled: settings.enabled,
    tts: settings.tts,
    active: resolveVoiceOrchestrator(settings, orchestratorEnv),
    overridden: orchestratorEnv === '1' || orchestratorEnv === '0',
    ttsActive: resolveTtsTier(settings, ttsEnv),
    ttsOverridden: tierOf(ttsEnv) !== undefined,
    ...notice !== undefined && notice !== '' ? { ttsNotice: notice } : {},
  }
}
