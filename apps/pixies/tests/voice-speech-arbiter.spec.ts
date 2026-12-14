import { describe, expect, it } from 'vitest'
import { SpeechArbiter } from '../src/voice/speech-arbiter.ts'
import type { ArbiterEffect } from '../src/voice/speech-arbiter.ts'

const speaks = (effects: readonly ArbiterEffect[]): string[] =>
  effects.flatMap(effect => effect.kind === 'speak' ? [effect.taskId] : [])

describe('SpeechArbiter serialization', () => {
  it('speaks one result at a time in completion order', () => {
    const a = new SpeechArbiter()
    expect(speaks(a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' }))).toEqual(['a'])
    expect(speaks(a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' }))).toEqual([])
    expect(a.state.queued.map(item => item.taskId)).toEqual(['b'])
    expect(speaks(a.dispatch({ kind: 'speak-done', taskId: 'a' }))).toEqual(['b'])
    expect(a.state.speaking?.taskId).toBe('b')
  })

  it('drops a duplicate completion notice', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    expect(a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A again' }))
      .toContainEqual({ kind: 'drop', taskId: 'a', reason: 'duplicate' })
  })

  it('drops the newest result when the queue is full', () => {
    const a = new SpeechArbiter({ maxQueue: 1 })
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    expect(a.dispatch({ kind: 'ready', taskId: 'c', summary: 'C' }))
      .toContainEqual({ kind: 'drop', taskId: 'c', reason: 'overflow' })
  })
})

describe('SpeechArbiter barge-in and expiry', () => {
  it('stops playback and clears pending speech without touching tasks', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    const effects = a.dispatch({ kind: 'barge-in' })
    expect(effects).toContainEqual({ kind: 'stop-playback' })
    expect(effects).toContainEqual({ kind: 'drop', taskId: 'a', reason: 'barge-in' })
    expect(effects).toContainEqual({ kind: 'drop', taskId: 'b', reason: 'barge-in' })
    expect(a.state.speaking).toBeUndefined()
    expect(a.state.queued).toEqual([])
  })

  it('expires a result that waited too long', () => {
    let now = 0
    const a = new SpeechArbiter({ now: () => now, speechTtlMs: 100 })
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    now = 101
    const effects = a.dispatch({ kind: 'speak-done', taskId: 'a' })
    expect(effects).toContainEqual({ kind: 'drop', taskId: 'b', reason: 'expired' })
    expect(a.state.speaking).toBeUndefined()
  })

  it('drops a cancelled task and continues with the next result', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    const effects = a.dispatch({ kind: 'drop', taskId: 'a' })
    expect(effects).toContainEqual({ kind: 'stop-playback' })
    expect(speaks(effects)).toEqual(['b'])
  })
})

describe('SpeechArbiter interrupted results', () => {
  it('sets barge-in results aside instead of losing them, once per task', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    a.dispatch({ kind: 'barge-in' })
    expect(a.state.interrupted.map(item => item.taskId)).toEqual(['a', 'b'])
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A again' })
    a.dispatch({ kind: 'barge-in' })
    expect(a.state.interrupted.map(item => item.taskId)).toEqual(['a', 'b'])
    expect(a.state.speaking).toBeUndefined()
    expect(a.state.queued).toEqual([])
  })

  it('re-queues an interrupted result as a fresh speak instruction', () => {
    let now = 0
    const a = new SpeechArbiter({ now: () => now, speechTtlMs: 100 })
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'barge-in' })
    // Long past the TTL: a re-announcement is a new instruction, not a stale one.
    now = 10_000
    const effects = a.dispatch({ kind: 'resume-interrupted', taskIds: ['a'] })
    expect(effects).toContainEqual({ kind: 'speak', taskId: 'a', summary: 'A', resumed: true })
    expect(a.state.interrupted).toEqual([])
    expect(a.state.speaking?.taskId).toBe('a')
  })

  it('queues a re-announcement behind whatever is speaking', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'barge-in' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    const effects = a.dispatch({ kind: 'resume-interrupted', taskIds: ['a', 'b'] })
    expect(effects).toEqual([])
    expect(a.state.speaking?.taskId).toBe('b')
    expect(a.state.queued.map(item => item.taskId)).toEqual(['a'])
    // `b` was already speaking, so its interrupted copy is redundant.
    expect(a.state.interrupted).toEqual([])
  })

  it('never duplicates a result that is already being announced again', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'barge-in' })
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A again' })
    const effects = a.dispatch({ kind: 'resume-interrupted', taskIds: ['a'] })
    expect(effects).toEqual([])
    expect(a.state.speaking?.taskId).toBe('a')
    expect(a.state.queued).toEqual([])
    expect(a.state.interrupted).toEqual([])
  })

  it('discards interrupted results entirely or by task id', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'ready', taskId: 'b', summary: 'B' })
    a.dispatch({ kind: 'barge-in' })
    expect(a.dispatch({ kind: 'discard-interrupted', taskIds: ['a'] }))
      .toContainEqual({ kind: 'drop', taskId: 'a', reason: 'cancelled' })
    expect(a.state.interrupted.map(item => item.taskId)).toEqual(['b'])
    a.dispatch({ kind: 'discard-interrupted' })
    expect(a.state.interrupted).toEqual([])
  })

  it('forgets an interrupted result whose task is cancelled', () => {
    const a = new SpeechArbiter()
    a.dispatch({ kind: 'ready', taskId: 'a', summary: 'A' })
    a.dispatch({ kind: 'barge-in' })
    expect(a.dispatch({ kind: 'drop', taskId: 'a' }))
      .toContainEqual({ kind: 'drop', taskId: 'a', reason: 'cancelled' })
    expect(a.state.interrupted).toEqual([])
  })
})
