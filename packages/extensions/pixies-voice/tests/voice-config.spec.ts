import { describe, expect, it } from 'vitest'
import { Config, inject, name } from '../src/index.ts'
import {
  resolveArbiter, resolveAsr, resolveBackendModel, resolveBargeIn,
  resolveConcurrency, resolveFrontModel, resolveSpecs, resolveTts, resolveVad,
} from '../src/config.ts'
import { FRONT_DISPATCH_SECTION, frontDispatchPrompt } from '../src/front-prompt.ts'

describe('plugin identity', () => {
  it('names the bundle row and declares its service dependency', () => {
    expect(name).toBe('pixies-voice')
    expect(inject).toEqual(['systemPrompt'])
    expect(FRONT_DISPATCH_SECTION).toBe('pixies-voice:front-dispatch')
  })
})

describe('Config schema', () => {
  it('materializes every default through the schema, including nested groups', () => {
    const config = Config({})
    expect(config.enabled).toBe(true)
    expect(config.asr?.provider).toBe('sherpa-onnx')
    expect(config.tts?.provider).toBe('local-piper')
    expect(config.tts?.remoteStreamFormat).toBe('pcm')
    expect(config.vad?.minSpeechMs).toBe(150)
    expect(config.bargeIn?.turnPolicy).toBe('spawn')
    expect(config.bargeIn?.cancelScope).toBe('turn')
    expect(config.bargeIn?.cancelSources).toEqual(['phrase', 'model', 'shortcut'])
    expect(config.concurrency?.maxConcurrentTasks).toBe(3)
    expect(config.concurrency?.overflowPolicy).toBe('queue')
    expect(config.arbiter?.speechTtlMs).toBe(60_000)
    expect(config.front?.apiKeyRef).toBe('')
  })

  it('keeps an explicit override while defaulting the rest of its group', () => {
    const config = Config({ concurrency: { maxConcurrentTasks: 5 } })
    expect(config.concurrency?.maxConcurrentTasks).toBe(5)
    expect(config.concurrency?.overflowPolicy).toBe('queue')
  })
})

describe('explicit Spec resolution', () => {
  it('resolves the agreed v2 defaults from an empty config', () => {
    const specs = resolveSpecs({})
    expect(specs.enabled).toBe(true)
    expect(resolveAsr()).toEqual({
      provider: 'sherpa-onnx',
      remote: { baseURL: '', model: '', apiKeyRef: '' },
    })
    expect(resolveTts().provider).toBe('local-piper')
    expect(resolveVad().threshold).toBe(0.5)
    expect(specs.bargeIn.turnPolicy).toBe('spawn')
    expect(specs.bargeIn.cancelSources).toEqual(['phrase', 'model', 'shortcut'])
    expect(specs.concurrency).toEqual({ maxConcurrentTasks: 3, overflowPolicy: 'queue' })
    expect(specs.arbiter).toEqual({ speechTtlMs: 60_000, maxQueue: 16, dedupe: true })
  })

  it('keeps front and backend models fully independent', () => {
    const specs = resolveSpecs({
      front: {
        sessionId: 'session-front',
        provider: 'local-gateway',
        model: 'fast-chat',
        baseURL: 'http://127.0.0.1:8080/v1',
      },
      backend: { provider: 'deepseek', model: 'deepseek-chat', apiKeyRef: 'PIXIES_DEEPSEEK_KEY' },
    })
    expect(specs.front).toEqual({
      sessionId: 'session-front',
      provider: 'local-gateway',
      model: 'fast-chat',
      baseURL: 'http://127.0.0.1:8080/v1',
      apiKeyRef: '',
    })
    expect(resolveBackendModel({ provider: 'deepseek', model: 'deepseek-chat' })).toEqual({
      provider: 'deepseek', model: 'deepseek-chat', baseURL: '', apiKeyRef: '',
    })
    expect(specs.backend.apiKeyRef).toBe('PIXIES_DEEPSEEK_KEY')
    expect(specs.front.provider).not.toBe(specs.backend.provider)
  })

  it('accepts a localhost front model without a credential reference', () => {
    const front = resolveFrontModel({ sessionId: 'session-front', baseURL: 'http://localhost:11434/v1' })
    expect(front.apiKeyRef).toBe('')
    expect(front.baseURL).toContain('localhost')
  })

  it('resolves explicit non-default policies', () => {
    expect(resolveBargeIn({ turnPolicy: 'cancel', cancelScope: 'task', confidenceMs: 250 })
      .cancelScope).toBe('task')
    expect(resolveConcurrency({ overflowPolicy: 'reject' }).overflowPolicy).toBe('reject')
    expect(resolveTts({ provider: 'remote-minimax', remoteVoiceId: 'zh-1' })
      .remote.voiceId).toBe('zh-1')
    expect(resolveArbiter({ dedupe: false }).dedupe).toBe(false)
  })

  it('fails loud on an invalid tunable at the configuration boundary', () => {
    expect(() => resolveConcurrency({ maxConcurrentTasks: 0 })).toThrow(/concurrency\.maxConcurrentTasks/)
    expect(() => resolveVad({ threshold: 2 })).toThrow(/vad\.threshold/)
    expect(() => resolveVad({ endSilenceMs: -1 })).toThrow(/vad\.endSilenceMs/)
    expect(() => resolveBargeIn({ turnPolicy: 'replace' })).toThrow(/bargeIn\.turnPolicy/)
    expect(() => resolveBargeIn({ cancelSources: ['phrase', 'gesture'] })).toThrow(/cancelSources/)
    expect(() => resolveAsr({ provider: 'whisper' })).toThrow(/asr\.provider/)
  })
})

describe('front-line dispatch section', () => {
  it('is effective only for the configured front session', () => {
    const front = resolveFrontModel({ sessionId: 'session-front' })
    expect(frontDispatchPrompt('session-front', front)).toContain('"dispatch"')
    expect(frontDispatchPrompt('session-front', front)).toContain('never wait')
    expect(frontDispatchPrompt('session-task-1', front)).toBe('')
    expect(frontDispatchPrompt('session-front', resolveFrontModel({}))).toBe('')
  })
})
