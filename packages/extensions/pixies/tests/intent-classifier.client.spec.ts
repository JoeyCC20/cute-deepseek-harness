/** Fast intent classification: parsing, the session round trip and its failures. */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { classifyIntent, parseRouteDecision, ROUTER_PROMPT } from '../src/client/intent-classifier.ts'
import type { VoiceTaskEvent, VoiceTaskSessionHandle } from '../src/client/voice-task-session.ts'

const SESSION_ID = 'session-1' as SessionId

function assistant(seq: number, text: string): VoiceTaskEvent {
  return {
    seq, type: 'assistant/message',
    data: { turn: 1, step: 1, message: { content: [{ type: 'text', text }] } },
  }
}

function turnEnd(seq: number, failure?: string): VoiceTaskEvent {
  return {
    seq, type: 'turn/end',
    data: failure === undefined ? { turn: 1 } : { turn: 1, reason: { kind: 'error', error: { message: failure } } },
  }
}

function harness(options: {
  readonly events?: readonly VoiceTaskEvent[]
  readonly promptFailure?: string | null
  readonly selection?: { provider: string; model: string; reasoningEffort?: string } | null
  readonly selectFailure?: string
} = {}) {
  const prompts: string[] = []
  const selections: unknown[] = []
  let released = 0
  const opened: VoiceTaskSessionHandle = {
    sessionId: SESSION_ID,
    subscribe: (listener) => {
      for (const event of options.events ?? []) listener(event)
      return () => {}
    },
    prompt: async (text) => { prompts.push(text); return options.promptFailure ?? null },
    steer: async () => null,
    cancel: async () => {},
    release: () => { released += 1 },
  }
  const deps = {
    createSession: async () => SESSION_ID,
    selectModel: async (
      request: { sessionId: SessionId; provider: string; model: string },
    ): Promise<RemoteResult<unknown>> => {
      selections.push(request)
      return options.selectFailure === undefined
        ? { ok: true, value: undefined }
        : { ok: false, error: new RemoteError('gateway/internal', options.selectFailure, {}) }
    },
    openSession: async () => opened,
    resolveSelection: async () => options.selection ?? null,
  }
  return { deps, prompts, selections, get released() { return released } }
}

describe('parseRouteDecision', () => {
  it('reads one decision out of a JSON object, with or without prose around it', () => {
    expect(parseRouteDecision('{"kind":"spawn","text":"查天气"}')).toEqual({ kind: 'spawn', text: '查天气' })
    expect(parseRouteDecision('好的：{"kind":"answer","text":"它是什么","taskId":"t1"}'))
      .toEqual({ kind: 'answer', text: '它是什么', taskId: 't1' })
    expect(parseRouteDecision('{"kind":"cancel"}')).toEqual({ kind: 'cancel' })
    expect(parseRouteDecision('{"kind":"cancel","taskId":"t2"}')).toEqual({ kind: 'cancel', taskId: 't2' })
  })

  it('refuses anything that is not one usable decision', () => {
    for (const text of [
      '', 'no json here', '{', '[{"kind":"spawn"}]', '{"kind":"unknown"}',
      '{"kind":"spawn"}', '{"kind":"answer","text":"  "}', '{"kind":"steer","text":7}',
    ]) {
      expect(parseRouteDecision(text)).toBeNull()
    }
  })
})

describe('classifyIntent', () => {
  it('classifies on a throwaway session and releases it', async () => {
    const run = harness({
      events: [assistant(1, '{"kind":"spawn","text":"查天气"}'), turnEnd(2)],
      selection: { provider: 'p', model: 'm', reasoningEffort: 'off' },
    })

    await expect(classifyIntent(run.deps, '看一下天气')).resolves.toEqual({ kind: 'spawn', text: '查天气' })
    expect(run.prompts[0]).toContain(ROUTER_PROMPT)
    expect(run.prompts[0]).toContain('看一下天气')
    expect(run.selections).toEqual([{ sessionId: SESSION_ID, provider: 'p', model: 'm', reasoningEffort: 'off' }])
    expect(run.released).toBe(1)
  })

  it('skips model selection when no route is configured', async () => {
    const run = harness({ events: [assistant(1, '{"kind":"answer","text":"你好"}'), turnEnd(2)] })

    await expect(classifyIntent(run.deps, '你好')).resolves.toEqual({ kind: 'answer', text: '你好' })
    expect(run.selections).toEqual([])
  })

  it('returns null for a rejected selection, a rejected prompt, a failed turn and an unusable answer', async () => {
    await expect(classifyIntent(harness({ selectFailure: 'nope', selection: { provider: 'p', model: 'm' } }).deps, 'x'))
      .resolves.toBeNull()
    await expect(classifyIntent(harness({ promptFailure: 'busy' }).deps, 'x')).resolves.toBeNull()
    await expect(classifyIntent(harness({ events: [turnEnd(1, 'boom')] }).deps, 'x')).resolves.toBeNull()
    await expect(classifyIntent(harness({ events: [assistant(1, 'sorry'), turnEnd(2)] }).deps, 'x'))
      .resolves.toBeNull()
  })

  it('returns null when the session cannot be created', async () => {
    await expect(classifyIntent({
      ...harness().deps,
      createSession: async () => { throw new Error('no session') },
    }, 'x')).resolves.toBeNull()
  })
})
