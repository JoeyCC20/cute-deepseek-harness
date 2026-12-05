/**
 * Front-line session resolution shared by the event follow, the prompt sender,
 * the model gateway and the result-summary append. A background voice task or a
 * settings connectivity probe creates its own session, which the host catalog
 * can report as `current`, so every front-line caller needs a way to keep those
 * sessions out of the pick.
 * @module @deepseek-ai/dsh-pixies/client/front-session
 */

import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Sessions a front-line caller must never resolve to. */
export type PixiesSessionExclusion = (sessionId: SessionId) => boolean

/**
 * Pick the session the character follows: an explicit shell choice, then the
 * catalog's own current preference, then the first host-listed session. A
 * preference that is no longer listed cannot strand the follow on a dead id.
 * @param state - the sessions list snapshot.
 * @param preferred - the shell's chosen session, when it has one.
 * @param exclude - sessions that must never be picked, such as the background
 * voice task sessions that feed their own transcript rows under a task id.
 * @returns the followed session id, or undefined while no eligible session exists.
 */
export function pickPixiesSessionId(
  state: SessionListState,
  preferred?: SessionId,
  exclude?: PixiesSessionExclusion,
): SessionId | undefined {
  const eligible = (id: SessionId | undefined): id is SessionId =>
    id !== undefined && state.ids.includes(id) && exclude?.(id) !== true
  if (eligible(preferred)) return preferred
  if (eligible(state.current)) return state.current
  return state.ids.find(id => exclude?.(id) !== true)
}

/** The subset of `BroadcastChannel` one front-line hint needs. */
interface PixiesBroadcastChannel {
  readonly postMessage: (message: SessionId | undefined) => void
  readonly addEventListener: (
    type: 'message',
    listener: (event: { readonly data: SessionId | undefined }) => void,
  ) => void
  readonly removeEventListener: (
    type: 'message',
    listener: (event: { readonly data: SessionId | undefined }) => void,
  ) => void
  readonly close: () => void
}

/** The constructor shape the hint reads from the global scope. */
interface PixiesBroadcastChannelConstructor {
  new (name: string): PixiesBroadcastChannel
}

/** One cross-window transport carrying the front-line hint. */
export interface PixiesFrontLineTransport {
  readonly post: (id: SessionId | undefined) => void
  readonly listen: (listener: (id: SessionId | undefined) => void) => () => void
  readonly close: () => void
}

/**
 * Build the `BroadcastChannel` transport one window uses. Every pixies window
 * shares one origin, so this is how the settings window learns which session the
 * chat window actually follows.
 * @param name - the channel name all windows of one app share.
 * @returns the transport, or undefined where the runtime has no channel.
 */
export function createPixiesFrontLineTransport(name = 'pixies-front-line'): PixiesFrontLineTransport | undefined {
  const scope = globalThis as { readonly BroadcastChannel?: PixiesBroadcastChannelConstructor }
  const Channel = scope.BroadcastChannel
  if (Channel === undefined) return undefined
  const channel = new Channel(name)
  return {
    post: (id) => { channel.postMessage(id) },
    listen: (listener) => {
      const handler = (event: { readonly data: SessionId | undefined }): void => { listener(event.data) }
      channel.addEventListener('message', handler)
      return () => { channel.removeEventListener('message', handler) }
    },
    close: () => { channel.close() },
  }
}

/** The front line other windows publish and this window reads. */
export interface PixiesFrontLineChannel {
  /** Announce this window's front line to every other window. */
  readonly publish: (id: SessionId | undefined) => void
  /** The front line another window announced last, or undefined when none did. */
  readonly read: () => SessionId | undefined
  /** Observe announcements from other windows. */
  readonly subscribe: (listener: () => void) => () => void
  /** Stop listening and close the transport. */
  readonly dispose: () => void
}

/**
 * Wrap one transport into the channel every window shares.
 * @param transport - the cross-window transport; absent keeps a silent channel.
 * @returns a channel that never throws when the runtime has no transport.
 */
export function createPixiesFrontLineChannel(transport?: PixiesFrontLineTransport): PixiesFrontLineChannel {
  let received: SessionId | undefined
  const listeners = new Set<() => void>()
  const off = transport?.listen((id) => {
    if (id === received) return
    received = id
    for (const listener of listeners) listener()
  })
  return {
    publish: (id) => { transport?.post(id) },
    read: () => received,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose: () => {
      off?.()
      listeners.clear()
      transport?.close()
    },
  }
}

/**
 * One front-line target shared by every caller in a window, so they all agree on
 * which session is the front line.
 */
export interface PixiesFollowResolver {
  /** Resolve the target for one catalog snapshot and remember it. */
  readonly resolve: (state: SessionListState, preferred?: SessionId) => SessionId | undefined
  /** The target resolved last, or undefined before the first resolution. */
  readonly target: () => SessionId | undefined
}

/** How one window resolves its front line. */
export interface PixiesFollowResolverOptions {
  /** Sessions that must never become the front line. */
  readonly exclude?: PixiesSessionExclusion
  /**
   * The front line another window follows. It outranks this window's own guess,
   * so the settings window applies a model to the session the chat window shows
   * instead of to whichever session this window happened to resolve first.
   */
  readonly hint?: () => SessionId | undefined
  /** Runs whenever the resolved target changes. */
  readonly onTarget?: (id: SessionId | undefined) => void
}

/**
 * Create the sticky front-line target of one window.
 *
 * Stickiness is the point: any window can create a session, and a session that
 * merely appears in the catalog must never take over the front line — a
 * settings connectivity probe would otherwise answer inside the chat dialog.
 * Only an explicit choice, another window's announced front line, a changed
 * catalog preference, or the loss of the previous target moves the target.
 * @param options - exclusions, the cross-window hint, and the change callback.
 * @returns the resolver every front-line caller in this window shares.
 */
export function createPixiesFollowResolver(options: PixiesFollowResolverOptions = {}): PixiesFollowResolver {
  const { exclude, hint, onTarget } = options
  let previous: SessionId | undefined
  let lastCurrent: SessionId | undefined
  const eligible = (state: SessionListState, id: SessionId | undefined): SessionId | undefined =>
    id !== undefined && state.ids.includes(id) && exclude?.(id) !== true ? id : undefined
  return {
    resolve: (state, preferred) => {
      const explicit = eligible(state, preferred)
      const hinted = eligible(state, hint?.())
      const current = eligible(state, state.current)
      const chosen = explicit
        ?? hinted
        ?? (current !== undefined && current !== lastCurrent ? current : undefined)
        ?? eligible(state, previous)
        ?? current
        ?? state.ids.find(id => exclude?.(id) !== true)
      lastCurrent = state.current
      if (chosen !== previous) {
        previous = chosen
        onTarget?.(chosen)
      }
      return chosen
    },
    target: () => previous,
  }
}
