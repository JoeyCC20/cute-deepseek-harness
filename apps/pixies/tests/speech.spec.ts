/**
 * Speech subprocess controller tests (test-validation phase3 method 9):
 * NDJSON parsing, event flow with chunk buffering, and every failure path
 * being surfaced to the UI instead of leaving it stuck on "listening".
 */
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { parseProbeOutput, parseSpeechLine, PixiesSpeechController } from '../src/speech.ts'
import type { ChildProcess } from 'node:child_process'
import type { PixiesSpeechEvent, PixiesSpeechSpawn } from '../src/speech.ts'

/** A real path so `existsSync` passes for the happy-path controller. */
const EXISTING_FILE = fileURLToPath(import.meta.url)
const MISSING_BINARY = '/nonexistent-pixies-speech-binary'

type Listener = (...args: unknown[]) => void

function fakeChild(): {
  child: ChildProcess
  state: { ended: boolean; signals: string[]; written: string[] }
  emitLine: (line: string) => void
  emitStderr: (text: string) => void
  emitExit: (code?: number | null, signal?: NodeJS.Signals | null) => void
  emitProcessError: (message: string) => void
} {
  const stdout = new EventEmitter() as EventEmitter & { setEncoding: (encoding: string) => void }
  stdout.setEncoding = (): void => {}
  const stderr = new EventEmitter() as EventEmitter & { setEncoding: (encoding: string) => void }
  stderr.setEncoding = (): void => {}
  const exitListeners: Listener[] = []
  const errorListeners: Listener[] = []
  const state = { ended: false, signals: [] as string[], written: [] as string[] }
  const child = {
    stdout,
    stderr,
    stdin: {
      end: (): void => { state.ended = true },
      write: (chunk: string): boolean => { state.written.push(chunk); return true },
    },
    kill: (signal: NodeJS.Signals): void => { state.signals.push(signal) },
    once: (event: string, listener: Listener): ChildProcess => {
      if (event === 'exit') exitListeners.push(listener)
      if (event === 'error') errorListeners.push(listener)
      return child
    },
    on: (): ChildProcess => child,
  } as unknown as ChildProcess
  return {
    child,
    state,
    emitLine: (line) => { stdout.emit('data', line) },
    emitStderr: (text) => { stderr.emit('data', text) },
    emitExit: (code = 0, signal = null) => {
      for (const listener of [...exitListeners]) listener(code, signal)
    },
    emitProcessError: (message) => {
      for (const listener of [...errorListeners]) listener(new Error(message))
    },
  }
}

function controllerHarness(
  existingBinary: boolean,
  spawnProcess?: PixiesSpeechSpawn,
): {
  controller: PixiesSpeechController
  events: PixiesSpeechEvent[]
  calls: Array<{ binary: string; args: readonly string[] }>
  harness: ReturnType<typeof fakeChild>
} {
  const events: PixiesSpeechEvent[] = []
  const { child, ...harness } = fakeChild()
  const calls: Array<{ binary: string; args: readonly string[] }> = []
  const spawn: PixiesSpeechSpawn = spawnProcess ?? ((binary, args, options) => {
    calls.push({ binary, args })
    expect(options.stdio).toEqual(['pipe', 'pipe', 'pipe'])
    return child
  })
  const controller = new PixiesSpeechController({
    binary: existingBinary ? EXISTING_FILE : MISSING_BINARY,
    onEvent: (event) => { events.push(event) },
    spawnProcess: spawn,
  })
  return { controller, events, calls, harness: { ...harness, child } }
}

describe('parseSpeechLine', () => {
  it('parses every protocol event', () => {
    expect(parseSpeechLine('{"type":"ready","duplex":true}')).toEqual({ type: 'ready', duplex: true })
    expect(parseSpeechLine('{"type":"ready"}')).toEqual({ type: 'ready', duplex: false })
    expect(parseSpeechLine('{"type":"vad","speech":true}')).toEqual({ type: 'vad', speech: true })
    expect(parseSpeechLine('{"type":"vad","speech":false}')).toEqual({ type: 'vad', speech: false })
    expect(parseSpeechLine('{"type":"partial","text":"你好"}')).toEqual({ type: 'partial', text: '你好' })
    expect(parseSpeechLine('{"type":"final","text":"你好世界"}')).toEqual({ type: 'final', text: '你好世界' })
    expect(parseSpeechLine('{"type":"warning","message":"no aec"}')).toEqual({ type: 'warning', message: 'no aec' })
    expect(parseSpeechLine('{"type":"error","message":"boom"}')).toEqual({ type: 'error', message: 'boom' })
    expect(parseSpeechLine('{"type":"playback","id":"p1","state":"speaking"}'))
      .toEqual({ type: 'playback', id: 'p1', state: 'speaking' })
    expect(parseSpeechLine('{"type":"playback","id":"p1","state":"done"}'))
      .toEqual({ type: 'playback', id: 'p1', state: 'done' })
    expect(parseSpeechLine('{"type":"playback-error","id":"p1","message":"boom"}'))
      .toEqual({ type: 'playback-error', id: 'p1', message: 'boom' })
  })

  it('returns undefined for blank and garbage lines', () => {
    expect(parseSpeechLine('')).toBeUndefined()
    expect(parseSpeechLine('   ')).toBeUndefined()
    expect(parseSpeechLine('not json')).toBeUndefined()
    expect(parseSpeechLine('{"type":"unknown"}')).toBeUndefined()
    expect(parseSpeechLine('{"type":"partial"}')).toBeUndefined()
    expect(parseSpeechLine('{"type":"vad"}')).toBeUndefined()
    expect(parseSpeechLine('{"type":"vad","speech":"yes"}')).toBeUndefined()
    expect(parseSpeechLine('{"type":"playback","id":"p1","state":"bogus"}')).toBeUndefined()
    expect(parseSpeechLine('{"type":"playback","state":"done"}')).toBeUndefined()
    expect(parseSpeechLine('{"type":"playback-error","id":"p1"}')).toBeUndefined()
  })
})

describe('parseProbeOutput', () => {
  it('parses a valid probe report and defaults unknown microphone states', () => {
    expect(parseProbeOutput('{"type":"probe","status":"authorized","microphone":"denied"}'))
      .toEqual({ status: 'authorized', microphone: 'denied' })
    expect(parseProbeOutput('noise before {"type":"probe","status":"notDetermined"}'))
      .toEqual({ status: 'notDetermined', microphone: 'unknown' })
  })

  it('rejects garbage and wrong types', () => {
    expect(parseProbeOutput('')).toBeUndefined()
    expect(parseProbeOutput('{"type":"ready"}')).toBeUndefined()
    expect(parseProbeOutput('{"type":"probe","status":"bogus"}')).toBeUndefined()
    expect(parseProbeOutput('no json at all')).toBeUndefined()
  })
})

describe('PixiesSpeechController', () => {
  it('spawns listen mode and streams buffered NDJSON into events', () => {
    const { controller, events, calls, harness } = controllerHarness(true)

    expect(controller.active).toBe(false)
    controller.start()

    expect(calls).toEqual([{ binary: EXISTING_FILE, args: ['listen'] }])
    expect(controller.active).toBe(true)

    // One chunk with two full lines, one split line, and a blank line.
    harness.emitLine('{"type":"ready","duplex":true}\n{"type":"par')
    harness.emitLine('tial","text":"你好"}\n\n{"type":"final","text":"你好"}\n{"type":"error","message":"x"}\n')

    expect(events).toEqual([
      { type: 'ready', duplex: true },
      { type: 'partial', text: '你好' },
      { type: 'final', text: '你好' },
      { type: 'error', message: 'x' },
    ])

    // The CLI already reported its own error; the controller must not add a
    // second, less useful "exited" error on top of it.
    harness.emitExit(1)
    expect(controller.active).toBe(false)
    expect(events).toHaveLength(4)
  })

  it('start while active is a no-op', () => {
    const { controller, calls } = controllerHarness(true)

    controller.start()
    controller.start()

    expect(calls).toHaveLength(1)
    controller.stop()
  })

  it('stop ends stdin, sends SIGTERM, and detaches', () => {
    const { controller, harness, calls, events } = controllerHarness(true)

    controller.start()
    controller.stop()

    expect(harness.state.ended).toBe(true)
    expect(harness.state.signals).toEqual(['SIGTERM'])
    expect(controller.active).toBe(false)

    // A self-initiated stop is not a failure, even when the child exits later.
    harness.emitExit(0, 'SIGTERM')
    expect(events).toEqual([])

    controller.stop() // no-op while idle
    expect(harness.state.signals).toEqual(['SIGTERM'])
    expect(calls).toHaveLength(1)
  })

  it('reports a missing binary instead of failing silently', () => {
    const { controller, events, calls } = controllerHarness(false)

    expect(() => { controller.start() }).not.toThrow()
    expect(calls).toHaveLength(0)
    expect(controller.active).toBe(false)
    expect(events).toHaveLength(1)
    const event = events[0]
    expect(event?.type).toBe('error')
    if (event?.type !== 'error') throw new Error('expected an error event')
    expect(event.message).toContain('speech helper is missing')

    controller.stop()
    controller.dispose()
  })

  it('reports a thrown spawn as a visible error', () => {
    const { controller, events } = controllerHarness(true, () => { throw new Error('spawn EACCES') })

    controller.start()

    expect(controller.active).toBe(false)
    expect(events).toEqual([{ type: 'error', message: 'speech helper could not start: spawn EACCES' }])
  })

  it('reports a child process error', () => {
    const { controller, events, harness } = controllerHarness(true)

    controller.start()
    harness.emitProcessError('spawn ENOENT')

    expect(controller.active).toBe(false)
    expect(events).toEqual([{ type: 'error', message: 'speech helper process error: spawn ENOENT' }])
  })

  it('surfaces an unexpected exit, the signal, and the child stderr', () => {
    const { controller, events, harness } = controllerHarness(true)

    controller.start()
    harness.emitStderr('TCC: missing usage description\n')
    harness.emitExit(null, 'SIGABRT')

    expect(controller.active).toBe(false)
    expect(events).toHaveLength(1)
    const event = events[0]
    expect(event?.type).toBe('error')
    if (event?.type !== 'error') throw new Error('expected an error event')
    expect(event.message).toContain('signal SIGABRT')
    expect(event.message).toContain('Speech Recognition and Microphone access')
    expect(event.message).toContain('TCC: missing usage description')
  })

  it('dispose stops a live listener', () => {
    const { controller, harness } = controllerHarness(true)
    const killSpy = vi.spyOn(harness.child, 'kill')

    controller.start()
    controller.dispose()

    expect(harness.state.ended).toBe(true)
    expect(killSpy).toHaveBeenCalledWith('SIGTERM')
    expect(controller.active).toBe(false)
  })
})

describe('PixiesSpeechController playback', () => {
  it('refuses playback until the helper reports echo-cancelling playback', async () => {
    const { controller, harness } = controllerHarness(true)

    controller.start()
    expect(controller.duplex).toBe(false)
    await expect(controller.playback({ kind: 'text', text: '你好', locale: 'zh-CN' }))
      .rejects.toThrow('duplex playback is unavailable')

    harness.emitLine('{"type":"ready","duplex":true}\n')
    expect(controller.duplex).toBe(true)
  })

  it('drives one playback and settles on its terminal event', async () => {
    const { controller, harness } = controllerHarness(true)
    const states: string[] = []

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({
      kind: 'text',
      text: '你好',
      locale: 'zh-CN',
      onEvent: (event) => { states.push(event.type) },
    })

    expect(controller.speaking).toBe(true)
    expect(harness.state.written).toEqual(['{"type":"speak","id":"p1","text":"你好","locale":"zh-CN"}\n'])

    harness.emitLine('{"type":"playback","id":"p1","state":"speaking"}\n')
    harness.emitLine('{"type":"playback","id":"p1","state":"done"}\n')
    await done

    expect(states).toEqual(['speaking', 'done'])
    expect(controller.speaking).toBe(false)
  })

  it('plays a generated file and keeps playback events out of the recognition stream', async () => {
    const { controller, events, harness } = controllerHarness(true)

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({ kind: 'file', file: '/tmp/reply.wav' })

    expect(harness.state.written).toEqual(['{"type":"speak-wav","id":"p1","path":"/tmp/reply.wav"}\n'])
    harness.emitLine('{"type":"playback","id":"p1","state":"speaking"}\n')
    harness.emitLine('{"type":"playback","id":"p1","state":"done"}\n')
    await done

    expect(events).toEqual([{ type: 'ready', duplex: true }])
  })

  it('cancels the running playback and settles as cancelled', async () => {
    const { controller, harness } = controllerHarness(true)
    const states: string[] = []

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({
      kind: 'text', text: '你好', locale: 'zh-CN',
      onEvent: (event) => { states.push(event.type) },
    })
    controller.cancelSpeech()

    expect(harness.state.written.at(-1)).toBe('{"type":"cancel-speech"}\n')
    harness.emitLine('{"type":"playback","id":"p1","state":"cancelled"}\n')
    await done

    expect(states).toEqual(['cancelled'])
  })

  it('does not write a cancel while nothing is playing', () => {
    const { controller, harness } = controllerHarness(true)

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    controller.cancelSpeech()

    expect(harness.state.written).toEqual([])
  })

  it('rejects a playback the helper could not render', async () => {
    const { controller, harness } = controllerHarness(true)
    const states: string[] = []

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({
      kind: 'file', file: '/tmp/missing.wav',
      onEvent: (event) => { states.push(event.type) },
    })
    harness.emitLine('{"type":"playback-error","id":"p1","message":"cannot read /tmp/missing.wav"}\n')

    await expect(done).rejects.toThrow('cannot read /tmp/missing.wav')
    expect(states).toEqual(['error'])
    expect(controller.speaking).toBe(false)
  })

  it('fails a running playback when the helper goes away', async () => {
    const { controller, harness } = controllerHarness(true)

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({ kind: 'text', text: '你好', locale: 'zh-CN' })
    harness.emitExit(1)

    await expect(done).rejects.toThrow('speech helper exited')
    expect(controller.duplex).toBe(false)
  })

  it('fails a running playback when the listener is stopped', async () => {
    const { controller, harness } = controllerHarness(true)

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({ kind: 'text', text: '你好', locale: 'zh-CN' })
    controller.stop()

    // Capture stops now, but a reply already rendering must not be cut.
    expect(harness.state.ended).toBe(false)
    expect(harness.state.signals).toEqual([])
    expect(harness.state.written.at(-1)).toBe('{"type":"stop-listening"}\n')
    expect(controller.active).toBe(false)
    expect(controller.duplex).toBe(false)

    harness.emitLine('{"type":"playback","id":"p1","state":"done"}\n')
    await done
    expect(controller.speaking).toBe(false)
  })

  it('kills a draining helper on dispose', async () => {
    const { controller, harness } = controllerHarness(true)

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    const done = controller.playback({ kind: 'text', text: '你好', locale: 'zh-CN' })
    controller.stop()
    controller.dispose()

    expect(harness.state.signals).toEqual(['SIGTERM'])
    await expect(done).rejects.toThrow('speech helper stopped')
  })

  it('drops recognition events from a helper that already stopped capturing', () => {
    const { controller, events, harness } = controllerHarness(true)

    controller.start()
    harness.emitLine('{"type":"ready","duplex":true}\n')
    void controller.playback({ kind: 'text', text: '你好', locale: 'zh-CN' })
    controller.stop()
    harness.emitLine('{"type":"partial","text":"迟到的识别"}\n')

    expect(events).toEqual([{ type: 'ready', duplex: true }])
  })
})
