/** Task tagging: every row a background task writes carries its task id. */
import { describe, expect, it } from 'vitest'
import { createPixiesStore } from '../src/client/store.ts'
import { feedSessionEvent, type SessionEventLike } from '../src/client/feed.ts'
import type { PixiesTaskGroup } from '../src/client/voice-task-bridge.ts'

function event(type: string, seq: number, data: unknown): SessionEventLike {
  return { type, seq, data }
}

function group(overrides: Partial<PixiesTaskGroup> = {}): PixiesTaskGroup {
  return {
    taskId: 't1', sessionId: 's1', text: '查天气', phase: 'RUNNING',
    active: true, speaking: false, queuedSpeech: false,
    ...overrides,
  }
}

describe('task-tagged transcript rows', () => {
  it('tags every row one task session writes', () => {
    const store = createPixiesStore()
    feedSessionEvent(store, 's1', event('tool/call', 1, { name: 'search', arguments: '{"q":"天气"}' }), false, 't1')
    feedSessionEvent(store, 's1', event('tool/result', 2, {
      message: { content: [{ type: 'tool-result', content: [{ type: 'text', text: '晴' }] }] },
    }), false, 't1')
    feedSessionEvent(store, 's1', event('assistant/message', 3, {
      turn: 1,
      step: 1,
      message: { content: [{ type: 'text', text: '今天晴' }] },
    }), false, 't1')
    expect(store.getState().messages.map(message => message.taskId)).toEqual(['t1', 't1', 't1'])
    expect(store.getState().messages.map(message => message.role)).toEqual(['process', 'process', 'assistant'])
  })

  it('tags a turn failure with the task that produced it', () => {
    const store = createPixiesStore()
    feedSessionEvent(store, 's1', event('turn/end', 1, {
      turn: 1, reason: { kind: 'error', error: { message: 'boom' } },
    }), false, 't1')
    expect(store.getState().messages).toMatchObject([{ role: 'system', text: 'boom', taskId: 't1' }])
  })

  it('leaves front-line rows untagged', () => {
    const store = createPixiesStore()
    feedSessionEvent(store, 'front', event('assistant/message', 1, {
      turn: 1,
      step: 1,
      message: { content: [{ type: 'text', text: '你好' }] },
    }))
    expect(store.getState().messages).toMatchObject([{ role: 'assistant' }])
    expect(store.getState().messages[0]?.taskId).toBeUndefined()
  })

  it('keeps two tasks apart when their steps arrive back to back', () => {
    const store = createPixiesStore()
    feedSessionEvent(store, 's1', event('tool/call', 1, { name: 'a' }), false, 't1')
    feedSessionEvent(store, 's2', event('tool/call', 2, { name: 'b' }), false, 't2')
    expect(store.getState().messages.map(message => message.taskId)).toEqual(['t1', 't2'])
  })
})

describe('projected task list', () => {
  it('replaces the list in one notification', () => {
    const store = createPixiesStore()
    const seen: number[] = []
    store.subscribe((state) => { seen.push(state.tasks.length) })
    store.setTasks([group()])
    store.setTasks([group(), group({ taskId: 't2', sessionId: 's2' })])
    expect(store.getState().tasks.map(task => task.taskId)).toEqual(['t1', 't2'])
    expect(seen).toEqual([1, 2])
  })

  it('starts empty and survives a transcript clear or replay', () => {
    const store = createPixiesStore()
    expect(store.getState().tasks).toEqual([])
    store.setTasks([group({ phase: 'SPEAKING', speaking: true })])
    store.appendMessage({ role: 'user', text: '你好' })
    store.clear()
    expect(store.getState().messages).toEqual([])
    expect(store.getState().tasks).toMatchObject([{ taskId: 't1', phase: 'SPEAKING' }])
    store.hydrate([{
      id: 'm1', role: 'user', text: '历史', mood: 'neutral', at: 1,
    }])
    expect(store.getState().tasks).toHaveLength(1)
  })
})
