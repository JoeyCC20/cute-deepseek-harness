/** Layer-1 delivery: urgency tiers, the queued notice with resume, timeout and retry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IntentRouter } from '../src/voice/intent-router.ts'
import { SpeechArbiter } from '../src/voice/speech-arbiter.ts'
import { VoiceOrchestrator, type VoiceSideEffects } from '../src/voice/voice-orchestrator.ts'
import { parseVoiceContract, type VoiceContract } from '../src/voice/voice-contract.ts'

const contract = parseVoiceContract({
  contractPrompt: '收尾要求',
  contextPrompt: '此前结论：\n{context}',
  contextResults: 2,
  markers: { delivery: 'pixies:delivery', urgency: 'pixies:urgency' },
  deliveryValues: ['speakable', 'raw'],
  urgencyValues: ['now', 'next', 'idle'],
  urgencyLexicon: ['先', '立即'],
  timeoutSeconds: 10,
  longWaitSeconds: 30,
  phrases: {
    timeout: '还在处理，结束后告诉你',
    failure: '任务没跑成：{reason}。要重试吗？',
    queueNotice: '新任务的结果回来了，我先把这条说完',
    dispatch: '我需要查一下，请稍等',
    longWait: '久等了',
    retryAccepted: '好的，我再试一次',
    retryRejected: '好的，那先放下',
  },
  retry: { accept: ['重试'], reject: ['算了'] },
  clean: { maxSentences: 2, maxChars: 120, urlReplacement: '链接' },
  resume: { charsPerSecond: 4.5, minRemainingChars: 8 },
  chatter: { prefixes: ['你好', '哈喽'], maxChars: 10, reply: '你好，我在。' },
  routing: {
    taskVerbs: ['查', '搜', '打开', '下载', '运行', '写文件', '改代码'],
    externalWords: ['今天', '最新', '实时', '天气'],
    chatVerbs: ['念一首', '背一首', '读一首', '讲个', '解释', '翻译', '写一段'],
    chatMaxChars: 24,
  },
}) as VoiceContract

interface Recorder {
  readonly calls: string[]
  readonly orchestrator: VoiceOrchestrator
  readonly clock: { now: number }
}

function harness(): Recorder {
  const calls: string[] = []
  const clock = { now: 1_000 }
  const effects: VoiceSideEffects = {
    startTask: (taskId, text) => { calls.push(`start:${taskId}:${text}`) },
    cancelSession: (taskId, sessionId, source) => { calls.push(`cancel:${taskId}:${sessionId}:${source}`) },
    steerTask: (taskId, sessionId, text) => { calls.push(`steer:${taskId}:${sessionId}:${text}`) },
    speak: (taskId, summary) => { calls.push(`speak:${taskId}:${summary}`) },
    stopPlayback: () => { calls.push('stop-playback') },
    appendUserMessage: (text) => { calls.push(`journal:${text}`) },
    answer: (text) => { calls.push(`answer:${text}`) },
  }
  const orchestrator = new VoiceOrchestrator({
    effects,
    contract,
    intents: new IntentRouter({ contract }),
    arbiter: new SpeechArbiter({ now: () => clock.now, contract }),
    now: () => clock.now,
  })
  return { calls, orchestrator, clock }
}

async function spawnTask(run: Recorder, instruction: string): Promise<string> {
  await run.orchestrator.onFinalTranscript(instruction)
  const started = run.calls.find(call => call.startsWith('start:'))
  const taskId = started?.split(':')[1] ?? ''
  run.orchestrator.onSessionBound(taskId, 'session-1')
  return taskId
}

afterEach(() => { vi.useRealTimers() })

describe('delivery of a completed task', () => {
  it('speaks the declared line and keeps the whole result in the journal', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查天气')
    // The dispatch notice is still speaking, so the result waits behind it.
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.onTaskCompleted(taskId, '今天晴。\n<<pixies:delivery=speakable>>\n<<pixies:urgency=next>>')

    expect(run.calls).toContain(`speak:${taskId}:今天晴。`)
    expect(run.calls).toContain(`journal:[任务 ${taskId} 完成] 今天晴。\n<<pixies:delivery=speakable>>\n<<pixies:urgency=next>>`)
    run.orchestrator.dispose()
  })

  it('cleans a result the task declared raw before speaking it', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.onTaskCompleted(taskId, '## 结论\n- **一**项\n- 二项\n<<pixies:delivery=raw>>')

    expect(run.calls).toContain(`speak:${taskId}:结论。一项。`)
    run.orchestrator.dispose()
  })

  it('drops an idle result while something else is being announced', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.announceReply('正在播报一条很长的回复')
    run.orchestrator.onTaskCompleted(taskId, '顺带一提。<<pixies:urgency=idle>>')

    expect(run.calls.some(call => call.startsWith(`speak:${taskId}`))).toBe(false)
    expect(run.calls.some(call => call.startsWith(`journal:[任务 ${taskId}`))).toBe(true)
    run.orchestrator.dispose()
  })

  it('barges in for a result whose instruction demanded immediacy', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '先告诉我天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.announceReply('正在播报一条很长的回复')
    run.calls.length = 0
    run.orchestrator.onTaskCompleted(taskId, '今天晴。<<pixies:urgency=idle>>')

    expect(run.calls[0]).toBe('stop-playback')
    expect(run.calls).toContain(`speak:${taskId}:今天晴。`)
    run.orchestrator.dispose()
  })
})

describe('dispatch and long waits', () => {
  it('says so the moment an instruction is dispatched to a background task', async () => {
    const run = harness()
    await spawnTask(run, '查一下今天的天气')

    expect(run.calls).toContain('speak:voice-notice-1:我需要查一下，请稍等')
    run.orchestrator.dispose()
  })

  it('does not say it for an answer that needs no background task', async () => {
    const run = harness()
    await run.orchestrator.onFinalTranscript('你好')

    expect(run.calls).toEqual(['speak:reply-1:你好，我在。'])
    run.orchestrator.dispose()
  })

  it('prefixes a result that took long with the configured apology', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查一下今天的天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.clock.now += 31_000
    run.orchestrator.onTaskCompleted(taskId, '今天晴。<<pixies:delivery=speakable>>')

    expect(run.calls).toContain(`speak:${taskId}:久等了，今天晴。`)
    run.orchestrator.dispose()
  })

  it('leaves a prompt result alone', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查一下今天的天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.clock.now += 5_000
    run.orchestrator.onTaskCompleted(taskId, '今天晴。<<pixies:delivery=speakable>>')

    expect(run.calls).toContain(`speak:${taskId}:今天晴。`)
    run.orchestrator.dispose()
  })
})

describe('a direct answer', () => {
  it('is announced as it is and never prompts the front line', async () => {
    const run = harness()
    await run.orchestrator.onFinalTranscript('你好')

    expect(run.calls).toEqual(['speak:reply-1:你好，我在。'])
    expect(run.calls.some(call => call.startsWith('answer:'))).toBe(false)
    run.orchestrator.dispose()
  })
})

describe('the queued notice', () => {
  it('says so, continues the interrupted announcement, then announces the result', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.announceReply('第一句。第二句。第三句。')
    run.clock.now += 1000
    run.calls.length = 0
    run.orchestrator.onTaskCompleted(taskId, '今天晴。')

    // The arbiter speaks one item at a time, so the rest waits for its turn.
    expect(run.calls[0]).toBe('stop-playback')
    expect(run.calls[1]).toBe('speak:notice-1:新任务的结果回来了，我先把这条说完')
    expect(run.calls).not.toContain(`speak:${taskId}:今天晴。`)

    run.orchestrator.onSpeakDone('notice-1')
    // The announcement continues where it stopped; it is never spoken again whole.
    expect(run.calls).toContain('speak:reply-1:第二句。第三句。')
    expect(run.calls).not.toContain('speak:reply-1:第一句。第二句。第三句。')

    run.orchestrator.onSpeakDone('reply-1')
    expect(run.calls).toContain(`speak:${taskId}:今天晴。`)
    run.orchestrator.dispose()
  })
})

describe('timeout and retry', () => {
  it('reports a task that is still running after the configured timeout', async () => {
    vi.useFakeTimers()
    const run = harness()
    await spawnTask(run, '查天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    vi.advanceTimersByTime(10_000)

    expect(run.calls).toContain('speak:voice-notice-2:还在处理，结束后告诉你')
    run.orchestrator.dispose()
  })

  it('offers a retry after a failure and re-runs the task when it is accepted', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.onTaskFailed(taskId, '网络断了')

    expect(run.calls).toContain('speak:voice-notice-2:任务没跑成：网络断了。要重试吗？')
    await run.orchestrator.onFinalTranscript('重试')
    run.orchestrator.onSpeakDone('voice-notice-2')

    expect(run.calls).toContain('speak:voice-notice-3:好的，我再试一次')
    expect(run.calls.filter(call => call.startsWith('start:voice-task-'))).toHaveLength(2)
    run.orchestrator.dispose()
  })

  it('drops the offer when the user declines it', async () => {
    const run = harness()
    const taskId = await spawnTask(run, '查天气')
    run.orchestrator.onSpeakDone('voice-notice-1')
    run.orchestrator.onTaskFailed(taskId, '网络断了')
    await run.orchestrator.onFinalTranscript('算了')
    run.orchestrator.onSpeakDone('voice-notice-2')

    expect(run.calls).toContain('speak:voice-notice-3:好的，那先放下')
    expect(run.calls.filter(call => call.startsWith('start:voice-task-'))).toHaveLength(1)
    run.orchestrator.dispose()
  })
})
