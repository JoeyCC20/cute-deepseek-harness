/**
 * Semantic routing seam for follow-up utterances. v2 deliberately always
 * creates a fresh task session, but the interface is reserved here so P3 can
 * route a follow-up onto an existing session without reshaping the registry.
 * @module apps/pixies/voice/task-router
 */

/** One task a follow-up may be routed back to. */
export interface TaskRoutingCandidate {
  readonly taskId: string
  readonly sessionId: string
  readonly summary: string
}

export interface TaskRoutingRequest {
  readonly text: string
  readonly tasks: readonly TaskRoutingCandidate[]
}

export type TaskRoutingDecision =
  /** v2 default: `sessions.create()` for every task. */
  | { readonly kind: 'new-session' }
  /** Append the follow-up to an existing task session. */
  | { readonly kind: 'append'; readonly sessionId: string }
  /**
   * Fork an existing task session. `sessions.fork()` only accepts a boundary at
   * or after the first `turn/end`, so a task that is still running cannot be
   * forked into a session that already holds its result.
   */
  | { readonly kind: 'fork'; readonly sessionId: string; readonly atSeq: number }

/** Service-definition side; P3 supplies the semantic implementation. */
export interface TaskRouter {
  route(request: TaskRoutingRequest): Promise<TaskRoutingDecision>
}

/** The v2 implementation: one `sessions.create()` per task, no reuse. */
export class CreateOnlyTaskRouter implements TaskRouter {
  /** v2 ignores every candidate: each task gets a fresh `sessions.create()`. */
  route(_request: TaskRoutingRequest): Promise<TaskRoutingDecision> {
    return Promise.resolve({ kind: 'new-session' })
  }
}
