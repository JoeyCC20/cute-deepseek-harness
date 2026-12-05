/**
 * Claim the forwarded `user-questions/request` waterfall on behalf of the
 * standalone result panel. One display point is visible at a time: panels
 * tagged with a `taskId` queue behind a visible choice instead of rejecting
 * its answer, while a repeated id replaces that task's own slot. Untagged
 * panels keep the legacy single-pending behaviour. Display-only panels are
 * acknowledged at once and never block a waiting choice. Only the panel
 * window mounts this controller.
 * @module @deepseek-ai/dsh-pixies/client/panel-answerer
 */

import { decodePanelDetail, type PixiesPanelPayload } from '@deepseek-ai/dsh-pixies-panel/types'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
} from '@deepseek-ai/dsh-user-questions/types'

/** Minimal shape the panel needs from a forwarded question request. */
export interface PixiesPanelQuestionRequest {
  readonly questions: readonly AskUserQuestionItem[]
}

/** One panel currently rendered in the window. */
export interface PendingPanelQuestion {
  /** Normalized panel payload decoded from the question detail. */
  readonly payload: PixiesPanelPayload
  /** Original request, whose choice questions supply ids and option labels. */
  readonly request: PixiesPanelQuestionRequest
}

/** Immutable view the panel component subscribes to. */
export interface PixiesPanelSnapshot {
  readonly pending: PendingPanelQuestion | undefined
  /** True while a visible choice answer is still awaited. */
  readonly awaitingAnswer: boolean
  /** Panels waiting behind the visible one. */
  readonly queued: number
}

/** Bridge between the remote waterfall and the in-window panel component. */
export interface PixiesPanelController {
  /** Current view for `useSyncExternalStore`-style subscriptions. */
  readonly getSnapshot: () => PixiesPanelSnapshot
  /** Subscribe to panel changes. */
  readonly subscribe: (listener: () => void) => () => void
  /** Claim a panel-owned request; `undefined` means delegate with `next()`. */
  readonly claim: (request: PixiesPanelQuestionRequest) => Promise<AskUserQuestionAnswer> | undefined
  /** Deliver a human answer to the visible choice panel. */
  readonly submit: (answer: AskUserQuestionAnswer) => void
  /** Drop every pending answer, e.g. on plugin teardown. */
  readonly dispose: () => void
}

/** One pending promise the controller owns while a choice is unanswered. */
interface PendingAnswer {
  readonly resolve: (answer: AskUserQuestionAnswer) => void
  readonly reject: (reason: Error) => void
}

/** One slot waiting at the single display point. */
interface PanelEntry {
  /** `task:<id>` for tagged panels; one shared legacy key for untagged ones. */
  readonly key: string
  readonly pending: PendingPanelQuestion
  /** Absent for display-only panels, which were acknowledged on claim. */
  readonly answer: PendingAnswer | undefined
}

/** Untagged panels share one slot, so a new result still supersedes its peer. */
const LEGACY_PANEL_KEY = 'legacy'

/**
 * Create one controller for one panel window.
 * @param onShow - called once per panel that actually becomes visible so the
 * Electron shell can wake the window and start (or skip) its auto-hide timer.
 * @returns the controller.
 */
export function createPixiesPanelController(
  onShow: (payload: PixiesPanelPayload) => void,
): PixiesPanelController {
  const queue: PanelEntry[] = []
  let visible: PanelEntry | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of listeners) listener()
  }
  const remove = (entry: PanelEntry): void => {
    const index = queue.indexOf(entry)
    if (index >= 0) queue.splice(index, 1)
    if (visible === entry) visible = undefined
  }
  const reject = (entry: PanelEntry, reason: string): void => {
    remove(entry)
    entry.answer?.reject(new Error(reason))
  }
  const showNext = (): void => {
    if (visible !== undefined) {
      // The queued count still changed even though the displayed panel did not.
      notify()
      return
    }
    // A choice needs the human. Display-only panels ahead of one were already
    // acknowledged, so they must not hold the single display point.
    const choiceIndex = queue.findIndex(entry => entry.answer !== undefined)
    if (choiceIndex > 0) queue.splice(0, choiceIndex)
    const next = queue.shift()
    if (next === undefined) {
      notify()
      return
    }
    visible = next
    onShow(next.pending.payload)
    notify()
  }

  return {
    getSnapshot: () => ({
      pending: visible?.pending,
      awaitingAnswer: visible?.answer !== undefined,
      queued: queue.length,
    }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    claim: (request) => {
      const payload = decodePanelDetail(request)
      if (payload === undefined) return undefined
      const key = payload.taskId === undefined ? LEGACY_PANEL_KEY : `task:${payload.taskId}`
      const sameKey = visible?.key === key ? visible : queue.find(entry => entry.key === key)
      if (sameKey !== undefined) reject(sameKey, 'superseded by a newer result panel')
      // A display-only panel stays rendered only until the next result arrives.
      if (visible !== undefined && visible.answer === undefined) remove(visible)
      let resolve: ((answer: AskUserQuestionAnswer) => void) | undefined
      let refuse: ((reason: Error) => void) | undefined
      const result = payload.interactive
        ? new Promise<AskUserQuestionAnswer>((accept, deny) => { resolve = accept; refuse = deny })
        : undefined
      const answer = resolve !== undefined && refuse !== undefined ? { resolve, reject: refuse } : undefined
      queue.push({ key, pending: { payload, request }, answer })
      showNext()
      return result ?? Promise.resolve({ answers: [] })
    },
    submit: (value) => {
      const current = visible
      if (current === undefined) return
      visible = undefined
      current.answer?.resolve(value)
      showNext()
    },
    dispose: () => {
      for (const entry of [visible, ...queue]) {
        if (entry !== undefined) reject(entry, 'pixies result panel disposed')
      }
      notify()
      listeners.clear()
    },
  }
}
