/**
 * @vitest-environment jsdom
 *
 * Settings window: the full-duplex section reads and persists the Electron
 * shell preference, and reports when an environment override wins.
 */
import { act, fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { defaultPixiesMessages } from '../src/client/locale.ts'
import { modelCredentialRef, type PixiesModelSettings, type PixiesModelState } from '../src/client/models.ts'
import { mountPixiesSettings } from '../src/client/settings.tsx'

const state: PixiesModelState = {
  current: { provider: 'deepseek-official', model: 'deepseek-flash' },
  groups: [{
    id: 'deepseek-official', name: 'DeepSeek',
    models: [{ id: 'deepseek-flash', name: 'Flash' }],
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

function harness() {
  const settings: PixiesModelSettings = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    load: async () => {},
    select: async () => {},
    enableProvider: async () => null,
    saveCredential: async () => true,
    inspectCredential: () => {},
    testConnection: async () => {},
    discoverCustomProvider: async () => {},
    saveCustomProvider: async () => null,
    refreshCredential: () => {},
    dispose: () => {},
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  let disposer: (() => void) | undefined
  act(() => { disposer = mountPixiesSettings(container, settings, defaultPixiesMessages) })
  const query = (testid: string): HTMLElement =>
    container.querySelector(`[data-testid="${testid}"]`) as HTMLElement
  return {
    container,
    query,
    dispose: () => { act(() => { disposer?.() }); container.remove() },
  }
}

describe('PixiesSettingsPage full-duplex section', () => {
  it('stays inert when the shell predates the voice settings bridge', () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    delete globals.dshPixies
    try {
      const h = harness()
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(false)
      expect(h.query('pixies-voice-overridden')).toBeNull()
      h.dispose()
    } finally {
      if (previous !== undefined) globals.dshPixies = previous
    }
  })

  it('persists the preference and reports the active mode and env override', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    const written: unknown[] = []
    globals.dshPixies = {
      getVoiceSettings: async () => ({ enabled: false, active: false, overridden: true }),
      setVoiceSettings: async (value: unknown) => {
        written.push(value)
        return { enabled: true, active: false, overridden: true }
      },
      onVoiceSettings: () => () => {},
    }
    try {
      const h = harness()
      await act(async () => { await Promise.resolve() })
      const toggle = h.query('pixies-voice-enabled') as HTMLInputElement
      expect(toggle.checked).toBe(false)
      expect(h.query('pixies-voice-active').textContent).toBe(defaultPixiesMessages.voiceActiveOff)
      expect(h.query('pixies-voice-overridden').textContent).toBe(defaultPixiesMessages.voiceOverridden)
      await act(async () => { fireEvent.click(toggle) })
      expect(written).toEqual([{ enabled: true }])
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(true)
      h.dispose()
    } finally {
      if (previous === undefined) delete globals.dshPixies
      else globals.dshPixies = previous
    }
  })

  it('applies a snapshot broadcast by another window', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    let listener: ((value: unknown) => void) | undefined
    globals.dshPixies = {
      getVoiceSettings: async () => ({ enabled: false, active: false, overridden: false }),
      setVoiceSettings: async () => ({}),
      onVoiceSettings: (callback: (value: unknown) => void) => {
        listener = callback
        return () => { listener = undefined }
      },
    }
    try {
      const h = harness()
      await act(async () => { await Promise.resolve() })
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(false)
      act(() => { listener?.({ enabled: true, active: true, overridden: false }) })
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(true)
      expect(h.query('pixies-voice-active').textContent).toBe(defaultPixiesMessages.voiceActiveOn)
      h.dispose()
    } finally {
      if (previous === undefined) delete globals.dshPixies
      else globals.dshPixies = previous
    }
  })
})
