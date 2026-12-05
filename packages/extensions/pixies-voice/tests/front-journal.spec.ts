/** Host-side journal: durable result summaries without waking the front line. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { OrchestrationSpecs } from '../src/config.ts'
import { PixiesVoiceFrontJournal } from '../src/front-journal.ts'

const FRONT_ID: SessionId = 'front-line' as SessionId
const SPECS: OrchestrationSpecs = {
  maxConcurrentTasks: 3, overflowPolicy: 'queue',
  maxQueue: 16, speechTtlMs: 60_000, dedupe: true,
}

interface Appended {
  readonly type: string
  readonly data: unknown
  readonly intent: unknown
}

function fixture(origin = 'root') {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const appended: Appended[] = []
  const session = {
    header: { origin },
    append: (type: string, data: unknown, intent: unknown) => {
      appended.push({ type, data, intent })
      return { seq: 41 }
    },
  }
  ctx.provide('agents', {
    get: (id: SessionId) => id === FRONT_ID ? { session } : undefined,
  })
  return { ctx, appended }
}

async function journal(ctx: Context): Promise<PixiesVoiceFrontJournal> {
  await ctx.plugin(PixiesVoiceFrontJournal, { specs: SPECS })
  return ctx.pixiesVoiceFrontJournal
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

describe('PixiesVoiceFrontJournal.appendFrontMessage', () => {
  it('writes one durable user/message with surfaceOp append and no turn', async () => {
    const { ctx, appended } = fixture()
    const service = await journal(ctx)
    expect(service.appendFrontMessage(FRONT_ID, '  [任务 t1 完成] 天气晴  ')).toBe(41)
    expect(appended).toHaveLength(1)
    expect(appended[0]?.type).toBe('user/message')
    expect(field(appended[0]?.intent, 'surfaceOp')).toBe('append')
    const data = appended[0]?.data
    expect(field(data, 'source')).toEqual({ kind: 'pixies-voice-result' })
    const content = field(data, 'content')
    const first = Array.isArray(content) ? field(content, '0') : undefined
    expect(field(first, 'text')).toBe('[任务 t1 完成] 天气晴')
  })

  it('rejects an empty or oversized summary before touching the session', async () => {
    const { ctx, appended } = fixture()
    const service = await journal(ctx)
    for (const text of ['', '   ', 'x'.repeat(4097)]) {
      expect(() => service.appendFrontMessage(FRONT_ID, text)).toThrow(RemoteError)
    }
    expect(appended).toEqual([])
  })

  it('rejects a session no live root owns', async () => {
    const { ctx, appended } = fixture()
    const service = await journal(ctx)
    expect(() => service.appendFrontMessage('missing' as SessionId, '天气晴')).toThrow(RemoteError)
    expect(appended).toEqual([])
  })

  it('refuses to journal into a subagent session', async () => {
    const { ctx, appended } = fixture('subagent')
    const service = await journal(ctx)
    expect(() => service.appendFrontMessage(FRONT_ID, '天气晴')).toThrow(RemoteError)
    expect(appended).toEqual([])
  })
})

describe('PixiesVoiceFrontJournal.getOrchestrationSpecs', () => {
  it('returns the non-secret Specs the deployment mounted with', async () => {
    const { ctx } = fixture()
    const service = await journal(ctx)
    expect(service.getOrchestrationSpecs()).toEqual(SPECS)
  })

  it('reflects deployment-specific limits instead of a hardcoded default', async () => {
    const { ctx } = fixture()
    const custom = { ...SPECS, maxConcurrentTasks: 7, overflowPolicy: 'reject' as const, maxQueue: 4 }
    await ctx.plugin(PixiesVoiceFrontJournal, { specs: custom })
    expect(ctx.pixiesVoiceFrontJournal.getOrchestrationSpecs()).toEqual(custom)
  })
})
