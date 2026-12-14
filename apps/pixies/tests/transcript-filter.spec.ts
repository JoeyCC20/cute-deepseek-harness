/** Recognizer noise and self-echo filtering. */
import { describe, expect, it } from 'vitest'
import {
  isNoiseTranscript, judgeTranscript, normalizeTranscript,
} from '../src/voice/transcript-filter.ts'

describe('normalizeTranscript', () => {
  it('keeps only letters, digits and CJK', () => {
    expect(normalizeTranscript(' 你好，世界！ Hello-42 ')).toBe('你好世界hello42')
    expect(normalizeTranscript('。。。')).toBe('')
  })
})

describe('isNoiseTranscript', () => {
  it('rejects blank text and bare hallucinated interjections', () => {
    for (const text of ['', '   ', '嗯', '嗯。', ' 啊 ', '哦哦', '呃', '额']) {
      expect(isNoiseTranscript(text)).toBe(true)
    }
  })

  it('keeps real utterances, including ones that merely start with an interjection', () => {
    for (const text of ['嗯好的', '查一下天气', '好', '嗯 帮我订个会议室']) {
      expect(isNoiseTranscript(text)).toBe(false)
    }
  })
})

describe('judgeTranscript', () => {
  it('treats blank text as an echo', () => {
    expect(judgeTranscript('  ', '任意播报')).toEqual({ echo: true, novel: '' })
  })

  it('passes everything through when nothing is being announced', () => {
    expect(judgeTranscript('查一下天气', undefined)).toEqual({ echo: false, novel: '查一下天气' })
    expect(judgeTranscript('好', '')).toEqual({ echo: false, novel: '好' })
  })

  it('treats a transcript contained in the announcement as an echo', () => {
    expect(judgeTranscript('任务已经完成', '任务已经完成，结果如下'))
      .toEqual({ echo: true, novel: '' })
    expect(judgeTranscript('完成', '任务已经完成')).toEqual({ echo: true, novel: '' })
  })

  it('treats a misheard tail of the announcement as an echo', () => {
    // Only "成啦" is new, which is too little to act on.
    expect(judgeTranscript('任务已经完成啦', '任务已经完成')).toEqual({ echo: true, novel: '' })
    expect(judgeTranscript('停', '任务已经完成')).toEqual({ echo: true, novel: '' })
  })

  it('passes an instruction merged into the announcement', () => {
    // The span starts at the character that bridges the two voices, so "成另外…" is new.
    const verdict = judgeTranscript('任务已经完成，另外帮我查一下天气', '任务已经完成')
    expect(verdict).toEqual({ echo: false, novel: '成另外帮我查一下天气' })
  })

  it('passes a transcript that carries only new content', () => {
    expect(judgeTranscript('帮我查天气', '任务已经完成')).toEqual({ echo: false, novel: '帮我查天气' })
  })
})
