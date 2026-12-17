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

describe('VoiceOrchestrator new-instruction playback evaluation', () => {
  function recorder(options: {
    readonly intents?: IntentRouter
    readonly shouldInterruptPlayback?: () => boolean
  } = {}) {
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
      calls,
      orchestrator: new VoiceOrchestrator({
        effects,
        ...options.intents !== undefined ? { intents: options.intents } : {},
        ...options.shouldInterruptPlayback !== undefined
          ? { shouldInterruptPlayback: options.shouldInterruptPlayback }
          : {},
      }),
    }
  }

  /** Get task A announced so the next instruction arrives mid-playback. */
  async function announcing(): Promise<ReturnType<typeof recorder>> {
    const h = recorder()
    await h.orchestrator.onFinalTranscript('任务 A')
    h.orchestrator.onTaskCompleted('voice-task-1', 'A done')
    return h
  }

  it('interrupts the running announcement for a new task and re-announces it after the reply', async () => {
    const { calls, orchestrator } = await announcing()
    expect(calls).toContain('speak:voice-task-1:A done')

    await orchestrator.onFinalTranscript('任务 B')
    expect(calls).toContain('stop-playback')
    expect(calls).toContain('start:voice-task-2:任务 B')
    expect(orchestrator.state.interruptedSpeech).toEqual(['voice-task-1'])

    // The shell reports the cancelled playback as a terminal voice event.
    orchestrator.onSpeakDone('voice-task-1')
    expect(calls.filter(call => call === 'speak:voice-task-1:A done')).toHaveLength(1)

    orchestrator.onTaskCompleted('voice-task-2', 'B done')
    orchestrator.onSpeakDone('voice-task-2')
    expect(calls.filter(call => call === 'speak:voice-task-1:A done')).toHaveLength(2)
    expect(orchestrator.state.interruptedSpeech).toEqual([])
  })

  it('keeps the announcement playing for a classifier answer', async () => {
    const h = recorder({ intents: scriptedRouter({ '它是什么': { kind: 'answer', text: '它是什么' } }) })
    await h.orchestrator.onFinalTranscript('任务 A')
    h.orchestrator.onTaskCompleted('voice-task-1', 'A done')
    await h.orchestrator.onFinalTranscript('它是什么')

    // A classifier decision without a written reply goes to the front line, and
    // an answer never interrupts the running announcement.
    expect(h.calls).toContain('answer:它是什么')
    expect(h.calls).not.toContain('stop-playback')
    expect(h.orchestrator.state.interruptedSpeech).toEqual([])
  })

  it('interrupts for a steer', async () => {
    const h = recorder({
      intents: scriptedRouter({ '改成上海': { kind: 'steer', text: '改成上海', taskId: 'voice-task-2' } }),
    })
    await h.orchestrator.onFinalTranscript('任务 A')
    h.orchestrator.onTaskCompleted('voice-task-1', 'A done')
    // B is still running, so the steer has a live target.
    await h.orchestrator.onFinalTranscript('任务 B')
    h.orchestrator.onSessionBound('voice-task-2', 'session-b')
    await h.orchestrator.onFinalTranscript('改成上海')
    expect(h.calls).toContain('stop-playback')
    expect(h.calls).toContain('steer:voice-task-2:session-b:改成上海')
    expect(h.orchestrator.state.interruptedSpeech).toEqual(['voice-task-1'])
  })

  it('interrupts for a cancel and never re-announces the cancelled result', async () => {
    const h = recorder({ intents: scriptedRouter({ '停': { kind: 'cancel' } }) })
    await h.orchestrator.onFinalTranscript('任务 A')
    h.orchestrator.onSessionBound('voice-task-1', 'session-a')
    h.orchestrator.onTaskCompleted('voice-task-1', 'A done')
    await h.orchestrator.onFinalTranscript('停')
    expect(h.calls).toContain('stop-playback')
    expect(h.calls.some(call => call.startsWith('cancel:voice-task-1:session-a:'))).toBe(true)
    expect(h.orchestrator.state.interruptedSpeech).toEqual([])
  })

  it('never interrupts when nothing is being announced', async () => {
    const { calls, orchestrator } = recorder()
    await orchestrator.onFinalTranscript('任务 A')
    expect(calls).not.toContain('stop-playback')
    expect(orchestrator.state.interruptedSpeech).toEqual([])
  })

  it('lets a custom policy keep the announcement playing', async () => {
    const h = recorder({ shouldInterruptPlayback: () => false })
    await h.orchestrator.onFinalTranscript('任务 A')
    h.orchestrator.onTaskCompleted('voice-task-1', 'A done')
    await h.orchestrator.onFinalTranscript('任务 B')
    expect(h.calls).not.toContain('stop-playback')
    expect(h.calls).toContain('start:voice-task-2:任务 B')
    expect(h.orchestrator.state.interruptedSpeech).toEqual([])
  })
})

describe('VoiceOrchestrator interrupted announcements', () => {
  /** Speak A, barge in, then let the interrupting reply B finish. */
  async function interrupted(harnessOptions: { shouldRespeak?: () => boolean } = {}) {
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
    const orchestrator = new VoiceOrchestrator({ effects, ...harnessOptions })
    await orchestrator.onFinalTranscript('任务 A')
    orchestrator.onTaskCompleted('voice-task-1', 'A done')
    orchestrator.onBargeIn()
    // The shell reports the cancelled playback as a terminal voice event.
    orchestrator.onSpeakDone('voice-task-1')
    return { calls, orchestrator }
  }

  it('does not re-announce right after the interruption', async () => {
    const { calls, orchestrator } = await interrupted()
    expect(calls).toContain('stop-playback')
    expect(orchestrator.state.interruptedSpeech).toEqual(['voice-task-1'])
    expect(calls.filter(call => call === 'speak:voice-task-1:A done')).toHaveLength(1)
  })

  it('re-announces the interrupted result once the new reply finished', async () => {
    const { calls, orchestrator } = await interrupted()
    await orchestrator.onFinalTranscript('任务 B')
    orchestrator.onTaskCompleted('voice-task-2', 'B done')
    expect(calls).toContain('speak:voice-task-2:B done')
    expect(orchestrator.state.interruptedSpeech).toEqual(['voice-task-1'])
    orchestrator.onSpeakDone('voice-task-2')
    expect(calls.filter(call => call === 'speak:voice-task-1:A done')).toHaveLength(2)
    expect(orchestrator.state.interruptedSpeech).toEqual([])
    expect(orchestrator.state.tasks.tasks.find(task => task.taskId === 'voice-task-1')?.phase).toBe('SPEAKING')
    orchestrator.onSpeakDone('voice-task-1')
    expect(orchestrator.state.tasks.tasks.find(task => task.taskId === 'voice-task-1')?.phase).toBe('DONE')
  })

  it('waits until nothing else is waiting before re-announcing', async () => {
    const { calls, orchestrator } = await interrupted()
    await orchestrator.onFinalTranscript('任务 B')
    await orchestrator.onFinalTranscript('任务 C')
    orchestrator.onTaskCompleted('voice-task-2', 'B done')
    orchestrator.onTaskCompleted('voice-task-3', 'C done')
    orchestrator.onSpeakDone('voice-task-2')
    expect(orchestrator.state.interruptedSpeech).toEqual(['voice-task-1'])
    orchestrator.onSpeakDone('voice-task-3')
    expect(calls.filter(call => call === 'speak:voice-task-1:A done')).toHaveLength(2)
  })

  it('drops an interrupted result the policy rejects', async () => {
    const { calls, orchestrator } = await interrupted({ shouldRespeak: () => false })
    await orchestrator.onFinalTranscript('任务 B')
    orchestrator.onTaskCompleted('voice-task-2', 'B done')
    orchestrator.onSpeakDone('voice-task-2')
    expect(calls.filter(call => call === 'speak:voice-task-1:A done')).toHaveLength(1)
    expect(orchestrator.state.interruptedSpeech).toEqual([])
  })

  it('discards interrupted results on an explicit stop', async () => {
    const { orchestrator } = await interrupted()
    orchestrator.stopShortcut()
    expect(orchestrator.state.interruptedSpeech).toEqual([])
  })
})

describe('VoiceOrchestrator renderer announcements', () => {
  it('announces a reply the renderer produced outside the task pool', () => {
    const { calls, orchestrator } = harness()

    orchestrator.announceReply('给你背一首静夜思')

    expect(calls).toEqual(['speak:reply-1:给你背一首静夜思'])
    expect(orchestrator.state.speaking).toBe('reply-1')
    // The reply has no task, so no task phase is projected for it.
    expect(orchestrator.state.tasks.tasks).toEqual([])
  })

  it('interrupts a renderer announcement for a new task and re-announces it after the reply', async () => {
    const { calls, orchestrator } = harness()

    orchestrator.announceReply('给你背一首静夜思')
    await orchestrator.onFinalTranscript('给我看一下天气')
    orchestrator.onSpeakDone('reply-1')

    expect(calls).toContain('stop-playback')
    expect(orchestrator.state.interruptedSpeech).toEqual(['reply-1'])
    orchestrator.onTaskCompleted('voice-task-1', '今天晴')
    orchestrator.onSpeakDone('voice-task-1')

    expect(calls.filter(call => call === 'speak:reply-1:给你背一首静夜思')).toHaveLength(2)
    expect(orchestrator.state.interruptedSpeech).toEqual([])
  })

  it('drops everything on an explicit playback cancel', async () => {
    const { calls, orchestrator } = harness()

    orchestrator.announceReply('给你背一首静夜思')
    await orchestrator.onFinalTranscript('给我看一下天气')
    orchestrator.cancelPlayback()

    expect(calls).toContain('stop-playback')
    expect(orchestrator.state.interruptedSpeech).toEqual([])
    expect(orchestrator.state.speaking).toBeUndefined()
    expect(orchestrator.state.queuedSpeech).toEqual([])
  })
})
