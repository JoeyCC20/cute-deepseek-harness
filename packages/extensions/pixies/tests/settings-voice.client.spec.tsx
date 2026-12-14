/**
 * @vitest-environment jsdom
 *
 * Settings window: the voice section reads and persists the Electron shell
 * preferences (full duplex and spoken-reply tier), and reports when an
 * environment override wins.
 */
import { act, fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { defaultPixiesMessages } from '../src/client/locale.ts'
import { mountPixiesSettings } from '../src/client/settings.tsx'

function harness() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  let disposer: (() => void) | undefined
  act(() => { disposer = mountPixiesSettings(container, defaultPixiesMessages) })
  const query = (testid: string): HTMLElement =>
    container.querySelector(`[data-testid="${testid}"]`) as HTMLElement
  return {
    container,
    query,
    dispose: () => { act(() => { disposer?.() }); container.remove() },
  }
}

describe('PixiesSettingsPage voice section', () => {
  it('stays inert when the shell predates the voice settings bridge', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    delete globals.dshPixies
    try {
      const h = harness()
      const toggle = h.query('pixies-voice-enabled') as HTMLInputElement
      expect(toggle.checked).toBe(false)
      expect(h.query('pixies-voice-overridden')).toBeNull()
      await act(async () => { fireEvent.click(toggle) })
      expect((h.query('pixies-voice-tts') as HTMLSelectElement).value).toBe('system')
      expect(h.query('pixies-voice-tts-active').textContent).toBe(defaultPixiesMessages.voiceTtsActiveSystem)
      expect(h.query('pixies-voice-tts-overridden')).toBeNull()
      h.dispose()
    } finally {
      if (previous !== undefined) globals.dshPixies = previous
    }
  })

  it('persists both preferences and reports the active modes and env overrides', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    const written: unknown[] = []
    globals.dshPixies = {
      getVoiceSettings: async () => ({
        enabled: false, active: false, overridden: true,
        tts: 'system', ttsActive: 'piper', ttsOverridden: true,
      }),
      setVoiceSettings: async (value: unknown) => {
        written.push(value)
        return {
          enabled: true, active: false, overridden: true,
          tts: 'piper', ttsActive: 'piper', ttsOverridden: true,
        }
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
      expect(h.query('pixies-voice-tts-active').textContent).toBe(defaultPixiesMessages.voiceTtsActivePiper)
      expect(h.query('pixies-voice-tts-overridden').textContent).toBe(defaultPixiesMessages.voiceTtsOverridden)
      expect(h.query('pixies-voice-tts-notice')).toBeNull()
      await act(async () => { fireEvent.click(toggle) })
      expect(written).toEqual([{ enabled: true, tts: 'system' }])
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(true)
      const tier = h.query('pixies-voice-tts') as HTMLSelectElement
      await act(async () => { fireEvent.change(tier, { target: { value: 'piper' } }) })
      expect(written).toEqual([{ enabled: true, tts: 'system' }, { enabled: true, tts: 'piper' }])
      expect((h.query('pixies-voice-tts') as HTMLSelectElement).value).toBe('piper')
      await act(async () => { fireEvent.change(tier, { target: { value: 'kokoro' } }) })
      expect(written.at(-1)).toEqual({ enabled: true, tts: 'system' })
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
      act(() => {
        listener?.({
          enabled: true, active: true, overridden: false,
          tts: 'piper', ttsActive: 'piper', ttsOverridden: false,
        })
      })
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(true)
      expect(h.query('pixies-voice-active').textContent).toBe(defaultPixiesMessages.voiceActiveOn)
      expect(h.query('pixies-voice-tts-active').textContent).toBe(defaultPixiesMessages.voiceTtsActivePiper)
      h.dispose()
    } finally {
      if (previous === undefined) delete globals.dshPixies
      else globals.dshPixies = previous
    }
  })

  it('shows a standing pipeline notice until the shell clears it', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    let listener: ((value: unknown) => void) | undefined
    const base = {
      enabled: true, active: true, overridden: false,
      tts: 'piper', ttsActive: 'piper', ttsOverridden: false,
    }
    globals.dshPixies = {
      getVoiceSettings: async () => ({ ...base, ttsNotice: 'runtime is missing' }),
      setVoiceSettings: async () => base,
      onVoiceSettings: (callback: (value: unknown) => void) => {
        listener = callback
        return () => { listener = undefined }
      },
    }
    try {
      const h = harness()
      await act(async () => { await Promise.resolve() })
      expect(h.query('pixies-voice-tts-notice').textContent)
        .toBe(`${defaultPixiesMessages.voiceNotice}: runtime is missing`)
      act(() => { listener?.(base) })
      expect(h.query('pixies-voice-tts-notice')).toBeNull()
      h.dispose()
    } finally {
      if (previous === undefined) delete globals.dshPixies
      else globals.dshPixies = previous
    }
  })

  it('ignores malformed payloads from the shell', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    let listener: ((value: unknown) => void) | undefined
    globals.dshPixies = {
      getVoiceSettings: async () => ({ enabled: 'yes' }),
      setVoiceSettings: async () => ({ enabled: 'nope' }),
      onVoiceSettings: (callback: (value: unknown) => void) => {
        listener = callback
        return () => { listener = undefined }
      },
    }
    try {
      const h = harness()
      await act(async () => { await Promise.resolve() })
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(false)
      act(() => { listener?.({ enabled: 'nope' }) })
      expect((h.query('pixies-voice-enabled') as HTMLInputElement).checked).toBe(false)
      const toggle = h.query('pixies-voice-enabled') as HTMLInputElement
      await act(async () => { fireEvent.click(toggle) })
      // The shell rejected the write and answered with an unusable snapshot, so
      // the optimistic value stays.
      expect(toggle.checked).toBe(true)
      h.dispose()
    } finally {
      if (previous === undefined) delete globals.dshPixies
      else globals.dshPixies = previous
    }
  })

  it('keeps the last snapshot when the shell cannot read or persist preferences', async () => {
    const globals = globalThis as Record<string, unknown>
    const previous = globals.dshPixies
    globals.dshPixies = {
      getVoiceSettings: async () => { throw new Error('ipc down') },
      setVoiceSettings: async () => { throw new Error('read-only file') },
      onVoiceSettings: () => () => {},
    }
    try {
      const h = harness()
      await act(async () => { await Promise.resolve() })
      const toggle = h.query('pixies-voice-enabled') as HTMLInputElement
      await act(async () => { fireEvent.click(toggle) })
      expect(toggle.checked).toBe(true)
      h.dispose()
    } finally {
      if (previous === undefined) delete globals.dshPixies
      else globals.dshPixies = previous
    }
  })
})
