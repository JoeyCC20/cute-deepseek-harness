/**
 * Standalone Pixies settings window: result-panel and voice preferences, plus
 * the entry point to the separate model-settings page. Model choices (front line
 * and background) live on their own page so these preferences stay uncluttered.
 * @module @deepseek-ai/dsh-pixies/client/settings
 */

import {
  createElement, useEffect, useState,
  type ChangeEvent, type CSSProperties, type ReactElement,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  resolvePixiesMessages, type PixiesPanelMessages, type PixiesResolvedMessages,
} from './locale.ts'
import {
  readPanelSettings, resolvePixiesPanelBridge, type PixiesPanelSettingsView,
} from './panel-bridge.ts'
import {
  readVoiceSettings, resolvePixiesVoiceSettingsBridge,
  type PixiesTtsTier, type PixiesVoiceSettingsView,
} from './voice-settings-bridge.ts'

/** The shell style makes the document transparent; the settings window paints its own surface. */
const PAGE_STYLE = 'position:fixed;inset:0;width:100vw;height:100vh;overflow:auto;background:#f7f8fa;color:#1f2329;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;font-size:14px;line-height:1.5'

const PAGE: CSSProperties = { boxSizing: 'border-box', minHeight: '100%', padding: '28px 20px 40px' }
const CARD: CSSProperties = {
  maxWidth: 720, margin: '0 auto', padding: 24, background: '#fff',
  borderRadius: 12, boxShadow: '0 1px 3px rgba(16,24,40,.08)', boxSizing: 'border-box',
}
const TITLE: CSSProperties = { fontSize: 20, fontWeight: 600, marginBottom: 4 }
const SUBTITLE: CSSProperties = { fontSize: 12, color: '#667085', marginBottom: 24 }
const SECTION: CSSProperties = { fontSize: 13, fontWeight: 600, margin: '20px 0 8px' }
const ROW: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }
const LABEL: CSSProperties = { width: 92, flexShrink: 0, fontSize: 13, color: '#475467' }
const INPUT: CSSProperties = {
  flex: 1, minWidth: 0, padding: '8px 10px', border: '1px solid #d0d5dd', borderRadius: 8,
  background: '#fff', color: '#1f2329', fontSize: 14, fontFamily: 'inherit',
}
const BUTTON: CSSProperties = {
  padding: '8px 16px', border: 'none', borderRadius: 8, background: '#2563eb',
  color: '#fff', fontSize: 14, cursor: 'pointer', flexShrink: 0,
}
const NOTE: CSSProperties = { fontSize: 12, color: '#667085', margin: '4px 0 0 100px' }
const ACTIONS: CSSProperties = { ...ROW, margin: '20px 0 0 100px' }

/** Auto-hide presets, in milliseconds. */
const PANEL_HIDE_PRESETS: readonly number[] = [5000, 10_000, 30_000]

/** Preferences for the standalone result panel, owned by the Electron shell. */
function PixiesPanelSettingsSection(props: { readonly copy: PixiesResolvedMessages }): ReactElement {
  const [view, setView] = useState<PixiesPanelSettingsView>({ enabled: true, autoHideMs: 10_000 })
  useEffect(() => {
    const bridge = resolvePixiesPanelBridge()
    if (bridge === undefined) return undefined
    let active = true
    void bridge.getPanelSettings().then((value) => {
      const next = readPanelSettings(value)
      if (active && next !== undefined) setView(next)
    }).catch((_settingsUnavailable: unknown) => {
      // The main process owns defaults; an unavailable IPC leaves them in place.
    })
    const off = bridge.onPanelSettings((value) => {
      const next = readPanelSettings(value)
      if (next !== undefined) setView(next)
    })
    return () => { active = false; off() }
  }, [])

  const update = (next: PixiesPanelSettingsView): void => {
    setView(next)
    const bridge = resolvePixiesPanelBridge()
    if (bridge === undefined) return
    void bridge.setPanelSettings(next).catch((_settingsRejected: unknown) => {
      // A read-only settings file leaves the last validated snapshot in effect.
    })
  }
  const hideValue = view.autoHideMs === null ? 'never' : String(view.autoHideMs)
  const custom = view.autoHideMs !== null && !PANEL_HIDE_PRESETS.includes(view.autoHideMs)

  return createElement('div', null,
    createElement('div', { style: SECTION }, props.copy.panelSection),
    createElement('div', { style: ROW },
      createElement('label', {
        style: LABEL, htmlFor: 'pixies-panel-enabled',
      }, props.copy.panelEnable),
      createElement('input', {
        id: 'pixies-panel-enabled', type: 'checkbox',
        'data-testid': 'pixies-panel-enabled', checked: view.enabled,
        onChange: (event: ChangeEvent<HTMLInputElement>) => {
          update({ ...view, enabled: event.currentTarget.checked })
        },
      })),
    createElement('div', { style: ROW },
      createElement('label', {
        style: LABEL, htmlFor: 'pixies-panel-auto-hide',
      }, props.copy.panelAutoHide),
      createElement('select', {
        id: 'pixies-panel-auto-hide', style: INPUT,
        'data-testid': 'pixies-panel-auto-hide', value: hideValue,
        onChange: (event: ChangeEvent<HTMLSelectElement>) => {
          const value = event.currentTarget.value
          update({ ...view, autoHideMs: value === 'never' ? null : Number(value) })
        },
      },
      ...PANEL_HIDE_PRESETS.map(ms => createElement('option', {
        key: ms, value: String(ms),
      }, `${String(ms / 1000)}${props.copy.panelSeconds}`)),
      ...custom
        ? [createElement('option', { key: 'custom', value: hideValue },
          `${String(Number(hideValue) / 1000)}${props.copy.panelSeconds}`)]
        : [],
      createElement('option', { key: 'never', value: 'never' }, props.copy.panelHideNever))),
    createElement('div', { style: NOTE }, props.copy.panelHint),
  )
}

/** Full-duplex and spoken-reply preferences, owned by the Electron shell; restart to apply. */
function PixiesVoiceSettingsSection(props: { readonly copy: PixiesResolvedMessages }): ReactElement {
  const [view, setView] = useState<PixiesVoiceSettingsView>({
    enabled: false, active: false, overridden: false,
    tts: 'system', ttsActive: 'system', ttsOverridden: false,
  })
  useEffect(() => {
    const bridge = resolvePixiesVoiceSettingsBridge()
    if (bridge === undefined) return undefined
    let active = true
    void bridge.getVoiceSettings().then((value) => {
      const next = readVoiceSettings(value)
      if (active && next !== undefined) setView(next)
    }).catch((_settingsUnavailable: unknown) => {
      // The main process owns defaults; an unavailable IPC leaves them in place.
    })
    const off = bridge.onVoiceSettings((value) => {
      const next = readVoiceSettings(value)
      if (next !== undefined) setView(next)
    })
    return () => { active = false; off() }
  }, [])

  const update = (patch: { readonly enabled?: boolean; readonly tts?: PixiesTtsTier }): void => {
    const next = { ...view, ...patch }
    setView(next)
    const bridge = resolvePixiesVoiceSettingsBridge()
    if (bridge === undefined) return
    // Both fields travel together: the shell validates field by field, so a
    // partial payload would silently reset the other preference.
    void bridge.setVoiceSettings({ enabled: next.enabled, tts: next.tts }).then((value) => {
      const validated = readVoiceSettings(value)
      if (validated !== undefined) setView(validated)
    }).catch((_settingsRejected: unknown) => {
      // A read-only settings file leaves the last validated snapshot in effect.
    })
  }

  return createElement('div', null,
    createElement('div', { style: SECTION }, props.copy.voiceSection),
    createElement('div', { style: ROW },
      createElement('label', {
        style: LABEL, htmlFor: 'pixies-voice-enabled',
      }, props.copy.voiceEnable),
      createElement('input', {
        id: 'pixies-voice-enabled', type: 'checkbox',
        'data-testid': 'pixies-voice-enabled', checked: view.enabled,
        onChange: (event: ChangeEvent<HTMLInputElement>) => {
          update({ enabled: event.currentTarget.checked })
        },
      })),
    createElement('div', {
      'data-testid': 'pixies-voice-active', style: NOTE,
    }, view.active ? props.copy.voiceActiveOn : props.copy.voiceActiveOff),
    createElement('div', { style: NOTE }, props.copy.voiceHint),
    view.overridden
      ? createElement('div', {
        'data-testid': 'pixies-voice-overridden', style: NOTE,
      }, props.copy.voiceOverridden)
      : null,
    createElement('div', { style: ROW },
      createElement('label', {
        style: LABEL, htmlFor: 'pixies-voice-tts',
      }, props.copy.voiceTtsLabel),
      createElement('select', {
        id: 'pixies-voice-tts', 'data-testid': 'pixies-voice-tts', value: view.tts,
        onChange: (event: ChangeEvent<HTMLSelectElement>) => {
          update({ tts: event.currentTarget.value === 'piper' ? 'piper' : 'system' })
        },
      },
      createElement('option', { value: 'system' }, props.copy.voiceTtsSystem),
      createElement('option', { value: 'piper' }, props.copy.voiceTtsPiper))),
    createElement('div', {
      'data-testid': 'pixies-voice-tts-active', style: NOTE,
    }, view.ttsActive === 'piper' ? props.copy.voiceTtsActivePiper : props.copy.voiceTtsActiveSystem),
    createElement('div', { style: NOTE }, props.copy.voiceTtsHint),
    view.ttsNotice !== undefined
      ? createElement('div', {
        'data-testid': 'pixies-voice-tts-notice', style: NOTE,
      }, `${props.copy.voiceNotice}: ${view.ttsNotice}`)
      : null,
    view.ttsOverridden
      ? createElement('div', {
        'data-testid': 'pixies-voice-tts-overridden', style: NOTE,
      }, props.copy.voiceTtsOverridden)
      : null,
  )
}

/** The settings page body: the models entry plus the panel and voice sections. */
export function PixiesSettingsPage(props: {
  readonly copy: PixiesResolvedMessages
  readonly onOpenModels: (() => void) | undefined
}): ReactElement {
  return createElement('div', { style: PAGE },
    createElement('div', { 'data-testid': 'pixies-settings-page', style: CARD },
      createElement('div', { style: TITLE }, props.copy.settings),
      createElement('div', { style: SUBTITLE }, props.copy.settingsHint),
      createElement('div', { style: SECTION }, props.copy.modelsTitle),
      createElement('div', { style: NOTE }, props.copy.modelsHint),
      props.onOpenModels === undefined
        ? null
        : createElement('div', { style: ACTIONS },
          createElement('button', {
            type: 'button', 'data-testid': 'pixies-open-models', style: BUTTON,
            onClick: () => { props.onOpenModels?.() },
          }, props.copy.modelsOpen)),
    ),
    createElement(PixiesPanelSettingsSection, { key: 'panel-settings', copy: props.copy }),
    createElement(PixiesVoiceSettingsSection, { key: 'voice-settings', copy: props.copy }),
  )
}

/**
 * Mount the settings-only face into the overlay of the standalone window.
 * @param container - the `[data-pixies-shell]` overlay of this window.
 * @param messages - optional locale overrides.
 * @param onOpenModels - opens the model-settings page; omitted on a shell without it.
 * @returns a disposer that unmounts the React root.
 */
export function mountPixiesSettings(
  container: HTMLElement,
  messages: PixiesPanelMessages = {},
  onOpenModels?: () => void,
): () => void {
  container.style.cssText = PAGE_STYLE
  const root: Root = createRoot(container)
  root.render(createElement(PixiesSettingsPage, {
    copy: resolvePixiesMessages(messages),
    onOpenModels,
  }))
  return () => { root.unmount() }
}
