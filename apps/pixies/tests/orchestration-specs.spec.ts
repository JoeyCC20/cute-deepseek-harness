/** Host orchestration Specs: wire validation and constructor injection. */
import { describe, expect, it } from 'vitest'
import {
  orchestrationParts, parseOrchestrationSpecs,
  type PixiesOrchestrationSpecs,
} from '../src/voice/orchestration-specs.ts'

const SPECS: PixiesOrchestrationSpecs = {
  maxConcurrentTasks: 3, overflowPolicy: 'queue',
  maxQueue: 16, speechTtlMs: 60_000, dedupe: true,
}

describe('parseOrchestrationSpecs', () => {
  it('accepts one complete snapshot and drops unrelated fields', () => {
    expect(parseOrchestrationSpecs({ ...SPECS, apiKeyRef: 'secret' })).toEqual(SPECS)
  })

  it('rejects hostile and out-of-range payloads', () => {
    for (const value of [
      undefined, null, 3, [], {},
      { ...SPECS, maxConcurrentTasks: 0 },
      { ...SPECS, maxConcurrentTasks: -1 },
      { ...SPECS, maxConcurrentTasks: 1.5 },
      { ...SPECS, maxConcurrentTasks: Number.NaN },
      { ...SPECS, maxConcurrentTasks: '3' },
      { ...SPECS, overflowPolicy: 'drop' },
      { ...SPECS, maxQueue: 0 },
      { ...SPECS, speechTtlMs: -1 },
      { ...SPECS, dedupe: 'yes' },
      { maxConcurrentTasks: 3 },
    ]) expect(parseOrchestrationSpecs(value)).toBeUndefined()
  })
})

describe('orchestrationParts', () => {
  it('applies a deployment-specific concurrency limit', () => {
    const { tasks } = orchestrationParts({ ...SPECS, maxConcurrentTasks: 1 })
    tasks.dispatch({ kind: 'submit', taskId: 't1', sessionId: '', text: 'a' })
    tasks.dispatch({ kind: 'submit', taskId: 't2', sessionId: '', text: 'b' })
    expect(tasks.state.running).toEqual(['t1'])
    expect(tasks.state.queued).toEqual(['t2'])
  })

  it('applies the reject overflow policy', () => {
    const { tasks } = orchestrationParts({
      ...SPECS, maxConcurrentTasks: 1, overflowPolicy: 'reject',
    })
    const first = tasks.dispatch({ kind: 'submit', taskId: 't1', sessionId: '', text: 'a' })
    const second = tasks.dispatch({ kind: 'submit', taskId: 't2', sessionId: '', text: 'b' })
    expect(first.some(effect => effect.kind === 'start')).toBe(true)
    expect(second.some(effect => effect.kind === 'reject')).toBe(true)
    expect(tasks.state.queued).toEqual([])
  })

  it('applies the arbiter queue limit', () => {
    const { arbiter } = orchestrationParts({ ...SPECS, maxQueue: 1 })
    arbiter.dispatch({ kind: 'ready', taskId: 't1', summary: 'a' })
    arbiter.dispatch({ kind: 'ready', taskId: 't2', summary: 'b' })
    const overflow = arbiter.dispatch({ kind: 'ready', taskId: 't3', summary: 'c' })
    expect(arbiter.state.queued.map(item => item.taskId)).toEqual(['t2'])
    expect(overflow).toEqual([{ kind: 'drop', taskId: 't3', reason: 'overflow' }])
  })
})
