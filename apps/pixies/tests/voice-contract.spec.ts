/** The voice contract: complete parsing, field-wise override merging and loading. */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  loadVoiceContract, mergeVoiceContract, parseVoiceContract, type VoiceContract,
} from '../src/voice/voice-contract.ts'

const complete = {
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
  retry: { accept: ['重试'], reject: ['不用'] },
  clean: { maxSentences: 2, maxChars: 120, urlReplacement: '链接' },
  resume: { charsPerSecond: 4.5, minRemainingChars: 8 },
  chatter: { prefixes: ['你好', '哈喽'], maxChars: 10, reply: '你好，我在。' },
  routing: {
    taskVerbs: ['查', '搜', '打开', '下载', '运行', '写文件', '改代码'],
    externalWords: ['今天', '最新', '实时', '天气'],
    chatVerbs: ['念一首', '背一首', '读一首', '讲个', '解释', '翻译', '写一段'],
    chatMaxChars: 24,
  },
}

function write(dir: string, name: string, value: unknown): string {
  const path = join(dir, name)
  writeFileSync(path, JSON.stringify(value))
  return path
}

describe('parseVoiceContract', () => {
  it('reads a complete configuration', () => {
    expect(parseVoiceContract(complete)).toEqual(complete)
  })

  it('refuses a payload with any missing or unusable field', () => {
    for (const [key] of Object.entries(complete)) {
      const partial = Object.fromEntries(Object.entries(complete).filter(([name]) => name !== key))
      expect(parseVoiceContract(partial), key).toBeUndefined()
    }
    expect(parseVoiceContract({ ...complete, timeoutSeconds: 0 })).toBeUndefined()
    expect(parseVoiceContract({ ...complete, urgencyLexicon: [] })).toBeUndefined()
    expect(parseVoiceContract({ ...complete, deliveryValues: ['speakable', 'bogus'] })).toBeUndefined()
    expect(parseVoiceContract({ ...complete, markers: { delivery: 'pixies:delivery' } })).toBeUndefined()
    expect(parseVoiceContract('nope')).toBeUndefined()
  })
})

describe('mergeVoiceContract', () => {
  it('replaces only the fields the override sets', () => {
    const base = parseVoiceContract(complete) as VoiceContract
    const merged = mergeVoiceContract(base, { timeoutSeconds: 30, phrases: { timeout: '稍等' } })
    expect(merged.timeoutSeconds).toBe(30)
    expect(merged.phrases.timeout).toBe('稍等')
    expect(merged.phrases.failure).toBe(base.phrases.failure)
    expect(merged.retry).toEqual(base.retry)
  })

  it('keeps the base for unusable fields and for a payload that is not an object', () => {
    const base = parseVoiceContract(complete) as VoiceContract
    expect(mergeVoiceContract(base, { timeoutSeconds: -1, retry: { accept: 'x' } })).toEqual(base)
    expect(mergeVoiceContract(base, null)).toEqual(base)
  })
})

describe('loadVoiceContract', () => {
  it('layers the user override on the repository file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pixies-contract-'))
    const repositoryPath = write(dir, 'repo.json', complete)
    const userPath = write(dir, 'user.json', { timeoutSeconds: 5 })
    expect(loadVoiceContract({ repositoryPath, userPath })?.timeoutSeconds).toBe(5)
  })

  it('reads the repository file alone when there is no override', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pixies-contract-'))
    const repositoryPath = write(dir, 'repo.json', complete)
    expect(loadVoiceContract({ repositoryPath, userPath: join(dir, 'missing.json') }))
      .toEqual(parseVoiceContract(complete))
  })

  it('returns undefined when the repository file is missing or unusable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pixies-contract-'))
    expect(loadVoiceContract({
      repositoryPath: join(dir, 'missing.json'),
      userPath: join(dir, 'missing.json'),
    })).toBeUndefined()
    const broken = write(dir, 'broken.json', { ...complete, timeoutSeconds: 'soon' })
    expect(loadVoiceContract({ repositoryPath: broken, userPath: join(dir, 'missing.json') }))
      .toBeUndefined()
  })
})
