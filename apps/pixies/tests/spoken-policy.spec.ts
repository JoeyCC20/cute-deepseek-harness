/** Spoken policy: failures, rate limits and system payloads collapse to one phrase. */
import { describe, expect, it } from 'vitest'
import { FAILURE_UTTERANCE, isFailureNotice, spokenUtterance } from '../src/voice/spoken-policy.ts'

describe('isFailureNotice', () => {
  it('recognizes an HTTP status in front of a provider payload', () => {
    expect(isFailureNotice('429: {"code":"1305","message":"The service may be temporarily overloaded, please try again later"}')).toBe(true)
    expect(isFailureNotice('400: {"type":"error"}')).toBe(true)
    expect(isFailureNotice('503：服务繁忙')).toBe(true)
  })

  it('recognizes a bare JSON error envelope', () => {
    expect(isFailureNotice('{"type":"error","error":{"type":"invalid_request_error","message":"unknown model"}}')).toBe(true)
    expect(isFailureNotice('  {"code":"1305","message":"overloaded"}')).toBe(true)
  })

  it('recognizes failure vocabulary in prose', () => {
    expect(isFailureNotice('rate limit exceeded, please retry')).toBe(true)
    expect(isFailureNotice('Authentication Fails, Your api key is invalid')).toBe(true)
    expect(isFailureNotice('client api: session/prompt failed: Failed to fetch')).toBe(true)
    expect(isFailureNotice('语音输入失败: speech helper exited')).toBe(true)
    expect(isFailureNotice('接口报错，请稍后再试')).toBe(true)
  })

  it('leaves an ordinary reply alone', () => {
    expect(isFailureNotice('上海今天多云，气温 12 到 18 度。')).toBe(false)
    expect(isFailureNotice('The answer is 42.')).toBe(false)
    expect(isFailureNotice('')).toBe(false)
  })
})

describe('spokenUtterance', () => {
  it('replaces a failure payload with the short phrase', () => {
    expect(spokenUtterance('429: {"code":"1305","message":"overloaded"}')).toBe(FAILURE_UTTERANCE)
    expect(FAILURE_UTTERANCE).toBe('出错啦')
  })

  it('passes an ordinary reply through unchanged', () => {
    expect(spokenUtterance('上海今天多云。')).toBe('上海今天多云。')
  })
})
