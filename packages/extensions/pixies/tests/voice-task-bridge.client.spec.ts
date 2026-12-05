/** Wire guards and command dispatch for the full-duplex voice task bridge. */
import { describe, expect, it, vi } from 'vitest'
import {
  assistantMessageText, isPixiesOrchestrationSpecs, isPixiesTaskGroup, isPixiesVoiceTaskEvent,
  isPixiesVoiceTaskNotice, startPixiesVoiceTaskBridge,
  type PixiesTaskGroup, type VoiceTaskSessionOps,
} from '../src/client/voice-task-bridge.ts'

const taskGroup: PixiesTaskGroup = {
  taskId: 't1', sessionId: 's1', text: '查天气', phase: 'RUNNING',
  active: true, speaking: false, queuedSpeech: false,
}

function harness(
  overrides: Partial<VoiceTaskSessionOps> = {},
  withTaskState = true,
) {
  const calls: string[] = []
  const notices: unknown[] = []
  const states: unknown[] = []
  let listener: ((event: unknown) => void) | undefined
  const ops: VoiceTaskSessionOps = {
    start: async (taskId, text, hooks) => {
      calls.push(`start:${taskId}:${text}`)
      hooks.onBound('session-1')
      hooks.onComplete('天气晴')
    },
    cancel: async (taskId, sessionId) => { calls.push(`cancel:${taskId}:${sessionId}`) },
    steer: async (taskId, sessionId, text) => {
      calls.push(`steer:${taskId}:${sessionId}:${text}`)
      return null
    },
    promptFront: async (text) => { calls.push(`front:${text}`) },
    appendFront: async (text) => { calls.push(`append:${text}`); return null },
    speak: (taskId, text) => { calls.push(`speak:${taskId}:${text}`) },
    stopPlayback: () => { calls.push('stop-playback') },
    ...overrides,
  }
  const stop = startPixiesVoiceTaskBridge({
    onVoiceTask: (callback) => {
      listener = callback
      return () => { listener = undefined }
    },
    notifyVoiceTask: (notice) => { notices.push(notice) },
    ...withTaskState ? { onTaskState: (tasks: readonly PixiesTaskGroup[]) => { states.push(tasks) } } : {},
    ops,
  })
  return { calls, notices, states, stop, emit: (event: unknown): void => { listener?.(event) } }
}

describe('voice task wire guards', () => {
  it('accepts every documented command shape', () => {
    for (const event of [
      { type: 'start', taskId: 't1', text: '查天气' },
      { type: 'cancel', taskId: 't1', sessionId: 's1', source: 'shortcut' },
      { type: 'steer', taskId: 't1', sessionId: 's1', text: '改成上海' },
      { type: 'user-message', text: '[任务完成]' },
      { type: 'answer', text: '它是什么' },
      { type: 'speak', taskId: 't1', text: '结果' },
      { type: 'stop-playback' },
      { type: 'task-state', tasks: [taskGroup] },
      { type: 'mode', orchestrated: true },
      { type: 'mode', orchestrated: false },
    ]) expect(isPixiesVoiceTaskEvent(event)).toBe(true)
  })

  it('rejects malformed commands instead of executing them', () => {
    expect(isPixiesVoiceTaskEvent(null)).toBe(false)
    expect(isPixiesVoiceTaskEvent([])).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'start', taskId: 't1' })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'cancel', taskId: 't1' })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'cancel', taskId: 't1', sessionId: 's1', source: 1 })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'steer', taskId: 't1', sessionId: 's1' })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'task-state', tasks: 'x' })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'task-state', tasks: [{ ...taskGroup, phase: 'BOGUS' }] })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'mode' })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'mode', orchestrated: 'yes' })).toBe(false)
    expect(isPixiesVoiceTaskEvent({ type: 'unknown' })).toBe(false)
  })

  it('validates projected task groups at the wire boundary', () => {
    expect(isPixiesTaskGroup(taskGroup)).toBe(true)
    expect(isPixiesTaskGroup({ ...taskGroup, summary: '已完成', phase: 'DONE' })).toBe(true)
    expect(isPixiesVoiceTaskEvent({ type: 'task-state', tasks: [] })).toBe(true)
    for (const value of [
      undefined, null, [], {},
      { ...taskGroup, taskId: 1 },
      { ...taskGroup, phase: 'BOGUS' },
      { ...taskGroup, summary: 3 },
      { ...taskGroup, active: 1 },
      { ...taskGroup, speaking: 'yes' },
      { ...taskGroup, queuedSpeech: undefined },
    ]) {
      expect(isPixiesTaskGroup(value)).toBe(false)
      expect(isPixiesVoiceTaskEvent({ type: 'task-state', tasks: [value] })).toBe(false)
    }
  })

  it('accepts session, completion, failure and diagnostic notices', () => {
    expect(isPixiesVoiceTaskNotice({ type: 'session-bound', taskId: 't1', sessionId: 's1' })).toBe(true)
    expect(isPixiesVoiceTaskNotice({ type: 'completed', taskId: 't1', summary: 'done' })).toBe(true)
    expect(isPixiesVoiceTaskNotice({ type: 'failed', taskId: 't1', reason: 'boom' })).toBe(true)
    expect(isPixiesVoiceTaskNotice({ type: 'diagnostic', source: 'front-journal', reason: 'boom' })).toBe(true)
    expect(isPixiesVoiceTaskNotice({ type: 'diagnostic', source: 'front-journal' })).toBe(false)
    expect(isPixiesVoiceTaskNotice({ type: 'failed', taskId: 't1' })).toBe(false)
    expect(isPixiesVoiceTaskNotice({ type: 'completed', taskId: 1, summary: 'done' })).toBe(false)
  })

  it('accepts a typed utterance and rejects an empty or non-string one', () => {
    expect(isPixiesVoiceTaskNotice({ type: 'utterance', text: '查天气' })).toBe(true)
    expect(isPixiesVoiceTaskNotice({ type: 'utterance', text: '' })).toBe(false)
    expect(isPixiesVoiceTaskNotice({ type: 'utterance' })).toBe(false)
    expect(isPixiesVoiceTaskNotice({ type: 'utterance', text: 3 })).toBe(false)
  })

  it('validates relayed orchestration Specs at the wire boundary', () => {
    const specs = {
      maxConcurrentTasks: 3, overflowPolicy: 'queue',
      maxQueue: 16, speechTtlMs: 60_000, dedupe: true,
    }
    expect(isPixiesOrchestrationSpecs(specs)).toBe(true)
    expect(isPixiesVoiceTaskNotice({ type: 'orchestration-specs', specs })).toBe(true)
    for (const value of [
      undefined, null, [], {},
      { ...specs, maxConcurrentTasks: 0 },
      { ...specs, maxConcurrentTasks: 2.5 },
      { ...specs, overflowPolicy: 'drop' },
      { ...specs, maxQueue: -1 },
      { ...specs, speechTtlMs: 0 },
      { ...specs, dedupe: 1 },
    ]) {
      expect(isPixiesOrchestrationSpecs(value)).toBe(false)
      expect(isPixiesVoiceTaskNotice({ type: 'orchestration-specs', specs: value })).toBe(false)
    }
  })

  it('joins only the text blocks of an assistant message', () => {
    expect(assistantMessageText({ type: 'assistant/message', data: { message: { content: [
      { type: 'text', text: '天气' }, { type: 'tool-call', name: 'search' }, { type: 'text', text: '晴' },
    ] } } })).toBe('天气晴')
    expect(assistantMessageText({ type: 'turn/end', data: {} })).toBe('')
    expect(assistantMessageText({ type: 'assistant/message', data: { message: {} } })).toBe('')
  })
})

describe('startPixiesVoiceTaskBridge', () => {
  it('reports the bound session and the completed summary', () => {
    const { calls, notices, emit, stop } = harness()
    emit({ type: 'start', taskId: 't1', text: '查天气' })
    expect(calls).toContain('start:t1:查天气')
    expect(notices).toEqual([
      { type: 'session-bound', taskId: 't1', sessionId: 'session-1' },
      { type: 'completed', taskId: 't1', summary: '天气晴' },
    ])
    stop()
  })

  it('routes the remaining commands to their session operations', () => {
    const { calls, emit, stop } = harness()
    emit({ type: 'cancel', taskId: 't1', sessionId: 's1', source: 'phrase' })
    emit({ type: 'steer', taskId: 't1', sessionId: 's1', text: '改成上海' })
    emit({ type: 'user-message', text: '[任务 t1 完成]' })
    emit({ type: 'answer', text: '它是什么' })
    emit({ type: 'speak', taskId: 't1', text: '结果' })
    emit({ type: 'stop-playback' })
    expect(calls).toEqual([
      'cancel:t1:s1', 'steer:t1:s1:改成上海', 'append:[任务 t1 完成]',
      'front:它是什么', 'speak:t1:结果', 'stop-playback',
    ])
    stop()
  })

  it('hands each projected task-state snapshot to the task-state listener', () => {
    const { states, calls, emit, stop } = harness()
    emit({ type: 'task-state', tasks: [taskGroup] })
    emit({ type: 'task-state', tasks: [] })
    expect(states).toEqual([[taskGroup], []])
    expect(calls).toEqual([])
    stop()
  })

  it('tolerates a task-state snapshot when no listener is wired', () => {
    const { states, emit, stop } = harness({}, false)
    emit({ type: 'task-state', tasks: [taskGroup] })
    expect(states).toEqual([])
    stop()
  })

  it('hands the routing mode to the mode listener', () => {
    const modes: boolean[] = []
    const calls: string[] = []
    let listener: ((event: unknown) => void) | undefined
    const stop = startPixiesVoiceTaskBridge({
      onVoiceTask: (callback) => { listener = callback; return () => { listener = undefined } },
      onMode: (orchestrated) => { modes.push(orchestrated) },
      ops: {
        start: async () => undefined,
        cancel: async () => undefined,
        steer: async () => null,
        promptFront: async (text) => { calls.push(text) },
        appendFront: async () => null,
        speak: () => undefined,
        stopPlayback: () => undefined,
      },
    })
    listener?.({ type: 'mode', orchestrated: true })
    listener?.({ type: 'mode', orchestrated: false })
    listener?.({ type: 'mode' })
    expect(modes).toEqual([true, false])
    expect(calls).toEqual([])
    stop()
  })

  it('reports a failed front-line append as a diagnostic, not a task failure', async () => {
    const { notices, emit, stop } = harness({
      appendFront: async () => 'gateway/bad-request: summary too long',
    })
    emit({ type: 'user-message', text: '[任务 t1 完成]' })
    await vi.waitFor(() => {
      expect(notices).toContainEqual({
        type: 'diagnostic', source: 'front-journal', reason: 'gateway/bad-request: summary too long',
      })
    })
    expect(notices.some(notice => JSON.stringify(notice).includes('"failed"'))).toBe(false)
    stop()
  })

  it('reports a rejected steer as a failed task', async () => {
    const { notices, emit, stop } = harness({
      steer: async () => 'session/agent-busy: not steerable',
    })
    emit({ type: 'steer', taskId: 't1', sessionId: 's1', text: '改成上海' })
    await vi.waitFor(() => {
      expect(notices).toContainEqual({
        type: 'failed', taskId: 't1', reason: 'session/agent-busy: not steerable',
      })
    })
    stop()
  })

  it('ignores unknown payloads', () => {
    const { calls, notices, emit, stop } = harness()
    emit({ type: 'cancel', taskId: 't1' })
    emit(null)
    expect(calls).toEqual([])
    expect(notices).toEqual([])
    stop()
  })

  it('reports a failed start instead of leaving the task RUNNING', async () => {
    const { notices, emit, stop } = harness({
      start: async () => { throw new Error('model unavailable') },
    })
    emit({ type: 'start', taskId: 't1', text: '查天气' })
    await vi.waitFor(() => {
      expect(notices).toContainEqual({ type: 'failed', taskId: 't1', reason: 'model unavailable' })
    })
    stop()
  })

  it('is inert when the preload predates the voice task channel', () => {
    const stop = startPixiesVoiceTaskBridge({
      ops: {
        start: async () => undefined,
        cancel: async () => undefined,
        steer: async () => null,
        promptFront: async () => undefined,
        appendFront: async () => null,
        speak: () => undefined,
        stopPlayback: () => undefined,
      },
    })
    expect(stop).not.toThrow()
  })
})
