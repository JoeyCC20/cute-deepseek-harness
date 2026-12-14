/** Front/back model choices: wire narrowing and the store over the shell bridge. */
import { describe, expect, it } from 'vitest'
import { createPixiesModelChoices, readModelChoices } from '../src/client/model-choices.ts'

describe('readModelChoices', () => {
  it('keeps one usable choice per role', () => {
    expect(readModelChoices({
      front: { provider: 'p', model: 'm', reasoningEffort: 'off' },
      back: { provider: 'q', model: 'n' },
    })).toEqual({
      front: { provider: 'p', model: 'm', reasoningEffort: 'off' },
      back: { provider: 'q', model: 'n' },
    })
  })

  it('reads an absent, hostile or incomplete role as following the default', () => {
    for (const value of [undefined, null, 3, [], 'x', {}]) {
      expect(readModelChoices(value)).toEqual({ front: null, back: null })
    }
    for (const role of [null, 7, {}, { provider: '', model: 'm' }, { provider: 'p', model: '' }]) {
      expect(readModelChoices({ front: role, back: role })).toEqual({ front: null, back: null })
    }
  })

  it('drops a blank reasoning effort', () => {
    expect(readModelChoices({ front: { provider: 'p', model: 'm', reasoningEffort: '' }, back: null }))
      .toEqual({ front: { provider: 'p', model: 'm' }, back: null })
  })
})

describe('createPixiesModelChoices', () => {
  it('loads, publishes and persists one role at a time', async () => {
    const written: unknown[] = []
    let listener: ((value: unknown) => void) | undefined
    const store = createPixiesModelChoices({
      getModelSettings: async () => ({ front: { provider: 'p', model: 'm' }, back: null }),
      setModelSettings: async (value) => {
        written.push(value)
        return value
      },
      onModelSettings: (callback) => { listener = callback; return () => { listener = undefined } },
    })
    const seen: number[] = []
    store.subscribe(() => { seen.push(1) })

    await store.load()
    expect(store.getSnapshot()).toEqual({ front: { provider: 'p', model: 'm' }, back: null })

    await expect(store.save('back', { provider: 'q', model: 'n', reasoningEffort: 'off' })).resolves.toBe(true)
    expect(written).toEqual([{ front: { provider: 'p', model: 'm' }, back: { provider: 'q', model: 'n', reasoningEffort: 'off' } }])
    expect(store.getSnapshot().back).toEqual({ provider: 'q', model: 'n', reasoningEffort: 'off' })

    listener?.({ front: null, back: { provider: 'q', model: 'n' } })
    expect(store.getSnapshot()).toEqual({ front: null, back: { provider: 'q', model: 'n' } })
    expect(seen.length).toBe(3)

    store.dispose()
    listener?.({ front: { provider: 'z', model: 'z' }, back: null })
    expect(store.getSnapshot().front).toBeNull()
  })

  it('keeps the defaults when the shell has no channel or rejects a write', async () => {
    const bare = createPixiesModelChoices({})
    await bare.load()
    await expect(bare.save('front', { provider: 'p', model: 'm' })).resolves.toBe(false)
    expect(bare.getSnapshot()).toEqual({ front: null, back: null })
    bare.dispose()

    const failing = createPixiesModelChoices({
      getModelSettings: async () => { throw new Error('ipc down') },
      setModelSettings: async () => { throw new Error('read-only') },
    })
    await failing.load()
    await expect(failing.save('front', { provider: 'p', model: 'm' })).resolves.toBe(false)
    expect(failing.getSnapshot()).toEqual({ front: null, back: null })
  })
})
