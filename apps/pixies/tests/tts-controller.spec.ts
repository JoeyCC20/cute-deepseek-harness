/** Tier selection and the system-voice fallback. */
import { describe, expect, it } from 'vitest'
import type { PixiesVoiceEvent } from '../src/voice.ts'
import {
  PixiesTtsController, type LocalSpeechFace, type PixiesTtsTier, type SystemSpeech,
} from '../src/voice/tts-controller.ts'

class FakeSystem implements SystemSpeech {
  readonly spoken: string[] = []
  cancels = 0
  disposes = 0
  active = false

  speak(text: string): void {
    this.spoken.push(text)
    this.active = true
  }

  cancel(): void {
    this.cancels += 1
    this.active = false
  }

  dispose(): void {
    this.disposes += 1
  }
}

class FakeLocal implements LocalSpeechFace {
  readonly spoken: string[] = []
  cancels = 0
  active = false
  private pending: { resolve: () => void; reject: (error: Error) => void } | undefined

  speak(text: string): Promise<void> {
    this.spoken.push(text)
    this.active = true
    return new Promise<void>((resolve, reject) => { this.pending = { resolve, reject } })
  }

  finish(): void {
    this.active = false
    this.pending?.resolve()
    this.pending = undefined
  }

  fail(message: string): void {
    this.active = false
    this.pending?.reject(new Error(message))
    this.pending = undefined
  }

  cancel(): void {
    this.cancels += 1
    this.active = false
  }
}

function harness(tier: PixiesTtsTier, withLocal = true): {
  controller: PixiesTtsController
  system: FakeSystem
  local: FakeLocal | undefined
  events: PixiesVoiceEvent[]
  diagnostics: string[]
  recoveries: number
} {
  const system = new FakeSystem()
  const local = withLocal ? new FakeLocal() : undefined
  const events: PixiesVoiceEvent[] = []
  const diagnostics: string[] = []
  const state = { recoveries: 0 }
  const controller = new PixiesTtsController({
    tier,
    onEvent: (event) => { events.push(event) },
    system,
    ...(local === undefined ? {} : { local }),
    onDiagnostic: (message) => { diagnostics.push(message) },
    onLocalSuccess: () => { state.recoveries += 1 },
  })
  return {
    controller, system, local, events, diagnostics,
    get recoveries() { return state.recoveries },
  }
}

describe('PixiesTtsController', () => {
  it('speaks through the system voice when that tier is selected', () => {
    const h = harness('system')
    h.controller.speak('**你好**')
    expect(h.system.spoken).toEqual(['**你好**'])
    expect(h.events).toEqual([])
    expect(h.controller.active).toBe(true)
  })

  it('uses the local tier with reduced text and emits one terminal event', async () => {
    const h = harness('piper')
    h.controller.speak('# 标题\n**你好**，世界')
    expect(h.local?.spoken).toEqual(['标题 你好 ，世界'])
    expect(h.events).toEqual([{ type: 'speaking' }])
    expect(h.system.spoken).toEqual([])
    h.local?.finish()
    await Promise.resolve()
    expect(h.events).toEqual([{ type: 'speaking' }, { type: 'done' }])
    expect(h.controller.active).toBe(false)
    // One finished local utterance is what clears a fallback notice.
    expect(h.recoveries).toBe(1)
  })

  it('falls back to the system voice when the local tier fails', async () => {
    const h = harness('piper')
    h.controller.speak('你好')
    h.local?.fail('weights missing')
    await Promise.resolve()
    expect(h.diagnostics).toEqual(['local tts failed, using the system voice: weights missing'])
    expect(h.system.spoken).toEqual(['你好'])
    expect(h.events).toEqual([{ type: 'speaking' }])
    expect(h.controller.active).toBe(true)
    expect(h.recoveries).toBe(0)
  })

  it('keeps the system voice when no local tier is wired', () => {
    const h = harness('piper', false)
    h.controller.speak('你好')
    expect(h.system.spoken).toEqual(['你好'])
    expect(h.events).toEqual([])
  })

  it('drops blank and code-only replies without touching either tier', () => {
    const h = harness('piper')
    h.controller.speak('```\ncode\n```')
    h.controller.speak('   ')
    expect(h.events).toEqual([])
    expect(h.local?.spoken).toEqual([])
    expect(h.system.spoken).toEqual([])
  })

  it('reports a cancelled local utterance exactly once', async () => {
    const h = harness('piper')
    h.controller.speak('你好')
    h.controller.cancel()
    expect(h.events).toEqual([{ type: 'speaking' }, { type: 'cancelled' }])
    expect(h.local?.cancels).toBe(1)
    h.local?.finish()
    await Promise.resolve()
    expect(h.events).toEqual([{ type: 'speaking' }, { type: 'cancelled' }])
  })

  it('lets a newer reply replace the running one on either tier', () => {
    const local = harness('piper')
    local.controller.speak('第一条')
    local.controller.speak('第二条')
    expect(local.events).toEqual([{ type: 'speaking' }, { type: 'cancelled' }, { type: 'speaking' }])
    expect(local.local?.spoken).toEqual(['第一条', '第二条'])

    const system = harness('system')
    system.controller.speak('第一条')
    system.controller.speak('第二条')
    expect(system.system.cancels).toBe(1)
    expect(system.system.spoken).toEqual(['第一条', '第二条'])
  })

  it('does not emit a terminal event when cancelling an idle controller', () => {
    const h = harness('piper')
    h.controller.cancel()
    expect(h.events).toEqual([])
    expect(h.local?.cancels).toBe(0)
    expect(h.system.cancels).toBe(0)
  })

  it('disposes the system voice on shutdown', () => {
    const h = harness('system')
    h.controller.speak('你好')
    h.controller.dispose()
    expect(h.system.cancels).toBe(1)
    expect(h.system.disposes).toBe(1)
    expect(h.controller.active).toBe(false)
  })
})
