/**
 * What one press of a voice-command shortcut does. Full duplex latches the
 * recognizer: one press turns listening on and it stays on across utterances,
 * and the next press turns it off. The half-duplex round keeps its existing
 * press-to-start / press-to-deliver semantics.
 * @module @deepseek-ai/dsh-pixies-app/voice/listening-latch
 */

/** The effect one shortcut press has on the recognizer. */
export type VoiceShortcutAction = 'latch-on' | 'latch-off' | 'round'

/**
 * Resolve one press of a voice-command shortcut.
 * @param orchestrated - whether the full-duplex orchestrator owns utterances.
 * @param listening - whether a recognizer child is currently alive.
 * @returns the action to apply.
 */
export function voiceShortcutAction(orchestrated: boolean, listening: boolean): VoiceShortcutAction {
  if (!orchestrated) return 'round'
  return listening ? 'latch-off' : 'latch-on'
}
