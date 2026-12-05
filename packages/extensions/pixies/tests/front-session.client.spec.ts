/** Front-line session resolution: preference order, stickiness and cross-window hints. */
import { describe, expect, it } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  createPixiesFollowResolver, createPixiesFrontLineChannel, createPixiesFrontLineTransport,
  pickPixiesSessionId, type PixiesFrontLineTransport,
} from '../src/client/front-session.ts'

const FRONT: SessionId = 'session-front' as SessionId
const TASK: SessionId = 'session-task' as SessionId
const OTHER: SessionId = 'session-other' as SessionId
const PROBE: SessionId = 'session-probe' as SessionId

function list(ids: readonly SessionId[], current?: SessionId): SessionListState {
  return { ids: [...ids], byId: {}, current, phase: 'ready', projectionsBySession: {} }
}

const isTask = (id: SessionId): boolean => id === TASK

/** One in-memory transport standing in for a `BroadcastChannel`. */
interface FakeTransport extends PixiesFrontLineTransport {
  readonly posted: (SessionId | undefined)[]
  /** Deliver one announcement as another window would. */
  readonly deliver: (id: SessionId | undefined) => void
}

function fakeTransport(): FakeTransport {
  const posted: (SessionId | undefined)[] = []
  const listeners = new Set<(id: SessionId | undefined) => void>()
  return {
    posted,
    post: (id) => { posted.push(id) },
    listen: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close: () => { listeners.clear() },
    deliver: (id) => { for (const listener of [...listeners]) listener(id) },
  }
}

describe('pickPixiesSessionId', () => {
  it('prefers the shell selection while it is still listed', () => {
    expect(pickPixiesSessionId(list([FRONT, OTHER], FRONT), OTHER)).toBe(OTHER)
  })

  it('falls back to the catalog preference, then to the first listed session', () => {
    expect(pickPixiesSessionId(list([FRONT, OTHER], OTHER))).toBe(OTHER)
    expect(pickPixiesSessionId(list([FRONT, OTHER]))).toBe(FRONT)
  })

  it('ignores a preference that is no longer listed', () => {
    expect(pickPixiesSessionId(list([FRONT], FRONT), OTHER)).toBe(FRONT)
  })

  it('returns undefined while no session exists', () => {
    expect(pickPixiesSessionId(list([]))).toBeUndefined()
  })

  it('never resolves to an excluded task session the catalog reports as current', () => {
    expect(pickPixiesSessionId(list([FRONT, TASK], TASK), undefined, isTask)).toBe(FRONT)
  })

  it('never resolves to an excluded task session the shell selected', () => {
    expect(pickPixiesSessionId(list([TASK, FRONT], TASK), TASK, isTask)).toBe(FRONT)
  })

  it('skips excluded sessions when falling back to list order', () => {
    expect(pickPixiesSessionId(list([TASK, OTHER]), undefined, isTask)).toBe(OTHER)
  })

  it('returns undefined when every listed session is excluded', () => {
    expect(pickPixiesSessionId(list([TASK], TASK), undefined, isTask)).toBeUndefined()
  })
})

describe('createPixiesFollowResolver', () => {
  it('adopts the catalog preference on its first resolution', () => {
    const resolver = createPixiesFollowResolver()
    expect(resolver.resolve(list([FRONT, OTHER], OTHER))).toBe(OTHER)
    expect(resolver.target()).toBe(OTHER)
  })

  it('keeps its target when another window merely adds a session', () => {
    const resolver = createPixiesFollowResolver()
    resolver.resolve(list([FRONT, OTHER], FRONT))
    expect(resolver.resolve(list([PROBE, FRONT, OTHER], FRONT))).toBe(FRONT)
  })

  it('never lets a newly listed session take the front line by list order', () => {
    const resolver = createPixiesFollowResolver()
    resolver.resolve(list([FRONT]))
    expect(resolver.resolve(list([PROBE, FRONT]))).toBe(FRONT)
  })

  it('follows an explicit choice', () => {
    const resolver = createPixiesFollowResolver()
    resolver.resolve(list([FRONT, OTHER], FRONT))
    expect(resolver.resolve(list([FRONT, OTHER], FRONT), OTHER)).toBe(OTHER)
  })

  it('follows a catalog preference that actually changed', () => {
    const resolver = createPixiesFollowResolver()
    resolver.resolve(list([FRONT, OTHER], FRONT))
    expect(resolver.resolve(list([FRONT, OTHER], OTHER))).toBe(OTHER)
  })

  it('re-resolves once its target leaves the catalog', () => {
    const resolver = createPixiesFollowResolver()
    resolver.resolve(list([FRONT, OTHER]))
    expect(resolver.resolve(list([OTHER]))).toBe(OTHER)
    expect(resolver.resolve(list([]))).toBeUndefined()
    expect(resolver.target()).toBeUndefined()
  })

  it('never resolves to an excluded session, even a remembered one', () => {
    const resolver = createPixiesFollowResolver({ exclude: isTask })
    resolver.resolve(list([TASK, FRONT]))
    expect(resolver.resolve(list([TASK, FRONT]))).toBe(FRONT)
    const remembered = createPixiesFollowResolver({ exclude: id => id === PROBE })
    remembered.resolve(list([PROBE, FRONT], PROBE))
    expect(remembered.resolve(list([PROBE, FRONT], PROBE))).toBe(FRONT)
  })

  it('returns undefined while no eligible session exists', () => {
    const resolver = createPixiesFollowResolver({ exclude: isTask })
    expect(resolver.resolve(list([TASK], TASK))).toBeUndefined()
  })

  it('falls back to an unchanged catalog preference once its choice stops being eligible', () => {
    const hidden = new Set<SessionId>()
    const resolver = createPixiesFollowResolver({ exclude: id => hidden.has(id) })
    resolver.resolve(list([FRONT, OTHER], OTHER), FRONT)
    hidden.add(FRONT)
    expect(resolver.resolve(list([FRONT, OTHER], OTHER), FRONT)).toBe(OTHER)
  })

  it('follows the front line another window announced, over its own guess', () => {
    const announced: { id: SessionId | undefined } = { id: undefined }
    const resolver = createPixiesFollowResolver({ hint: () => announced.id })
    resolver.resolve(list([FRONT, OTHER]))
    announced.id = OTHER
    expect(resolver.resolve(list([FRONT, OTHER]))).toBe(OTHER)
  })

  it('ignores an announced front line that is no longer eligible', () => {
    const resolver = createPixiesFollowResolver({ hint: () => TASK, exclude: isTask })
    expect(resolver.resolve(list([TASK, FRONT]))).toBe(FRONT)
  })

  it('reports every target change, and only a change', () => {
    const changes: (SessionId | undefined)[] = []
    const resolver = createPixiesFollowResolver({ onTarget: (id) => { changes.push(id) } })
    resolver.resolve(list([FRONT]))
    resolver.resolve(list([FRONT]))
    resolver.resolve(list([FRONT, OTHER], OTHER))
    expect(changes).toEqual([FRONT, OTHER])
  })
})

describe('createPixiesFrontLineTransport', () => {
  /** Install one fake runtime channel for the duration of `run`. */
  function withRuntimeChannel(run: (posted: unknown[], listeners: Set<(event: { data: SessionId | undefined }) => void>) => void): void {
    const scope = globalThis as { BroadcastChannel?: unknown }
    const original = scope.BroadcastChannel
    const posted: unknown[] = []
    const listeners = new Set<(event: { data: SessionId | undefined }) => void>()
    class FakeChannel {
      postMessage(message: SessionId | undefined): void { posted.push(message) }

      addEventListener(_type: 'message', listener: (event: { data: SessionId | undefined }) => void): void {
        listeners.add(listener)
      }

      removeEventListener(_type: 'message', listener: (event: { data: SessionId | undefined }) => void): void {
        listeners.delete(listener)
      }

      close(): void { listeners.clear() }
    }
    scope.BroadcastChannel = FakeChannel
    try {
      run(posted, listeners)
    } finally {
      if (original === undefined) delete scope.BroadcastChannel
      else scope.BroadcastChannel = original
    }
  }

  it('returns undefined where the runtime has no channel', () => {
    const scope = globalThis as { BroadcastChannel?: unknown }
    const original = scope.BroadcastChannel
    delete scope.BroadcastChannel
    try {
      expect(createPixiesFrontLineTransport()).toBeUndefined()
    } finally {
      if (original !== undefined) scope.BroadcastChannel = original
    }
  })

  it('bridges the runtime channel', () => {
    withRuntimeChannel((posted, listeners) => {
      const transport = createPixiesFrontLineTransport('pixies-test')
      if (transport === undefined) throw new Error('expected a transport')
      const seen: (SessionId | undefined)[] = []
      const off = transport.listen((id) => { seen.push(id) })
      transport.post(FRONT)
      expect(posted).toEqual([FRONT])
      for (const listener of [...listeners]) listener({ data: OTHER })
      expect(seen).toEqual([OTHER])
      off()
      expect(listeners.size).toBe(0)
      transport.close()
      expect(listeners.size).toBe(0)
    })
  })
})

describe('createPixiesFrontLineChannel', () => {
  it('stays silent without a transport', () => {
    const channel = createPixiesFrontLineChannel()
    const off = channel.subscribe(() => { throw new Error('unreachable') })
    channel.publish(FRONT)
    expect(channel.read()).toBeUndefined()
    off()
    channel.dispose()
  })

  it('carries one window announcement to another', () => {
    const transport = fakeTransport()
    const channel = createPixiesFrontLineChannel(transport)
    let notified = 0
    const off = channel.subscribe(() => { notified += 1 })
    channel.publish(FRONT)
    expect(transport.posted).toEqual([FRONT])
    transport.deliver(OTHER)
    transport.deliver(OTHER)
    expect(channel.read()).toBe(OTHER)
    expect(notified).toBe(1)
    // Unsubscribing stops notifications only; the channel keeps listening so a
    // later reader still sees the newest announcement.
    off()
    transport.deliver(FRONT)
    expect(channel.read()).toBe(FRONT)
    expect(notified).toBe(1)
    channel.dispose()
  })

  it('stops listening once disposed', () => {
    const transport = fakeTransport()
    const channel = createPixiesFrontLineChannel(transport)
    channel.dispose()
    transport.deliver(FRONT)
    expect(channel.read()).toBeUndefined()
  })
})
