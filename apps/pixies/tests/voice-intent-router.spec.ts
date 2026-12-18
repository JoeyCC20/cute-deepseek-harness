import { describe, expect, it, vi } from 'vitest'
import { parseVoiceContract, type VoiceContract } from '../src/voice/voice-contract.ts'
import { IntentRouter } from '../src/voice/intent-router.ts'
import { looksAmbiguous, matchesCancelPhrase } from '../src/voice/types.ts'
import type { ModelDecision } from '../src/voice/types.ts'

const answer = vi.fn(async (_text: string): Promise<ModelDecision> => ({ kind: 'answer', text: '' }))

describe('rule predicates', () => {
  it('matches standalone cancel commands', () => {
    for (const t of ['停', '停止', '取消', '停一下', '取消吧', '别做了', '算了', 'stop', 'cancel', 'Cancel!']) {
      expect(matchesCancelPhrase(t), t).toBe(true)
    }
  })
  it('does not fire on ordinary words starting with 停', () => {
    for (const t of ['停车场在哪', '停留时间', '帮我查一下取消政策', '把停止按钮改成蓝色']) {
      expect(matchesCancelPhrase(t), t).toBe(false)
    }
  })
  it('marks references as ambiguous', () => {
    expect(looksAmbiguous('它跑完了吗')).toBe(true)
    expect(looksAmbiguous('刚才那个结果呢')).toBe(true)
    expect(looksAmbiguous('查一下今天的天气')).toBe(false)
  })
  it('leaves small talk to the chatter rule, not to the model', () => {
    for (const text of ['哈喽等一会儿吧', '你好', '看一下今天的天气', '任务 A']) {
      expect(looksAmbiguous(text), text).toBe(false)
    }
  })
})

describe('IntentRouter', () => {
  it('dispatches obvious tasks with zero model calls', async () => {
    const model = vi.fn(answer)
    const r = await new IntentRouter({ model }).route('  查一下今天的天气  ')
    expect(r).toEqual({
      intent: { kind: 'spawn', text: '查一下今天的天气' }, via: 'rule', rule: 'default', modelCalls: 0,
    })
    expect(model).not.toHaveBeenCalled()
  })

  it('cancels on an explicit phrase without the model', async () => {
    const model = vi.fn(answer)
    const r = await new IntentRouter({ model }).route('停一下')
    expect(r.intent).toEqual({ kind: 'cancel', source: 'phrase' })
    expect(r.via).toBe('rule')
    expect(model).not.toHaveBeenCalled()
  })

  it('never spawns an empty task', async () => {
    const r = await new IntentRouter().route('   ')
    expect(r.intent).toEqual({ kind: 'answer', text: '' })
  })
})

describe('rule tiers with a contract', () => {
  const contract = parseVoiceContract({
    contractPrompt: '收尾要求',
    contextPrompt: '此前结论：\n{context}',
    contextResults: 2,
    markers: { delivery: 'pixies:delivery', urgency: 'pixies:urgency' },
    deliveryValues: ['speakable', 'raw'],
    urgencyValues: ['now', 'next', 'idle'],
    urgencyLexicon: ['先'],
    timeoutSeconds: 10,
    longWaitSeconds: 30,
    phrases: {
      timeout: '还在处理', failure: '失败：{reason}', queueNotice: '插播',
      dispatch: '我需要查一下，请稍等',
      longWait: '久等了',
      retryAccepted: '好的', retryRejected: '放下',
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

  it('dispatches a strong task signal without calling a model', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({ kind: 'spawn', text }))
    const routed = await new IntentRouter({ model, contract }).route('查一下今天的天气')

    expect(routed).toMatchObject({ via: 'rule', rule: 'task', modelCalls: 0 })
    expect(routed.intent).toEqual({ kind: 'spawn', text: '查一下今天的天气' })
    expect(model).not.toHaveBeenCalled()
  })

  it('lets the classifier write the reply for a pure conversation', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({
      kind: 'answer', text, reply: '床前明月光…',
    }))
    const routed = await new IntentRouter({ model, contract }).route('读一首诗')

    expect(routed).toMatchObject({ via: 'model', rule: 'classifier', modelCalls: 1 })
    expect(routed.intent).toEqual({ kind: 'answer', text: '读一首诗', direct: true, reply: '床前明月光…' })
  })

  it('respects a classifier that still wants a background task', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({ kind: 'spawn', text }))
    const routed = await new IntentRouter({ model, contract }).route('读一首诗')

    expect(routed.intent).toEqual({ kind: 'spawn', text: '读一首诗' })
  })

  it('sends an undecided utterance to the classifier instead of guessing', async () => {
    const model = vi.fn(async (): Promise<ModelDecision> => ({ kind: 'answer', text: '好的' }))
    const routed = await new IntentRouter({ model, contract }).route('帮我看看这个')

    expect(routed).toMatchObject({ via: 'model', rule: 'classifier' })
    expect(model).toHaveBeenCalledTimes(1)
  })

  it('reports which rule decided', async () => {
    const seen: string[] = []
    const router = new IntentRouter({
      contract,
      model: async (): Promise<ModelDecision> => ({ kind: 'answer', text: '好的' }),
      onDecision: (decision) => { seen.push(`${decision.via}:${decision.rule}`) },
    })
    await router.route('停一下')
    await router.route('你好')
    await router.route('查一下今天的天气')
    await router.route('读一首诗')

    expect(seen).toEqual(['rule:cancel', 'rule:chatter', 'rule:task', 'model:classifier'])
  })

  it('hands the instruction to the front line when the classifier wrote no reply', async () => {
    // A timed-out classifier answers with the instruction and no reply; reading
    // that back to the user left the request unanswered forever.
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({ kind: 'answer', text }))
    const routed = await new IntentRouter({ model, contract }).route('读一首诗')

    expect(routed.intent).toEqual({ kind: 'answer', text: '读一首诗' })
    expect(routed.intent).not.toHaveProperty('direct')
  })

  it('falls back safely when no classifier is configured', async () => {
    const chat = await new IntentRouter({ contract }).route('读一首诗')
    expect(chat.intent).toEqual({ kind: 'answer', text: '读一首诗' })
    const undecided = await new IntentRouter({ contract }).route('帮我处理一下')
    expect(undecided.intent).toEqual({ kind: 'spawn', text: '帮我处理一下' })
    // A reference needs context, so it stays with the front line.
    const reference = await new IntentRouter({ contract }).route('它跑完了吗')
    expect(reference.intent).toEqual({ kind: 'answer', text: '它跑完了吗' })
  })
})

describe('model fallback and shortcut', () => {
  it('calls the model once for an ambiguous follow-up', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({ kind: 'spawn', text }))
    const router = new IntentRouter({ model })
    const r = await router.route('它跑完了吗')
    expect(r.via).toBe('model')
    expect(r.modelCalls).toBe(1)
    expect(r.intent).toEqual({ kind: 'spawn', text: '它跑完了吗' })
    expect(router.modelCalls).toBe(1)
  })

  it('attributes a model cancel to source=model', async () => {
    const model = vi.fn(async (): Promise<ModelDecision> => ({ kind: 'cancel', taskId: 't1' }))
    const r = await new IntentRouter({ model }).route('刚才那个不要了')
    expect(r.intent).toEqual({ kind: 'cancel', source: 'model', taskId: 't1' })
  })

  it('answers from the front line when no model is configured', async () => {
    const r = await new IntentRouter().route('它是什么')
    expect(r.intent).toEqual({ kind: 'answer', text: '它是什么' })
    expect(r.via).toBe('rule')
  })

  it('answers small talk from the contract without calling a model', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({ kind: 'answer', text }))
    const contract = parseVoiceContract({
      contractPrompt: '收尾要求',
      contextPrompt: '此前结论：\n{context}',
      contextResults: 2,
      markers: { delivery: 'pixies:delivery', urgency: 'pixies:urgency' },
      deliveryValues: ['speakable', 'raw'],
      urgencyValues: ['now', 'next', 'idle'],
      urgencyLexicon: ['先'],
      timeoutSeconds: 10,
      longWaitSeconds: 30,
      phrases: {
        timeout: '还在处理', failure: '失败：{reason}', queueNotice: '插播',
        dispatch: '我需要查一下，请稍等', longWait: '久等了',
        retryAccepted: '好的', retryRejected: '放下',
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
    const routed = await new IntentRouter({ model, contract }).route('哈喽等一会儿吧')

    expect(routed.via).toBe('rule')
    expect(model).not.toHaveBeenCalled()
    expect(routed.intent).toEqual({
      kind: 'answer', text: '哈喽等一会儿吧', direct: true, reply: '你好，我在。',
    })
  })

  it('speaks the classifier\'s own answer instead of prompting the front line again', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({
      kind: 'answer', text, reply: '我在。',
    }))
    const routed = await new IntentRouter({ model }).route('它跑完了吗')

    expect(routed.via).toBe('model')
    expect(routed.intent).toEqual({ kind: 'answer', text: '它跑完了吗', direct: true, reply: '我在。' })
  })

  it('supports a deterministic shortcut stop', async () => {
    const model = vi.fn(answer)
    const router = new IntentRouter({ model })
    const r = router.stopShortcut('t9')
    expect(r.intent).toEqual({ kind: 'cancel', source: 'shortcut', taskId: 't9' })
    expect(r.via).toBe('shortcut')
    expect(model).not.toHaveBeenCalled()
    expect(router.modelCalls).toBe(0)
  })
})
