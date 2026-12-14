/** Playback routing: the capture process when it cancels echo, the standalone player otherwise. */
import { describe, expect, it } from 'vitest'
import { DuplexSpeech, RoutedWavPlayer, type DuplexHost } from '../src/voice/duplex-speech.ts'
import type { PixiesPlaybackRequest } from '../src/speech.ts'
import type { SystemSpeech } from '../src/voice/tts-controller.ts'
import type { WavPlayerFace } from '../src/voice/wav-player.ts'
import type { PixiesVoiceEvent } from '../src/voice.ts'

interface PendingPlayback {
  readonly request: PixiesPlaybackRequest
  readonly finish: () => void
  readonly fail: (message: string) => void
}

interface HostState {
  duplex: boolean
  speaking: boolean
  readonly requests: PixiesPlaybackRequest[]
  cancels: number
  pending: PendingPlayback | undefined
}

function hostHarness(duplex: boolean): { host: DuplexHost; state: HostState } {
  const state: HostState = { duplex, speaking: false, requests: [], cancels: 0, pending: undefined }
  const host: DuplexHost = {
    get duplex() { return state.duplex },
    get speaking() { return state.speaking },
    playback: (request) => {
      state.requests.push(request)
      state.speaking = true
      return new Promise<void>((resolve, reject) => {
        state.pending = {
          request,
          finish: () => { state.speaking = false; resolve() },
          fail: (message) => { state.speaking = false; reject(new Error(message)) },
        }
      })
    },
    cancelSpeech: () => { state.cancels += 1 },
  }
  return { host, state }
}

function systemHarness(): {
  face: SystemSpeech
  readonly spoken: string[]
  readonly cancels: number
  readonly disposed: number
} {
  const record = { spoken: [] as string[], cancels: 0, disposed: 0 }
  const face: SystemSpeech = {
    speak: (text) => { record.spoken.push(text) },
    cancel: () => { record.cancels += 1 },
    dispose: () => { record.disposed += 1 },
    active: false,
  }
  return {
    face,
    get spoken() { return record.spoken },
    get cancels() { return record.cancels },
    get disposed() { return record.disposed },
  }
}

function wavHarness(): { player: WavPlayerFace; readonly played: string[]; readonly cancels: number } {
  const record = { played: [] as string[], cancels: 0 }
  const player: WavPlayerFace = {
    play: (file) => { record.played.push(file); return Promise.resolve() },
    cancel: () => { record.cancels += 1 },
    active: false,
  }
  return {
    player,
    get played() { return record.played },
    get cancels() { return record.cancels },
  }
}

describe('DuplexSpeech', () => {
  it('plays through the capture process when it cancels echo', () => {
    const { host, state } = hostHarness(true)
    const fallback = systemHarness()
    const speech = new DuplexSpeech({
      host, locale: 'zh-CN', fallback: fallback.face, onEvent: () => {},
    })

    speech.speak('你好')

    expect(state.requests).toHaveLength(1)
    expect(state.requests[0]).toMatchObject({ kind: 'text', text: '你好', locale: 'zh-CN' })
    expect(fallback.spoken).toEqual([])
    expect(speech.active).toBe(true)
  })

  it('forwards the playback events of the capture process', () => {
    const { host, state } = hostHarness(true)
    const events: PixiesVoiceEvent[] = []
    const speech = new DuplexSpeech({
      host, locale: 'zh-CN', fallback: systemHarness().face, onEvent: (event) => { events.push(event) },
    })

    speech.speak('你好')
    state.pending?.request.onEvent?.({ type: 'speaking' })
    state.pending?.request.onEvent?.({ type: 'done' })
    state.pending?.finish()

    expect(events).toEqual([{ type: 'speaking' }, { type: 'done' }])
    expect(speech.active).toBe(false)
  })

  it('uses the standalone player when the capture process cannot cancel echo', () => {
    const { host, state } = hostHarness(false)
    const fallback = systemHarness()
    const speech = new DuplexSpeech({
      host, locale: 'zh-CN', fallback: fallback.face, onEvent: () => {},
    })

    speech.speak('你好')

    expect(state.requests).toEqual([])
    expect(fallback.spoken).toEqual(['你好'])
  })

  it('falls back to the standalone player and reports a failed in-process playback', async () => {
    const { host, state } = hostHarness(true)
    const fallback = systemHarness()
    const diagnostics: string[] = []
    const speech = new DuplexSpeech({
      host, locale: 'zh-CN', fallback: fallback.face, onEvent: () => {},
      onDiagnostic: (message) => { diagnostics.push(message) },
    })

    speech.speak('你好')
    state.pending?.fail('cannot render')
    await Promise.resolve()

    expect(fallback.spoken).toEqual(['你好'])
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]).toContain('cannot render')
  })

  it('cancels both paths so no utterance is left running', () => {
    const { host, state } = hostHarness(true)
    const fallback = systemHarness()
    const speech = new DuplexSpeech({
      host, locale: 'zh-CN', fallback: fallback.face, onEvent: () => {},
    })

    speech.cancel()
    speech.dispose()

    expect(state.cancels).toBe(2)
    expect(fallback.cancels).toBe(1)
    expect(fallback.disposed).toBe(1)
  })
})

describe('RoutedWavPlayer', () => {
  it('plays through the capture process when it cancels echo', async () => {
    const { host, state } = hostHarness(true)
    const fallback = wavHarness()
    const player = new RoutedWavPlayer({ host, fallback: fallback.player })

    const done = player.play('/tmp/reply.wav')
    state.pending?.finish()
    await done

    expect(state.requests).toEqual([{ kind: 'file', file: '/tmp/reply.wav' }])
    expect(fallback.played).toEqual([])
  })

  it('uses the standalone player when the capture process cannot cancel echo', async () => {
    const { host, state } = hostHarness(false)
    const fallback = wavHarness()
    const player = new RoutedWavPlayer({ host, fallback: fallback.player })

    await player.play('/tmp/reply.wav')

    expect(state.requests).toEqual([])
    expect(fallback.played).toEqual(['/tmp/reply.wav'])
  })

  it('retries on the standalone player when in-process playback fails', async () => {
    const { host, state } = hostHarness(true)
    const fallback = wavHarness()
    const player = new RoutedWavPlayer({ host, fallback: fallback.player })

    const done = player.play('/tmp/reply.wav')
    state.pending?.fail('cannot read /tmp/reply.wav')
    await done

    expect(fallback.played).toEqual(['/tmp/reply.wav'])
  })

  it('cancels both paths', () => {
    const { host, state } = hostHarness(true)
    const fallback = wavHarness()
    const player = new RoutedWavPlayer({ host, fallback: fallback.player })

    player.cancel()

    expect(state.cancels).toBe(1)
    expect(fallback.cancels).toBe(1)
  })
})
