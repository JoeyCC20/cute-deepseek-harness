import { describe, expect, it } from 'vitest'
import { CreateOnlyTaskRouter } from '../src/voice/task-router.ts'
import type { TaskRoutingDecision } from '../src/voice/task-router.ts'

describe('CreateOnlyTaskRouter', () => {
  it('always creates a fresh session in v2 even with candidates', async () => {
    const router = new CreateOnlyTaskRouter()
    const decision = await router.route({
      text: '那它呢',
      tasks: [{ taskId: 't1', sessionId: 's1', summary: 'A done' }],
    })
    expect(decision).toEqual({ kind: 'new-session' })
  })

  it('keeps append and fork available for the P3 implementation', () => {
    const append: TaskRoutingDecision = { kind: 'append', sessionId: 's1' }
    const fork: TaskRoutingDecision = { kind: 'fork', sessionId: 's1', atSeq: 42 }
    expect(append.kind).toBe('append')
    expect(fork.kind).toBe('fork')
  })
})
