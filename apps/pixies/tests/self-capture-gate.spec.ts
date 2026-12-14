/** Playback-time self-capture gate: transcripts of our own voice are dropped. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_SELF_CAPTURE_COOLDOWN_MS, SelfCaptureGate } from '../src/voice/self-capture-gate.ts'

function harness(cooldownMs?: number): { gate: SelfCaptureGate; advance: (ms: number) => void } {
  let clock = 1_000
  const gate = new SelfCaptureGate({
    ...(cooldownMs === undefined ? {} : { cooldownMs }),
    now: () => clock,
  })
  return { gate, advance: (ms) => { clock += ms } }
}

describe('SelfCaptureGate', () => {
  it('accepts recognized speech while nothing is playing', () => {
    const { gate } = harness()
    expect(gate.accepting).toBe(true)
  })

  it('drops everything between playback start and the end of the cooldown', () => {
    const { gate, advance } = harness(400)
    gate.playbackStarted()
    expect(gate.accepting).toBe(false)
    advance(10_000)
    // Still playing: elapsed time must not reopen the gate.
    expect(gate.accepting).toBe(false)
    gate.playbackFinished()
    expect(gate.accepting).toBe(false)
    advance(399)
    expect(gate.accepting).toBe(false)
    advance(1)
    expect(gate.accepting).toBe(true)
  })

  it('reopens after a repeated playback without waiting for the old cooldown', () => {
    const { gate, advance } = harness(400)
    gate.playbackStarted()
    gate.playbackFinished()
    advance(100)
    gate.playbackStarted()
    expect(gate.accepting).toBe(false)
    gate.playbackFinished()
    advance(400)
    expect(gate.accepting).toBe(true)
  })

  it('defaults to the documented cooldown', () => {
    const { gate, advance } = harness()
    gate.playbackFinished()
    advance(DEFAULT_SELF_CAPTURE_COOLDOWN_MS - 1)
    expect(gate.accepting).toBe(false)
    advance(1)
    expect(gate.accepting).toBe(true)
  })
})
