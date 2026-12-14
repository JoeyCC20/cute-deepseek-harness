import { describe, expect, it } from 'vitest'
import { VoiceTaskRegistry } from '../src/voice/voice-task-registry.ts'
import type { TaskEffect } from '../src/voice/voice-task-registry.ts'

const submit = (id: string) => ({
  kind: 'submit' as const, taskId: id, sessionId: `s-${id}`, text: `task ${id}`,
})
const startIds = (effects: readonly TaskEffect[]): string[] =>
  effects.flatMap(effect => effect.kind === 'start' ? [effect.taskId] : [])
const phaseOf = (registry: VoiceTaskRegistry, id: string) =>
  registry.state.tasks.find(task => task.taskId === id)?.phase

describe('VoiceTaskRegistry concurrency', () => {
  it('runs three tasks and queues the fourth', () => {
    const r = new VoiceTaskRegistry()
    expect(startIds(r.dispatch(submit('a')))).toEqual(['a'])
    expect(startIds(r.dispatch(submit('b')))).toEqual(['b'])
    expect(startIds(r.dispatch(submit('c')))).toEqual(['c'])
    expect(startIds(r.dispatch(submit('d')))).toEqual([])
    expect(r.state.running).toEqual(['a', 'b', 'c'])
    expect(r.state.queued).toEqual(['d'])
    expect(phaseOf(r, 'd')).toBe('RECEIVED')
  })

  it('starts the queued task as soon as a turn ends', () => {
    const r = new VoiceTaskRegistry()
    for (const id of ['a', 'b', 'c', 'd']) r.dispatch(submit(id))
    const effects = r.dispatch({ kind: 'completed', taskId: 'b', summary: 'B done' })
    expect(effects).toContainEqual({ kind: 'notify', taskId: 'b', summary: 'B done' })
    expect(startIds(effects)).toEqual(['d'])
    expect(phaseOf(r, 'b')).toBe('READY')
    expect(r.state.running).toEqual(['a', 'c', 'd'])
  })

  it('rejects the fourth task under an explicit reject policy', () => {
    const r = new VoiceTaskRegistry({ overflowPolicy: 'reject' })
    for (const id of ['a', 'b', 'c']) r.dispatch(submit(id))
    const effects = r.dispatch(submit('d'))
    expect(effects).toContainEqual({ kind: 'reject', taskId: 'd' })
    expect(phaseOf(r, 'd')).toBe('FAILED')
  })

  it('rejects a duplicate taskId', () => {
    const r = new VoiceTaskRegistry()
    r.dispatch(submit('a'))
    expect(r.dispatch(submit('a'))).toContainEqual({ kind: 'reject', taskId: 'a' })
  })
})

describe('VoiceTaskRegistry cancellation and phases', () => {
  it('cancels one task, drops its speech, and starts the queued task', () => {
    const r = new VoiceTaskRegistry()
    for (const id of ['a', 'b', 'c', 'd']) r.dispatch(submit(id))
    const effects = r.dispatch({ kind: 'cancel', taskId: 'b', source: 'model' })
    expect(effects).toContainEqual({ kind: 'cancel-session', taskId: 'b', sessionId: 's-b', source: 'model' })
    expect(effects).toContainEqual({ kind: 'drop-speech', taskId: 'b' })
    expect(startIds(effects)).toEqual(['d'])
    expect(phaseOf(r, 'b')).toBe('CANCELLED')
  })

  it('prefers the speaking task when cancel has no target', () => {
    const r = new VoiceTaskRegistry()
    for (const id of ['a', 'b', 'c']) r.dispatch(submit(id))
    r.dispatch({ kind: 'completed', taskId: 'a', summary: 'A' })
    r.dispatch({ kind: 'speak-start', taskId: 'a' })
    expect(r.dispatch({ kind: 'cancel', source: 'shortcut' }))
      .toContainEqual({ kind: 'cancel-session', taskId: 'a', sessionId: 's-a', source: 'shortcut' })
  })

  it('is a no-op when nothing is active', () => {
    expect(new VoiceTaskRegistry().dispatch({ kind: 'cancel', source: 'phrase' })).toEqual([])
  })

  it('walks READY to SPEAKING to DONE', () => {
    const r = new VoiceTaskRegistry()
    r.dispatch(submit('a'))
    r.dispatch({ kind: 'completed', taskId: 'a', summary: 'A' })
    r.dispatch({ kind: 'speak-start', taskId: 'a' })
    expect(phaseOf(r, 'a')).toBe('SPEAKING')
    r.dispatch({ kind: 'spoken', taskId: 'a' })
    expect(phaseOf(r, 'a')).toBe('DONE')
  })

  it('emits completion notices in completion order, not submission order', () => {
    const r = new VoiceTaskRegistry()
    for (const id of ['a', 'b', 'c']) r.dispatch(submit(id))
    const notices: string[] = []
    for (const id of ['c', 'a', 'b']) {
      for (const effect of r.dispatch({ kind: 'completed', taskId: id, summary: id })) {
        if (effect.kind === 'notify') notices.push(effect.taskId)
      }
    }
    expect(notices).toEqual(['c', 'a', 'b'])
  })

  it('expires a task and releases its slot', () => {
    const r = new VoiceTaskRegistry()
    for (const id of ['a', 'b', 'c', 'd']) r.dispatch(submit(id))
    const effects = r.dispatch({ kind: 'expire', taskId: 'a' })
    expect(effects).toContainEqual({ kind: 'drop-speech', taskId: 'a' })
    expect(phaseOf(r, 'a')).toBe('EXPIRED')
    expect(startIds(effects)).toEqual(['d'])
  })
})

describe('VoiceTaskRegistry re-announcement', () => {
  it('re-opens a finished result so it can be spoken again', () => {
    const r = new VoiceTaskRegistry()
    r.dispatch(submit('a'))
    r.dispatch({ kind: 'completed', taskId: 'a', summary: 'A' })
    r.dispatch({ kind: 'speak-start', taskId: 'a' })
    r.dispatch({ kind: 'spoken', taskId: 'a' })
    expect(phaseOf(r, 'a')).toBe('DONE')
    expect(r.dispatch({ kind: 'respeak', taskId: 'a' }))
      .toContainEqual({ kind: 'phase', taskId: 'a', phase: 'READY' })
    r.dispatch({ kind: 'speak-start', taskId: 'a' })
    expect(phaseOf(r, 'a')).toBe('SPEAKING')
  })

  it('ignores a re-announcement for a running, cancelled or unknown task', () => {
    const r = new VoiceTaskRegistry()
    r.dispatch(submit('a'))
    expect(r.dispatch({ kind: 'respeak', taskId: 'a' })).toEqual([])
    expect(phaseOf(r, 'a')).toBe('RUNNING')
    r.dispatch({ kind: 'cancel', taskId: 'a', source: 'shortcut' })
    expect(r.dispatch({ kind: 'respeak', taskId: 'a' })).toEqual([])
    expect(phaseOf(r, 'a')).toBe('CANCELLED')
    expect(r.dispatch({ kind: 'respeak', taskId: 'missing' })).toEqual([])
  })
})
