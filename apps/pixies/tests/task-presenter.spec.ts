/** Task-state projection for the transcript's per-task status marks. */
import { describe, expect, it } from 'vitest'
import { presentVoiceTasks } from '../src/voice/task-presenter.ts'
import type { VoiceOrchestratorState } from '../src/voice/voice-orchestrator.ts'
import type { TaskPhase } from '../src/voice/voice-task-registry.ts'

function task(taskId: string, phase: TaskPhase, sessionId = `session-${taskId}`) {
  return { taskId, sessionId, text: `请求 ${taskId}`, phase }
}

function snapshot(overrides: Partial<VoiceOrchestratorState> = {}): VoiceOrchestratorState {
  return {
    tasks: {
      tasks: [
        { ...task('t1', 'DONE'), summary: '已完成' },
        task('t2', 'RUNNING'),
        task('t3', 'RECEIVED', ''),
      ],
      running: ['t2'],
      queued: ['t3'],
    },
    speaking: undefined,
    queuedSpeech: [],
    interruptedSpeech: [],
    ...overrides,
  }
}

describe('presentVoiceTasks', () => {
  it('projects one group per task in creation order', () => {
    const groups = presentVoiceTasks(snapshot())
    expect(groups.map(group => group.taskId)).toEqual(['t1', 't2', 't3'])
    expect(groups[0]).toEqual({
      taskId: 't1',
      sessionId: 'session-t1',
      text: '请求 t1',
      phase: 'DONE',
      summary: '已完成',
      active: false,
      speaking: false,
      queuedSpeech: false,
    })
  })

  it('omits the summary key until a task reports a result', () => {
    const groups = presentVoiceTasks(snapshot())
    expect(groups[1]).not.toHaveProperty('summary')
    expect(groups[2]).not.toHaveProperty('summary')
    expect(groups[2]?.sessionId).toBe('')
  })

  it('marks active phases and the task that owns the audio output', () => {
    const groups = presentVoiceTasks(snapshot({ speaking: 't2', queuedSpeech: ['t3'] }))
    expect(groups.map(group => group.active)).toEqual([false, true, true])
    expect(groups.map(group => group.speaking)).toEqual([false, true, false])
    expect(groups.map(group => group.queuedSpeech)).toEqual([false, false, true])
  })

  it('keeps terminal phases out of the active set', () => {
    const groups = presentVoiceTasks(snapshot({
      tasks: {
        tasks: [task('t1', 'CANCELLED'), task('t2', 'FAILED'), task('t3', 'EXPIRED'), task('t4', 'READY')],
        running: [],
        queued: [],
      },
    }))
    expect(groups.map(group => group.active)).toEqual([false, false, false, true])
  })

  it('projects an empty registry as no groups', () => {
    expect(presentVoiceTasks(snapshot({
      tasks: { tasks: [], running: [], queued: [] },
    }))).toEqual([])
  })
})
