/** Task-session lifecycle: creation, event folding, failure, cancel and teardown. */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  createPixiesVoiceTaskSessions,
  type VoiceTaskEvent, type VoiceTaskSessionHandle,
} from '../src/client/voice-task-session.ts'
import type { VoiceTaskLifecycle } from '../src/client/voice-task-bridge.ts'

const TASK_ID = 't1'
const SESSION_ID: SessionId = 'session-1' as SessionId

function hooks() {
  const bound: string[] = []
  const completed: string[] = []
  const failed: string[] = []
  const lifecycle: VoiceTaskLifecycle = {
    onBound: (sessionId) => { bound.push(sessionId) },
    onComplete: (summary) => { completed.push(summary) },
    onFailure: (reason) => { failed.push(reason) },
  }
  return { bound, completed, failed, lifecycle }
}

function harness(options: {
  readonly promptFailure?: string | null
  readonly steerFailure?: string | null
  readonly createFailure?: string
  readonly sessionIds?: readonly SessionId[]
} = {}) {
  const calls: string[] = []
  const reported: string[] = []
  const observed: string[] = []
  const listeners = new Map<SessionId, (event: VoiceTaskEvent) => void>()
  let created = 0
  let modelFailure: string | undefined
  let applyHook: ((sessionId: SessionId) => void | Promise<void>) | undefined
  let inFlight = 0
  let peak = 0
  const sessions = createPixiesVoiceTaskSessions({
    createSession: async () => {
      calls.push('create')
      if (options.createFailure !== undefined) throw new Error(options.createFailure)
      const sessionId = options.sessionIds?.[created] ?? SESSION_ID
      created += 1
      return sessionId
    },
    openSession: async (sessionId): Promise<VoiceTaskSessionHandle> => {
      calls.push(`open:${sessionId}`)
      return {
        sessionId,
        subscribe: (callback) => {
          listeners.set(sessionId, callback)
          return () => { listeners.delete(sessionId) }
        },
        prompt: async (text) => {
          calls.push(`prompt:${text}`)
          return options.promptFailure ?? null
        },
        steer: async (text) => {
          calls.push(`steer:${text}`)
          return options.steerFailure ?? null
        },
        cancel: async () => { calls.push('cancel') },
        release: () => { calls.push('release') },
      }
    },
    applyTaskModel: async (sessionId) => {
      calls.push(`model:${sessionId}`)
      inFlight += 1
      peak = Math.max(peak, inFlight)
      try {
        await applyHook?.(sessionId)
        if (modelFailure !== undefined) throw new Error(modelFailure)
      } finally {
        inFlight -= 1
      }
    },
    reportModelRefreshFailure: (sessionId, reason) => { reported.push(`${sessionId}: ${reason}`) },
    promptFront: async (text) => { calls.push(`front:${text}`) },
    appendFrontMessage: async (text) => { calls.push(`append:${text}`); return null },
    speak: (text) => { calls.push(`speak:${text}`) },
    stopPlayback: () => { calls.push('stop-playback') },
    onTaskEvent: (taskId, sessionId, event) => { observed.push(`${taskId}:${sessionId}:${event.type}`) },
  })
  return {
    calls, reported, observed, sessions,
    emit: (event: VoiceTaskEvent, sessionId: SessionId = SESSION_ID): void => {
      listeners.get(sessionId)?.(event)
    },
    failModel: (reason: string | undefined): void => { modelFailure = reason },
    onApplyModel: (hook: ((sessionId: SessionId) => void | Promise<void>) | undefined): void => {
      applyHook = hook
    },
    get peakConcurrency(): number { return peak },
    get subscribed(): boolean { return listeners.has(SESSION_ID) },
  }
}

function assistantMessage(seq: number, text: string): VoiceTaskEvent {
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

describe('createPixiesVoiceTaskSessions', () => {
  it('creates, configures and prompts a fresh session, then reports its summary', async () => {
    const run = harness()
    const events = hooks()
    await run.sessions.start(TASK_ID, '查天气', events.lifecycle)
    expect(run.calls).toEqual(['create', `model:${SESSION_ID}`, `open:${SESSION_ID}`, 'prompt:查天气'])
    expect(events.bound).toEqual([SESSION_ID])
    expect(run.subscribed).toBe(true)
    run.emit(assistantMessage(2, '天气'))
    run.emit(assistantMessage(3, '晴'))
    run.emit(turnEnd(4))
    expect(events.completed).toEqual(['天气\n晴'])
    expect(events.failed).toEqual([])
    expect(run.calls.filter(call => call === 'release')).toHaveLength(1)
    expect(run.subscribed).toBe(false)
  })

  it('hands every live event to the transcript observer under its task id', async () => {
    const run = harness()
    await run.sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    run.emit(assistantMessage(2, '天气'))
    run.emit(turnEnd(3))
    expect(run.observed).toEqual([
      `${TASK_ID}:${SESSION_ID}:assistant/message`,
      `${TASK_ID}:${SESSION_ID}:turn/end`,
    ])
  })

  it('speaks only the marked takeaway when the reply carries one', async () => {
    const { sessions, emit } = harness()
    const events = hooks()
    await sessions.start(TASK_ID, '查天气', events.lifecycle)
    emit(assistantMessage(2, '详细报告 [voice]天气晴[/voice] 其余内容'))
    emit(turnEnd(3))
    expect(events.completed).toEqual(['天气晴'])
  })

  it('reports a failed turn instead of an empty completion', async () => {
    const { sessions, emit } = harness()
    const events = hooks()
    await sessions.start(TASK_ID, '查天气', events.lifecycle)
    emit(turnEnd(2, 'llm-deepseek: no API key'))
    expect(events.completed).toEqual([])
    expect(events.failed).toEqual(['llm-deepseek: no API key'])
  })

  it('reports a rejected prompt once and releases the handle once', async () => {
    const { calls, sessions } = harness({ promptFailure: 'session/not-found: gone' })
    const events = hooks()
    await sessions.start(TASK_ID, '查天气', events.lifecycle)
    expect(events.failed).toEqual(['session/not-found: gone'])
    expect(calls.filter(call => call === 'release')).toHaveLength(1)
  })

  it('reports a creation failure without opening a session', async () => {
    const { calls, sessions } = harness({ createFailure: 'transport closed' })
    const events = hooks()
    await sessions.start(TASK_ID, '查天气', events.lifecycle)
    expect(events.failed).toEqual(['transport closed'])
    expect(calls).toEqual(['create'])
  })

  it('cancels the bound session and releases it', async () => {
    const { calls, sessions } = harness()
    await sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    await sessions.cancel(TASK_ID, SESSION_ID)
    expect(calls).toContain('cancel')
    expect(calls.filter(call => call === 'release')).toHaveLength(1)
  })

  it('falls back to the registry session id when the task map lost its entry', async () => {
    const { calls, sessions } = harness()
    await sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    await sessions.cancel('missing', SESSION_ID)
    expect(calls).toContain('cancel')
  })

  it('ignores a cancel for an unknown session', async () => {
    const { calls, sessions } = harness()
    await sessions.cancel(TASK_ID, SESSION_ID)
    expect(calls).toEqual([])
  })

  it('releases every live session on dispose', async () => {
    const { calls, sessions } = harness()
    await sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    sessions.dispose()
    expect(calls.filter(call => call === 'release')).toHaveLength(1)
  })

  it('delegates front-line prompts, result appends and playback', async () => {
    const { calls, sessions } = harness()
    await sessions.promptFront('它是什么')
    expect(await sessions.appendFront('[任务 t1 完成] 天气晴')).toBeNull()
    sessions.speak(TASK_ID, '结果')
    sessions.stopPlayback()
    expect(calls).toEqual([
      'front:它是什么', 'append:[任务 t1 完成] 天气晴', 'speak:结果', 'stop-playback',
    ])
  })
})

describe('createPixiesVoiceTaskSessions steering', () => {
  it('ignores the interrupted turn and settles on the replacement turn', async () => {
    const run = harness()
    const events = hooks()
    await run.sessions.start(TASK_ID, '查天气', events.lifecycle)
    run.emit(assistantMessage(2, '北京'))
    expect(await run.sessions.steer(TASK_ID, SESSION_ID, '改成上海')).toBeNull()
    expect(run.calls).toContain('steer:改成上海')
    // The aborted turn's terminal event must not complete the task.
    run.emit(turnEnd(3))
    expect(events.completed).toEqual([])
    expect(run.subscribed).toBe(true)
    run.emit(assistantMessage(4, '上海晴'))
    run.emit(turnEnd(5))
    expect(events.completed).toEqual(['上海晴'])
    expect(run.subscribed).toBe(false)
  })

  it('never swallows a result because the aborted turn stayed silent', async () => {
    const run = harness()
    const events = hooks()
    await run.sessions.start(TASK_ID, '查天气', events.lifecycle)
    run.emit(assistantMessage(2, '北京'))
    expect(await run.sessions.steer(TASK_ID, SESSION_ID, '改成上海')).toBeNull()
    // The aborted turn never reports `turn/end`; the replacement turn's result
    // must still complete the task instead of being counted as the aborted one.
    run.emit(assistantMessage(3, '上海晴'))
    run.emit(turnEnd(4))
    expect(events.completed).toEqual(['上海晴'])
    expect(run.subscribed).toBe(false)
  })

  it('returns a rejected steer reason without settling the follower', async () => {
    const run = harness({ steerFailure: 'session/agent-busy: not steerable' })
    const events = hooks()
    await run.sessions.start(TASK_ID, '查天气', events.lifecycle)
    expect(await run.sessions.steer(TASK_ID, SESSION_ID, '改成上海'))
      .toBe('session/agent-busy: not steerable')
    expect(events.completed).toEqual([])
    expect(events.failed).toEqual([])
  })

  it('ignores a steer for a task with no live binding', async () => {
    const run = harness()
    expect(await run.sessions.steer(TASK_ID, SESSION_ID, '改成上海')).toBeNull()
    expect(run.calls.some(call => call.startsWith('steer:'))).toBe(false)
  })

  it('finds the binding by Host session id when the task id changed', async () => {
    const run = harness()
    await run.sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    expect(await run.sessions.steer('missing', SESSION_ID, '改成上海')).toBeNull()
    expect(run.calls).toContain('steer:改成上海')
  })
})

describe('createPixiesVoiceTaskSessions model refresh', () => {
  const SECOND_ID: SessionId = 'session-2' as SessionId

  it('re-applies the configured model to every live task session', async () => {
    const run = harness({ sessionIds: [SESSION_ID, SECOND_ID] })
    await run.sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    await run.sessions.start('t2', '查航班', hooks().lifecycle)
    run.calls.length = 0
    await run.sessions.refreshTaskModels()
    expect(run.calls).toEqual([`model:${SESSION_ID}`, `model:${SECOND_ID}`])
    expect(run.reported).toEqual([])
  })

  it('reports a failed re-application without failing the task', async () => {
    const run = harness()
    const events = hooks()
    await run.sessions.start(TASK_ID, '查天气', events.lifecycle)
    run.failModel('llm-deepseek: no API key')
    await run.sessions.refreshTaskModels()
    expect(run.reported).toEqual([`${SESSION_ID}: llm-deepseek: no API key`])
    expect(events.failed).toEqual([])
    expect(events.completed).toEqual([])
  })

  it('keeps refreshing after a rejected re-application', async () => {
    const run = harness()
    await run.sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    run.failModel('transport closed')
    await run.sessions.refreshTaskModels()
    run.failModel(undefined)
    run.calls.length = 0
    await run.sessions.refreshTaskModels()
    expect(run.calls).toEqual([`model:${SESSION_ID}`])
  })

  it('serializes overlapping invalidations into one catalog read each', async () => {
    const run = harness()
    await run.sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    run.onApplyModel(async () => { await Promise.resolve() })
    run.calls.length = 0
    await Promise.all([run.sessions.refreshTaskModels(), run.sessions.refreshTaskModels()])
    expect(run.calls.filter(call => call.startsWith('model:'))).toHaveLength(2)
    expect(run.peakConcurrency).toBe(1)
  })

  it('skips a task retired while an earlier re-application is in flight', async () => {
    const run = harness({ sessionIds: [SESSION_ID, SECOND_ID] })
    await run.sessions.start(TASK_ID, '查天气', hooks().lifecycle)
    await run.sessions.start('t2', '查航班', hooks().lifecycle)
    run.onApplyModel(() => { run.sessions.dispose() })
    run.calls.length = 0
    await run.sessions.refreshTaskModels()
    expect(run.calls.filter(call => call.startsWith('model:'))).toEqual([`model:${SESSION_ID}`])
  })

  it('refreshes nothing when no task session is live', async () => {
    const run = harness()
    await run.sessions.refreshTaskModels()
    expect(run.calls).toEqual([])
  })
})
