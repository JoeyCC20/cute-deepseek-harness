/**
 * Front-line and background model choices, persisted by the Electron shell so
 * every window agrees on them. The Host owns one deployment default; these two
 * roles are the shell's own split, and each window applies a role to the
 * sessions it owns.
 * @module @deepseek-ai/dsh-pixies/client/model-choices
 */

/** One model route with an optional reasoning effort. */
export interface PixiesModelChoice {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Both roles; an absent side follows the Host's deployment default. */
export interface PixiesModelChoices {
  readonly front: PixiesModelChoice | null
  readonly back: PixiesModelChoice | null
}

/** The shell channels these choices travel on. */
export interface PixiesModelChoicesBridge {
  readonly getModelSettings?: () => Promise<unknown>
  readonly setModelSettings?: (value: unknown) => Promise<unknown>
  readonly onModelSettings?: (listener: (value: unknown) => void) => () => void
}

/** Observable choices; the caller owns the disposer. */
export interface PixiesModelChoicesStore {
  readonly getSnapshot: () => PixiesModelChoices
  readonly subscribe: (listener: () => void) => () => void
  /** Read the persisted choices once; a shell without the channel keeps defaults. */
  readonly load: () => Promise<void>
  /** Persist one role and return whether the shell accepted it. */
  readonly save: (role: 'front' | 'back', choice: PixiesModelChoice | null) => Promise<boolean>
  /** Stop publishing; late responses must not change the snapshot. */
  readonly dispose: () => void
}

const EMPTY: PixiesModelChoices = { front: null, back: null }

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
 * Narrow one wire payload into the two roles.
 * @param value - an untrusted IPC payload.
 * @returns the validated choices; unusable fields read as "follow the default".
 */
export function readModelChoices(value: unknown): PixiesModelChoices {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return EMPTY
  const record = value as Record<string, unknown>
  return { front: choiceOf(record.front), back: choiceOf(record.back) }
}

/**
 * Create the choices store over the shell bridge.
 * @param bridge - the preload channels; a page without them keeps the defaults.
 * @returns an observable store.
 */
export function createPixiesModelChoices(bridge: PixiesModelChoicesBridge): PixiesModelChoicesStore {
  let state: PixiesModelChoices = EMPTY
  let disposed = false
  const listeners = new Set<() => void>()
  const publish = (next: PixiesModelChoices): void => {
    if (disposed) return
    state = next
    for (const listener of [...listeners]) listener()
  }
  const off = bridge.onModelSettings?.((value) => { publish(readModelChoices(value)) })
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load: async () => {
      const read = bridge.getModelSettings
      if (read === undefined) return
      // An older shell cannot answer; both roles keep following the default.
      await read().then((value) => { publish(readModelChoices(value)) }).catch(() => {})
    },
    save: async (role, choice) => {
      if (bridge.setModelSettings === undefined) return false
      const next: PixiesModelChoices = { ...state, [role]: choice }
      try {
        publish(readModelChoices(await bridge.setModelSettings(next)))
        return true
      } catch {
        return false
      }
    },
    dispose: () => {
      disposed = true
      off?.()
      listeners.clear()
    },
  }
}
