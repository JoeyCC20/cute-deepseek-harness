/** Task grouping and phase labels: the pure half of the task board. */
import { describe, expect, it } from 'vitest'
import { groupTaskRuns, taskPhaseLabel } from '../src/client/task-sections.ts'
import { defaultPixiesMessages } from '../src/client/locale.ts'
import type { PixiesTaskPhase } from '../src/client/voice-task-bridge.ts'

interface Row {
  readonly id: string
  readonly taskId?: string
}

const row = (id: string, taskId?: string): Row => (taskId === undefined ? { id } : { id, taskId })

describe('groupTaskRuns', () => {
  it('keeps one task\'s rows together and leaves front-line rows in place', () => {
    const runs = groupTaskRuns(
      [row('u1'), row('p1', 't1'), row('p2', 't1'), row('a1')],
      item => item.taskId,
    )
    expect(runs.map(run => run.taskId)).toEqual([undefined, 't1', undefined])
    expect(runs.map(run => run.rows.map(item => item.id))).toEqual([['u1'], ['p1', 'p2'], ['a1']])
  })

  it('opens a new run whenever the owning task changes', () => {
    const runs = groupTaskRuns([row('p1', 't1'), row('p2', 't2')], item => item.taskId)
    expect(runs.map(run => run.taskId)).toEqual(['t1', 't2'])
  })

  it('reopens a section when a front-line row came between two of its rows', () => {
    const runs = groupTaskRuns(
      [row('p1', 't1'), row('u1'), row('p2', 't1')],
      item => item.taskId,
    )
    expect(runs.map(run => run.taskId)).toEqual(['t1', undefined, 't1'])
  })

  it('returns no run for an empty transcript', () => {
    expect(groupTaskRuns([], () => undefined)).toEqual([])
  })
})

describe('taskPhaseLabel', () => {
  it('labels every projected phase from the dictionary', () => {
    const phases: readonly PixiesTaskPhase[] = [
      'RECEIVED', 'RUNNING', 'READY', 'SPEAKING', 'DONE', 'CANCELLED', 'FAILED', 'EXPIRED',
    ]
    const labels = phases.map(phase => taskPhaseLabel(phase, defaultPixiesMessages))
    expect(new Set(labels).size).toBe(phases.length)
    expect(labels).toContain(defaultPixiesMessages.taskRunning)
    expect(labels).toContain(defaultPixiesMessages.taskSpeaking)
  })
})
