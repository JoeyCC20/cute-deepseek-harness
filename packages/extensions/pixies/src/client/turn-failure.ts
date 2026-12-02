/**
 * Shared `turn/end` failure reader. A turn that fails before producing an
 * `assistant/message` leaves both the conversation feed and a voice task
 * follower without a visible result, so both read the same wire error text.
 * @module @deepseek-ai/dsh-pixies/client/turn-failure
 */

/**
 * Read a failed turn's reason from a `turn/end` wire payload.
 * @param data - the `turn/end` event body.
 * @returns the failure message, or undefined for a normal/aborted turn.
 */
export function turnFailureText(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const reason: unknown = Reflect.get(data, 'reason')
  if (typeof reason !== 'object' || reason === null || Reflect.get(reason, 'kind') !== 'error') return undefined
  const error: unknown = Reflect.get(reason, 'error')
  const message: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'message') : undefined
  return typeof message === 'string' && message !== '' ? message : undefined
}
