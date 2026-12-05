/** Voice shortcut resolution: full-duplex latch versus the half-duplex round. */
import { describe, expect, it } from 'vitest'
import { voiceShortcutAction } from '../src/voice/listening-latch.ts'

describe('voiceShortcutAction', () => {
  it('keeps the half-duplex round regardless of whether a recognizer is alive', () => {
    expect(voiceShortcutAction(false, false)).toBe('round')
    expect(voiceShortcutAction(false, true)).toBe('round')
  })

  it('latches listening on when full duplex has no recognizer', () => {
    expect(voiceShortcutAction(true, false)).toBe('latch-on')
  })

  it('turns the latch off when full duplex is already listening', () => {
    expect(voiceShortcutAction(true, true)).toBe('latch-off')
  })
})
