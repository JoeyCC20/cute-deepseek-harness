/**
 * The machine-only markers a task reply may carry. Main owns their names (they
 * live in the voice contract), so the client strips them from what it shows
 * without hardcoding a convention of its own.
 * @module @deepseek-ai/dsh-pixies/client/delivery-markers
 */

/** The marker names main configured; unknown means nothing is stripped. */
export interface PixiesDeliveryMarkers {
  readonly delivery: string
  readonly urgency: string
}

let markers: PixiesDeliveryMarkers | undefined

/**
 * Record the marker names main relays once the voice bridge is up.
 * @param value - the configured names, or undefined to stop stripping.
 */
export function setDeliveryMarkers(value: PixiesDeliveryMarkers | undefined): void {
  markers = value
}

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Remove every configured marker from one text.
 * @param text - a task reply as the session reported it.
 * @returns the text without markers, trimmed.
 */
export function stripDeliveryMarkers(text: string): string {
  if (markers === undefined) return text
  const pattern = new RegExp(`<<(?:${escape(markers.delivery)}|${escape(markers.urgency)})=[^>\\n]*>>`, 'giu')
  return text.replace(pattern, '').replace(/\n{3,}/gu, '\n\n').trim()
}
