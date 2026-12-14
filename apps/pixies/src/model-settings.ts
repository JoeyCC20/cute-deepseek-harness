/**
 * Persisted front-line and background model choices for the Pixies Electron
 * shell. The Host owns a single deployment default, so the shell keeps the two
 * roles apart: the renderer applies each choice to the sessions it owns.
 * @module @deepseek-ai/dsh-pixies-app/model-settings
 */

/** One model route with an optional reasoning effort. */
export interface PixiesModelChoice {
  /** Registered provider route. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
  /** Adapter-owned reasoning effort; absence follows the adapter default. */
  readonly reasoningEffort?: string
}

/** Persisted choices; an absent side follows the Host's deployment default. */
export interface PixiesModelSettings {
  /** The front line: quick answers and follow-ups. */
  readonly front: PixiesModelChoice | null
  /** Background task sessions. */
  readonly back: PixiesModelChoice | null
}

/** File name inside Electron's `userData` directory. */
export const MODEL_SETTINGS_FILE = 'pixies-models.json'

/** Default: both roles follow the deployment default. */
export const DEFAULT_MODEL_SETTINGS: PixiesModelSettings = Object.freeze({ front: null, back: null })

/** Narrow one persisted choice; anything unusable reads as "follow the default". */
function choiceOf(value: unknown): PixiesModelChoice | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const { provider, model, reasoningEffort } = record
  if (typeof provider !== 'string' || provider === '') return null
  if (typeof model !== 'string' || model === '') return null
  return typeof reasoningEffort === 'string' && reasoningEffort !== ''
    ? { provider, model, reasoningEffort }
    : { provider, model }
}

/**
 * Parse one settings file or IPC payload. A hostile shape falls back field by
 * field, so a corrupt file never pins a role to a route nobody configured.
 * @param value - decoded JSON or an IPC argument.
 * @returns the validated choices.
 */
export function parseModelSettings(value: unknown): PixiesModelSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_MODEL_SETTINGS
  const record = value as Record<string, unknown>
  return { front: choiceOf(record.front), back: choiceOf(record.back) }
}
