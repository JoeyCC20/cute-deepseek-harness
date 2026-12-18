/** Task-result delivery: markers, the shape rule, cleanup, urgency and resume. */
import { describe, expect, it } from 'vitest'
import {
  buildSteerPrompt, buildTaskPrompt, cleanForSpeech, detectUrgency, fillReason, isChatter,
  maxUrgency, opensWithChatter, parseTaskDelivery, prefixLongWait, remainingSpeech, retryAnswer,
  routeHint,
} from '../src/voice/task-delivery.ts'
import { parseVoiceContract, type VoiceContract } from '../src/voice/voice-contract.ts'

const contract = parseVoiceContract({
  contractPrompt: '收尾要求',
  contextPrompt: '此前结论：\n{context}',
  contextResults: 2,
  markers: { delivery: 'pixies:delivery', urgency: 'pixies:urgency' },
  deliveryValues: ['speakable', 'raw'],
  urgencyValues: ['now', 'next', 'idle'],
  urgencyLexicon: ['先', '立即', '马上', '现在', '赶紧', '尽快', '着急', '急'],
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
  retry: { accept: ['重试', '再试一次', '要', '好'], reject: ['不用', '算了'] },
  clean: { maxSentences: 2, maxChars: 40, urlReplacement: '链接' },
  resume: { charsPerSecond: 4.5, minRemainingChars: 8 },
  chatter: { prefixes: ['你好', '哈喽'], maxChars: 10, reply: '你好，我在。' },
  routing: {
    taskVerbs: ['查', '搜', '打开', '下载', '运行', '写文件', '改代码'],
    externalWords: ['今天', '最新', '实时', '天气'],
    chatVerbs: ['念一首', '背一首', '读一首', '讲个', '解释', '翻译', '写一段'],
    chatMaxChars: 24,
  },
}) as VoiceContract

describe('parseTaskDelivery', () => {
  it('reads the markers a task appended and strips them', () => {
    expect(parseTaskDelivery('今天晴。\n<<pixies:delivery=speakable>>\n<<pixies:urgency=now>>', contract))
      .toEqual({ text: '今天晴。', delivery: 'speakable', urgency: 'now', marked: true })
  })

  it('falls back to the shape rule and the default urgency without markers', () => {
    expect(parseTaskDelivery('今天晴。', contract))
      .toEqual({ text: '今天晴。', delivery: 'speakable', urgency: 'next', marked: false })
    expect(parseTaskDelivery('- 一\n- 二\n- 三', contract).delivery).toBe('raw')
    expect(parseTaskDelivery('见 https://example.com 详情', contract).delivery).toBe('raw')
  })

  it('ignores a marker value the contract does not accept', () => {
    const parsed = parseTaskDelivery('今天晴。<<pixies:delivery=whatever>><<pixies:urgency=soon>>', contract)
    expect(parsed).toEqual({ text: '今天晴。', delivery: 'speakable', urgency: 'next', marked: false })
  })
})

describe('cleanForSpeech', () => {
  it('removes markdown, links and bullets, and keeps at most the configured sentences', () => {
    expect(cleanForSpeech('## 结论\n- **一**项\n- 二项\n\n第三句。', contract)).toBe('结论。一项。')
    expect(cleanForSpeech('详见 https://example.com 的说明。', contract)).toBe('详见 链接 的说明。')
    expect(cleanForSpeech('`code` 与 [文字](https://x.dev) 都保留文字。', contract))
      .toBe('code 与 文字 都保留文字。')
  })

  it('truncates a result that is still too long', () => {
    const cleaned = cleanForSpeech('一二三四五六七八九十'.repeat(6), contract)
    expect(cleaned.length).toBeLessThanOrEqual(41)
    expect(cleaned.endsWith('…')).toBe(true)
  })
})

describe('urgency', () => {
  it('raises the floor only for wording that asks for immediacy', () => {
    expect(detectUrgency('先告诉我天气', contract)).toBe('now')
    expect(detectUrgency('看一下天气', contract)).toBeUndefined()
  })

  it('never lets the weaker of two urgencies win', () => {
    expect(maxUrgency('idle', 'now')).toBe('now')
    expect(maxUrgency('next', undefined)).toBe('next')
    expect(maxUrgency(undefined, undefined)).toBe('next')
    expect(maxUrgency('idle', 'next')).toBe('next')
  })
})

describe('retryAnswer', () => {
  it('accepts and rejects only whole configured phrases', () => {
    expect(retryAnswer(' 重试 ', contract.retry)).toBe('accept')
    expect(retryAnswer('算了', contract.retry)).toBe('reject')
    expect(retryAnswer('重试一下天气', contract.retry)).toBeUndefined()
  })
})

describe('remainingSpeech', () => {
  it('resumes at the sentence boundary the announcement had reached', () => {
    expect(remainingSpeech('第一句。第二句。第三句。', 1000, contract)).toBe('第二句。第三句。')
  })

  it('returns the whole announcement before anything was spoken', () => {
    expect(remainingSpeech('第一句。第二句。', 0, contract)).toBe('第一句。第二句。')
  })

  it('gives up when too little is left to be worth resuming', () => {
    expect(remainingSpeech('第一句。第二句。', 4000, contract)).toBeUndefined()
  })
})

describe('chatter', () => {
  it('answers short small talk directly and leaves a longer instruction alone', () => {
    expect(isChatter('你好', contract)).toBe(true)
    expect(isChatter('哈喽等一会儿吧', contract)).toBe(true)
    expect(isChatter('哈喽，帮我查一下今天的天气', contract)).toBe(false)
    expect(isChatter('看一下今天的天气', contract)).toBe(false)
  })

  it('still recognizes the opener of a long utterance, so it can be routed', () => {
    expect(opensWithChatter('哈喽，帮我查一下今天的天气', contract)).toBe(true)
    expect(opensWithChatter('看一下今天的天气', contract)).toBe(false)
  })
})

describe('routeHint', () => {
  it('reads a tool or external-data signal as a task', () => {
    for (const text of ['查一下今天的天气', '打开设置页', '帮我改代码', '看 https://example.com 的说明', '运行 npm test']) {
      expect(routeHint(text, contract), text).toBe('task')
    }
  })

  it('reads a short pure-conversation request as chat', () => {
    for (const text of ['读一首诗', '再读一首', '念一首李白的', '讲个笑话', '解释一下什么是闭包']) {
      expect(routeHint(text, contract), text).toBe('chat')
    }
  })

  it('leaves anything it cannot classify to the classifier', () => {
    for (const text of ['它跑完了吗', '帮我看看这个', '帮我处理一下', '嗯']) {
      expect(routeHint(text, contract), text).toBe('unknown')
    }
  })

  it('lets a task signal win over a chat signal', () => {
    expect(routeHint('读一首诗然后查一下今天的天气', contract)).toBe('task')
  })

  it('refuses to call a long utterance small talk', () => {
    expect(routeHint(`解释一下${'很长的一段话'.repeat(8)}`, contract)).toBe('unknown')
  })
})

describe('prefixLongWait', () => {
  it('prefixes only a result that took longer than the configured threshold', () => {
    expect(prefixLongWait('今天晴。', 29_000, contract)).toBe('今天晴。')
    expect(prefixLongWait('今天晴。', 30_000, contract)).toBe('久等了，今天晴。')
  })
})

describe('prompts and phrases', () => {
  it('appends the contract to an instruction, for a start and for a steer', () => {
    expect(buildTaskPrompt('查天气', contract)).toBe('查天气\n\n收尾要求')
    expect(buildSteerPrompt('改成上海', contract)).toBe('改成上海\n\n收尾要求')
  })

  it('fills the failure reason into the configured phrase', () => {
    expect(fillReason(contract.phrases.failure, '超时')).toBe('任务没跑成：超时。要重试吗？')
  })
})
