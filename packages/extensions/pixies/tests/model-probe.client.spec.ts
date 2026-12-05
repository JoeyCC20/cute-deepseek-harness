/** Connectivity probe: one real prompt round-trip and every way it can fail. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  probeModelConnection, PROBE_PROMPT, PROBE_TIMEOUT_MS,
  type PixiesModelProbeDeps, type PixiesProbeSelection,
} from '../src/client/model-probe.ts'
import type { VoiceTaskEvent, VoiceTaskSessionHandle } from '../src/client/voice-task-session.ts'

const SESSION_ID: SessionId = 'session-1' as SessionId
const REQUEST = { provider: 'deepseek-official', model: 'deepseek-chat', timeoutMs: 1_000 }
const ROUTE = `${REQUEST.provider}/${REQUEST.model}`
const PREVIOUS: PixiesProbeSelection = { provider: 'other', model: 'other-model', reasoningEffort: 'high' }

/** Deliver one durable event to whatever the probe subscribed with. */
type Emitter = (event: VoiceTaskEvent) => void

interface HarnessOptions {
  readonly createFailure?: unknown
  readonly openFailure?: unknown
  readonly selectFailure?: string
  readonly restoreFailure?: string
  readonly installed?: PixiesProbeSelection
  readonly defaultSelection?: PixiesProbeSelection | null
  readonly promptFailure?: string
  readonly promptThrows?: unknown
  readonly onSubscribe?: readonly VoiceTaskEvent[]
  readonly onPrompt?: (emit: Emitter) => void
}

function harness(options: HarnessOptions = {}) {
  const calls: string[] = []
  let listener: ((event: VoiceTaskEvent) => void) | undefined
  const emit: Emitter = (event) => { listener?.(event) }
  const deps: PixiesModelProbeDeps = {
    createSession: async () => {
      calls.push('create')
      if (options.createFailure !== undefined) throw options.createFailure
      return SESSION_ID
    },
    readDefaultSelection: async () => {
      calls.push('default')
      return options.defaultSelection ?? null
    },
    selectModel: async (request) => {
      calls.push(`select:${request.provider}/${request.model}`)
      const probes = request.provider === REQUEST.provider && request.model === REQUEST.model
      const failure = probes ? options.selectFailure : options.restoreFailure
      if (failure !== undefined) {
        return { ok: false, error: new RemoteError('gateway/internal', failure, {}) }
      }
      const installed = probes && options.installed !== undefined ? options.installed : {
        provider: request.provider,
        model: request.model,
        ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
      }
      return { ok: true, value: { selected: installed } }
    },
    openSession: async (sessionId): Promise<VoiceTaskSessionHandle> => {
      calls.push(`open:${sessionId}`)
      if (options.openFailure !== undefined) throw options.openFailure
      return {
        sessionId,
        subscribe: (callback) => {
          listener = callback
          for (const event of options.onSubscribe ?? []) callback(event)
          return () => { calls.push('unsubscribe') }
        },
        prompt: async (text) => {
          calls.push(`prompt:${text}`)
          options.onPrompt?.(emit)
          if (options.promptThrows !== undefined) throw options.promptThrows
          return options.promptFailure ?? null
        },
        steer: async () => null,
        cancel: async () => { calls.push('cancel') },
        release: () => { calls.push('release') },
      }
    },
  }
  return { calls, deps }
}

function assistantMessage(seq: number): VoiceTaskEvent {
  return {
    seq, type: 'assistant/message',
    data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'OK' }] } },
  }
}

function failedTurnEnd(seq: number, failure: string): VoiceTaskEvent {
  return {
    seq, type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { message: failure } } },
  }
}

describe('probeModelConnection', () => {
  it('resolves once the model answers, releasing the throwaway session', async () => {
    const probe = harness({ onPrompt: (emit) => { emit(assistantMessage(1)) } })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBeNull()
    expect(probe.calls).toEqual([
      'create', 'default', `select:${ROUTE}`, `open:${SESSION_ID}`,
      `prompt:${PROBE_PROMPT}`, 'unsubscribe', 'release',
    ])
  })

  it('ignores unrelated events and reports a failed turn against the route', async () => {
    const probe = harness({
      onPrompt: (emit) => {
        emit({ seq: 1, type: 'user/message', data: {} })
        emit(failedTurnEnd(2, 'llm-pi-ai: 401 unauthorized'))
      },
    })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBe(`${ROUTE}: llm-pi-ai: 401 unauthorized`)
  })

  it('accepts a turn that ends without an error', async () => {
    const probe = harness({ onPrompt: (emit) => { emit({ seq: 1, type: 'turn/end', data: { turn: 1 } }) } })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBeNull()
  })

  it('keeps the first outcome when a failure arrives after the answer', async () => {
    const probe = harness({
      onPrompt: (emit) => {
        emit(assistantMessage(1))
        emit(failedTurnEnd(2, 'too late'))
      },
    })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBeNull()
    expect(probe.calls.filter(call => call === 'release')).toHaveLength(1)
  })

  it('settles from an event delivered while subscribing', async () => {
    const probe = harness({ onSubscribe: [assistantMessage(1)] })
    expect(await probeModelConnection(probe.deps, { ...REQUEST, timeoutMs: 1 })).toBeNull()
    expect(probe.calls).toContain('release')
    // Nothing was subscribed yet, so no disposer existed to call.
    expect(probe.calls).not.toContain('unsubscribe')
  })

  it('reports a model selection the Host refused', async () => {
    const probe = harness({ selectFailure: 'unknown model' })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBe(`${ROUTE}: gateway/internal: unknown model`)
    expect(probe.calls).toEqual(['create', 'default', `select:${ROUTE}`])
  })

  it('refuses to probe on when the Host installed another selection', async () => {
    const probe = harness({ installed: { provider: 'other', model: 'other-model' } })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBe(`${ROUTE}: host installed other/other-model`)
    expect(probe.calls).not.toContain(`prompt:${PROBE_PROMPT}`)
  })

  it('reports a prompt the Host rejected', async () => {
    const probe = harness({ promptFailure: 'session is busy' })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBe(`${ROUTE}: session is busy`)
    expect(probe.calls).toContain('release')
  })

  it('reports a prompt that throws, whatever it throws', async () => {
    expect(await probeModelConnection(harness({ promptThrows: new Error('socket closed') }).deps, REQUEST))
      .toBe(`${ROUTE}: socket closed`)
    expect(await probeModelConnection(harness({ promptThrows: 'offline' }).deps, REQUEST)).toBe(`${ROUTE}: offline`)
  })

  it('reports a session it could not create or open', async () => {
    const created = harness({ createFailure: new Error('no session') })
    expect(await probeModelConnection(created.deps, REQUEST)).toBe(`${ROUTE}: no session`)
    expect(created.calls).toEqual(['create'])
    const opened = harness({ openFailure: 'reference refused' })
    expect(await probeModelConnection(opened.deps, REQUEST)).toBe(`${ROUTE}: reference refused`)
    expect(opened.calls).not.toContain('release')
  })

  it('gives up once the requested timeout elapses', async () => {
    vi.useFakeTimers()
    try {
      const probe = harness()
      const pending = probeModelConnection(probe.deps, { ...REQUEST, timeoutMs: 5 })
      await vi.advanceTimersByTimeAsync(5)
      expect(await pending).toBe(`${ROUTE}: no answer within 5 ms`)
      expect(probe.calls).toContain('release')
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits the default timeout when the request names none', async () => {
    vi.useFakeTimers()
    try {
      const probe = harness()
      const pending = probeModelConnection(probe.deps, { provider: REQUEST.provider, model: REQUEST.model })
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS)
      expect(await pending).toBe(`${ROUTE}: no answer within ${String(PROBE_TIMEOUT_MS)} ms`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('puts the deployment default the probe displaced back', async () => {
    const probe = harness({
      defaultSelection: PREVIOUS, onPrompt: (emit) => { emit(assistantMessage(1)) },
    })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBeNull()
    expect(probe.calls).toContain(`select:${PREVIOUS.provider}/${PREVIOUS.model}`)
  })

  it('leaves the deployment default alone when the probe already targets it', async () => {
    const probe = harness({
      defaultSelection: { provider: REQUEST.provider, model: REQUEST.model },
      onPrompt: (emit) => { emit(assistantMessage(1)) },
    })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBeNull()
    expect(probe.calls.filter(call => call.startsWith('select:'))).toHaveLength(1)
  })

  it('reports a deployment default it could not put back', async () => {
    const probe = harness({
      defaultSelection: PREVIOUS, restoreFailure: 'session gone',
      onPrompt: (emit) => { emit(assistantMessage(1)) },
    })
    expect(await probeModelConnection(probe.deps, REQUEST))
      .toBe(`default model left on ${ROUTE}: gateway/internal: session gone`)
  })

  it('keeps its own failure when the restore also fails', async () => {
    const probe = harness({
      defaultSelection: PREVIOUS, restoreFailure: 'session gone', selectFailure: 'unknown model',
    })
    expect(await probeModelConnection(probe.deps, REQUEST)).toBe(`${ROUTE}: gateway/internal: unknown model`)
  })
})
