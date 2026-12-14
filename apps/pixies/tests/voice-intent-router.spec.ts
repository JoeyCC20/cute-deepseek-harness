import { describe, expect, it, vi } from 'vitest'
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
  it('marks small talk as needing the model, and leaves real instructions to the rule', () => {
    // Dispatching these by rule sent a greeting to a background task session.
    for (const text of ['哈喽等一会儿吧', '你好', '谢谢啦', 'hi there']) {
      expect(looksAmbiguous(text), text).toBe(true)
    }
    for (const text of ['看一下今天的天气', '查天气', '任务 A']) {
      expect(looksAmbiguous(text), text).toBe(false)
    }
  })
})

describe('IntentRouter', () => {
  it('dispatches obvious tasks with zero model calls', async () => {
    const model = vi.fn(answer)
    const r = await new IntentRouter({ model }).route('  查一下今天的天气  ')
    expect(r).toEqual({ intent: { kind: 'spawn', text: '查一下今天的天气' }, via: 'rule', modelCalls: 0 })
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

  it('never spawns a background task for small talk', async () => {
    const model = vi.fn(async (text: string): Promise<ModelDecision> => ({ kind: 'answer', text }))
    const routed = await new IntentRouter({ model }).route('哈喽等一会儿吧')
    expect(routed.via).toBe('model')
    expect(routed.intent).toEqual({ kind: 'answer', text: '哈喽等一会儿吧' })
    // Without a model the front line answers; it must not become a task.
    const fallback = await new IntentRouter().route('哈喽等一会儿吧')
    expect(fallback.intent).toEqual({ kind: 'answer', text: '哈喽等一会儿吧' })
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
