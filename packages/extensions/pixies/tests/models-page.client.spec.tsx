/**
 * @vitest-environment jsdom
 *
 * Model-settings page: both roles render their persisted choice, apply a new
 * one (front through the Host store, back only persisted) and follow the
 * deployment default when asked.
 */
import { act, fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { defaultPixiesMessages } from '../src/client/locale.ts'
import { createPixiesModelChoices, type PixiesModelChoices } from '../src/client/model-choices.ts'
import { modelCredentialRef, type PixiesModelSettings, type PixiesModelState } from '../src/client/models.ts'
import { mountPixiesModels } from '../src/client/models-page.tsx'

const state: PixiesModelState = {
  current: { provider: 'deepseek-official', model: 'deepseek-flash' },
  groups: [{
    id: 'deepseek-official', name: 'DeepSeek',
    models: [{
      id: 'deepseek-flash', name: 'Flash',
      efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
      defaultEffort: 'high',
    }],
  }],
  failures: [],
  status: 'ready',
  error: null,
  credential: {
    ref: modelCredentialRef('deepseek-official', 'deepseek-flash'),
    configured: true, writable: true, saving: false, error: null,
  },
  providers: [{ id: 'deepseek-official', name: 'DeepSeek', registered: true }],
  enabling: null,
  probe: { status: 'idle', message: null },
  custom: { probing: false, saving: false, message: null, discovered: [] },
}

function harness(initial: PixiesModelChoices = { front: null, back: null }) {
  const selected: unknown[] = []
  const inspected: string[] = []
  const settings: PixiesModelSettings = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    load: async () => {},
    select: async (selection) => { selected.push(selection) },
    enableProvider: async () => null,
    saveCredential: async () => true,
    inspectCredential: (provider, model) => { inspected.push(`${provider}/${model}`) },
    testConnection: async () => {},
    discoverCustomProvider: async () => {},
    saveCustomProvider: async () => null,
    refreshCredential: () => {},
    dispose: () => {},
  }
  const written: unknown[] = []
  const choices = createPixiesModelChoices({
    getModelSettings: async () => initial,
    setModelSettings: async (value) => { written.push(value); return value },
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  let disposer: (() => void) | undefined
  act(() => { disposer = mountPixiesModels(container, settings, choices, defaultPixiesMessages) })
  const query = (testid: string): HTMLElement =>
    container.querySelector(`[data-testid="${testid}"]`) as HTMLElement
  return {
    container, query, selected, inspected, written, choices,
    dispose: () => { act(() => { disposer?.() }); container.remove() },
  }
}

describe('PixiesModelsPage', () => {
  it('shows each role\'s persisted choice and follows the default otherwise', async () => {
    const h = harness({ front: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' }, back: null })
    await act(async () => { await Promise.resolve() })

    expect(h.query('pixies-role-front-current').textContent)
      .toBe('deepseek-official / deepseek-flash · off')
    expect(h.query('pixies-role-back-current').textContent).toBe(defaultPixiesMessages.followDefault)
    h.dispose()
  })

  it('keeps the selectors usable while a role follows the default, and picking one takes over', async () => {
    const h = harness()
    await act(async () => { await Promise.resolve() })

    // A fresh install has no persisted choice, and the selectors must still be
    // there — hiding them left nothing to choose.
    expect((h.query('pixies-role-back-follow') as HTMLInputElement).checked).toBe(true)
    expect(h.query('pixies-role-back-provider')).not.toBeNull()
    expect(h.query('pixies-role-back-model')).not.toBeNull()
    expect(h.query('pixies-role-back-effort')).not.toBeNull()

    await act(async () => { fireEvent.change(h.query('pixies-role-back-effort'), { target: { value: 'off' } }) })
    expect((h.query('pixies-role-back-follow') as HTMLInputElement).checked).toBe(false)

    await act(async () => { fireEvent.click(h.query('pixies-role-back-apply')) })
    expect(h.written.at(-1)).toEqual({
      front: null,
      back: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' },
    })
    h.dispose()
  })

  it('pins the front line to no thinking and offers no selector for it', async () => {
    const h = harness()
    await act(async () => { await Promise.resolve() })

    expect(h.query('pixies-role-front-effort')).toBeNull()
    expect(h.query('pixies-role-front-thinking').textContent).toBe(defaultPixiesMessages.frontThinkingOff)

    await act(async () => { fireEvent.click(h.query('pixies-role-front-follow')) })
    await act(async () => { fireEvent.click(h.query('pixies-role-front-apply')) })

    expect(h.selected).toEqual([
      { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' },
    ])
    h.dispose()
  })

  it('applies the front role through the Host store and persists both roles', async () => {
    const h = harness()
    await act(async () => { await Promise.resolve() })

    // Both roles start on the deployment default; touching a card takes over.
    await act(async () => { fireEvent.click(h.query('pixies-role-front-follow')) })
    await act(async () => { fireEvent.click(h.query('pixies-role-back-follow')) })
    await act(async () => { fireEvent.change(h.query('pixies-role-back-effort'), { target: { value: 'high' } }) })
    await act(async () => { fireEvent.click(h.query('pixies-role-front-apply')) })
    expect(h.selected).toEqual([{ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' }])
    expect(h.written.at(-1)).toEqual({
      front: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' },
      back: null,
    })

    await act(async () => { fireEvent.click(h.query('pixies-role-back-apply')) })
    // The background role never touches the front session's selection.
    expect(h.selected).toHaveLength(1)
    expect(h.written.at(-1)).toEqual({
      front: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' },
      back: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
    })
    h.dispose()
  })

  it('persists "follow the deployment default" for a role', async () => {
    const h = harness({ front: { provider: 'deepseek-official', model: 'deepseek-flash' }, back: null })
    await act(async () => { await Promise.resolve() })

    await act(async () => { fireEvent.click(h.query('pixies-role-front-follow')) })
    await act(async () => { fireEvent.click(h.query('pixies-role-front-apply')) })

    expect(h.written.at(-1)).toEqual({ front: null, back: null })
    expect(h.selected).toEqual([])
    h.dispose()
  })

  it('inspects the key of the model the active role shows', async () => {
    const h = harness({ front: { provider: 'deepseek-official', model: 'deepseek-flash' }, back: null })
    await act(async () => { await Promise.resolve() })

    expect(h.inspected).toContain('deepseek-official/deepseek-flash')
    h.dispose()
  })
})
