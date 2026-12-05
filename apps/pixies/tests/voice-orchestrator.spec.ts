import { describe, expect, it } from 'vitest'
import { VoiceOrchestrator } from '../src/voice/voice-orchestrator.ts'
import { IntentRouter } from '../src/voice/intent-router.ts'
import type { VoiceSideEffects } from '../src/voice/voice-orchestrator.ts'
import type { ModelDecision } from '../src/voice/types.ts'

function harness(intents?: IntentRouter) {
  const calls: string[] = []
  const effects: VoiceSideEffects = {
    startTask: (id, text) => { calls.push(`start:${id}:${text}`) },
    cancelSession: (id, sid, source) => { calls.push(`cancel:${id}:${sid}:${source}`) },
    steerTask: (id, sid, text) => { calls.push(`steer:${id}:${sid}:${text}`) },
    speak: (id, summary) => { calls.push(`speak:${id}:${summary}`) },
    stopPlayback: () => { calls.push('stop-playback') },
    appendUserMessage: (text) => { calls.push(`user:${text}`) },
    answer: (text) => { calls.push(`answer:${text}`) },
  }
  return {
    calls, effects,
    orchestrator: new VoiceOrchestrator({ effects, ...intents !== undefined ? { intents } : {} }),
  }
}

/** A router whose fast model returns a scripted decision per utterance. */
function scriptedRouter(decisions: Readonly<Record<string, ModelDecision>>): IntentRouter {
  return new IntentRouter({
    isAmbiguous: () => true,
    model: text => Promise.resolve(decisions[text] ?? { kind: 'spawn', text }),
  })
}

describe('VoiceOrchestrator dispatch', () => {
  it('starts a task for an obvious utterance', async () => {
    const { calls, orchestrator } = harness()
    const intent = await orchestrator.onFinalTranscript('查一下天气')
    expect(intent.kind).toBe('spawn')
    expect(calls).toContain('start:voice-task-1:查一下天气')
    expect(orchestrator.state.tasks.running).toEqual(['voice-task-1'])
  })

  it('dispatches B while A is still running', async () => {
    const { calls, orchestrator } = harness()
    await orchestrator.onFinalTranscript('任务 A')
    await orchestrator.onFinalTranscript('任务 B')
    expect(calls.filter(call => call.startsWith('start:'))).toHaveLength(2)
    expect(orchestrator.state.tasks.running).toEqual(['voice-task-1', 'voice-task-2'])
  })

  it('queues a fourth task and starts it when a turn ends', async () => {
    const { calls, orchestrator } = harness()
    for (const text of ['A', 'B', 'C', 'D']) await orchestrator.onFinalTranscript(text)
    expect(calls.filter(call => call.startsWith('start:'))).toHaveLength(3)
    expect(orchestrator.state.tasks.queued).toEqual(['voice-task-4'])
    orchestrator.onTaskCompleted('voice-task-2', 'B done')
    expect(calls).toContain('start:voice-task-4:D')
  })
})

describe('VoiceOrchestrator completion and cancellation', () => {
  it('speaks in completion order and writes durable result summaries', async () => {
    const { calls, orchestrator } = harness()
    await orchestrator.onFinalTranscript('A')
    await orchestrator.onFinalTranscript('B')
    orchestrator.onTaskCompleted('voice-task-2', 'B done')
    expect(calls).toContain('speak:voice-task-2:B done')
    expect(calls).toContain('user:[任务 voice-task-2 完成] B done')
    orchestrator.onTaskCompleted('voice-task-1', 'A done')
    expect(calls.filter(call => call.startsWith('speak:'))).toHaveLength(1)
    orchestrator.onSpeakDone('voice-task-2')
    expect(calls).toContain('speak:voice-task-1:A done')
    expect(orchestrator.state.tasks.tasks.find(task => task.taskId === 'voice-task-2')?.phase).toBe('DONE')
  })

  it('cancels a directed task through the shortcut with its bound session id', async () => {
    const { calls, orchestrator } = harness()
    await orchestrator.onFinalTranscript('任务 A')
    orchestrator.onSessionBound('voice-task-1', 'session-real')
    orchestrator.stopShortcut('voice-task-1')
    expect(calls).toContain('cancel:voice-task-1:session-real:shortcut')
    expect(orchestrator.state.tasks.tasks.find(task => task.taskId === 'voice-task-1')?.phase).toBe('CANCELLED')
  })

  it('barge-in stops playback but never cancels task sessions', async () => {
    const { calls, orchestrator } = harness()
    await orchestrator.onFinalTranscript('任务 A')
    orchestrator.onBargeIn()
    expect(calls).toContain('stop-playback')
    expect(orchestrator.state.tasks.running).toEqual(['voice-task-1'])
  })

  it('answers a follow-up from the front line without a new session', async () => {
    const { calls, orchestrator } = harness()
    await orchestrator.onFinalTranscript('它是什么')
    expect(calls).toContain('answer:它是什么')
    // The prompt RPC writes the durable user/message; a second append here
    // would show the same question twice in the front-line transcript.
    expect(calls.some(call => call.startsWith('user:'))).toBe(false)
    expect(orchestrator.state.tasks.running).toEqual([])
  })

  it('retires a failed task and starts the next queued one', async () => {
    const { calls, orchestrator } = harness()
    for (const text of ['A', 'B', 'C', 'D']) await orchestrator.onFinalTranscript(text)
    expect(orchestrator.state.tasks.queued).toEqual(['voice-task-4'])
    orchestrator.onTaskFailed('voice-task-2', 'model unavailable')
    expect(orchestrator.state.tasks.tasks.find(task => task.taskId === 'voice-task-2')?.phase).toBe('FAILED')
    expect(calls).toContain('start:voice-task-4:D')
  })

  it('enters SPEAKING before the speak side effect and retires on done', async () => {
    const phases: string[] = []
    const { effects } = harness()
    const orchestrator = new VoiceOrchestrator({
      effects: { ...effects, onPhase: (taskId, phase) => { phases.push(`${taskId}:${phase}`) } },
    })
    await orchestrator.onFinalTranscript('A')
    orchestrator.onTaskCompleted('voice-task-1', 'A done')
    expect(phases).toContain('voice-task-1:READY')
    expect(phases).toContain('voice-task-1:SPEAKING')
    expect(orchestrator.state.tasks.tasks[0]?.phase).toBe('SPEAKING')
    orchestrator.onSpeakDone('voice-task-1')
    expect(phases).toContain('voice-task-1:DONE')
    expect(orchestrator.state.tasks.tasks[0]?.phase).toBe('DONE')
  })

  it('fails loudly if a semantic router returns append before P3', async () => {
    const { effects } = harness()
    const orchestrator = new VoiceOrchestrator({
      effects,
      router: { route: async () => ({ kind: 'append', sessionId: 's1' }) },
    })
    await expect(orchestrator.onFinalTranscript('查一下天气')).rejects.toThrow(/not implemented until P3/)
  })
})

describe('VoiceOrchestrator model steer', () => {
  it('steers the named running task with its real session id', async () => {
    const { calls, orchestrator } = harness(scriptedRouter({
      '任务 A': { kind: 'spawn', text: '任务 A' },
      '任务 B': { kind: 'spawn', text: '任务 B' },
      '它怎么样': { kind: 'steer', text: '改成上海', taskId: 'voice-task-1' },
    }))
    await orchestrator.onFinalTranscript('任务 A')
    await orchestrator.onFinalTranscript('任务 B')
    orchestrator.onSessionBound('voice-task-1', 'session-a')
    orchestrator.onSessionBound('voice-task-2', 'session-b')
    await orchestrator.onFinalTranscript('它怎么样')
    expect(calls).toContain('steer:voice-task-1:session-a:改成上海')
    expect(calls.some(call => call.startsWith('answer:'))).toBe(false)
  })

  it('steers the newest live task when the model names none', async () => {
    const { calls, orchestrator } = harness(scriptedRouter({
      '任务 A': { kind: 'spawn', text: '任务 A' },
      '任务 B': { kind: 'spawn', text: '任务 B' },
      '改成上海': { kind: 'steer', text: '改成上海' },
    }))
    await orchestrator.onFinalTranscript('任务 A')
    await orchestrator.onFinalTranscript('任务 B')
    orchestrator.onSessionBound('voice-task-1', 'session-a')
    orchestrator.onSessionBound('voice-task-2', 'session-b')
    await orchestrator.onFinalTranscript('改成上海')
    expect(calls).toContain('steer:voice-task-2:session-b:改成上海')
  })

  it('falls back to a front-line answer when no steerable task exists', async () => {
    const { calls, orchestrator } = harness(scriptedRouter({
      '它是什么': { kind: 'steer', text: '别做那个了' },
    }))
    await orchestrator.onFinalTranscript('它是什么')
    expect(calls).toContain('answer:别做那个了')
    expect(calls.some(call => call.startsWith('steer:'))).toBe(false)
  })

  it('ignores a steer naming an already completed task', async () => {
    const { calls, orchestrator } = harness(scriptedRouter({
      '任务 A': { kind: 'spawn', text: '任务 A' },
      '它怎么样': { kind: 'steer', text: '改成上海', taskId: 'voice-task-1' },
    }))
    await orchestrator.onFinalTranscript('任务 A')
    orchestrator.onSessionBound('voice-task-1', 'session-a')
    orchestrator.onTaskCompleted('voice-task-1', 'A done')
    await orchestrator.onFinalTranscript('它怎么样')
    expect(calls).toContain('answer:改成上海')
    expect(calls.some(call => call.startsWith('steer:'))).toBe(false)
  })
})
