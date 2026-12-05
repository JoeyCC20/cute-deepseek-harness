/**
 * Draft validation and settings shape for a user-defined provider route. A
 * custom route is a plain `llm-pi-ai` profile: an endpoint, a wire protocol and
 * at least one model, plus the credential reference its requests resolve.
 * @module @deepseek-ai/dsh-pixies/client/custom-provider
 */

import { deriveCredentialRef, modelCredentialRef } from './models.ts'

/** Wire protocols a pi-ai route can speak. */
export const PIXIES_PROVIDER_APIS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
] as const

/** One protocol a custom route can speak. */
export type PixiesProviderApi = (typeof PIXIES_PROVIDER_APIS)[number]

/** One custom-provider form as the settings window holds it. */
export interface PixiesCustomProviderDraft {
  readonly route: string
  readonly displayName: string
  readonly baseURL: string
  readonly api: string
  readonly model: string
  readonly apiKey: string
}

/** Why one draft cannot be stored yet. */
export type PixiesCustomProviderIssue = 'route' | 'route-taken' | 'baseURL' | 'api' | 'model'

/**
 * The `providers.<route>` value one draft stores. It stays a plain JSON record
 * so the Host's path-addressed settings write accepts it unchanged.
 */
export type PixiesCustomProviderProfile = {
  [key: string]: string | { id: string; name: string }[]
}

/** A route id stays a lowercase slug: it becomes a settings key and an env-style reference. */
const ROUTE = /^[a-z0-9][a-z0-9-]{0,63}$/u

/** An endpoint must be an absolute http(s) URL without whitespace. */
const ENDPOINT = /^https?:\/\/\S+$/iu

/**
 * Narrow one form value to a supported protocol.
 * @param value - the selected protocol.
 * @returns whether the value is a protocol a route can speak.
 */
export function isPixiesProviderApi(value: string): value is PixiesProviderApi {
  return (PIXIES_PROVIDER_APIS as readonly string[]).includes(value)
}

/**
 * Validate one draft before it reaches the Host, which refuses a broken
 * profile outright instead of storing half of it.
 * @param draft - the form values.
 * @param taken - route ids the provider directory already lists.
 * @returns the first issue, or null when the draft can be stored.
 */
export function customProviderIssue(
  draft: PixiesCustomProviderDraft,
  taken: readonly string[] = [],
): PixiesCustomProviderIssue | null {
  const route = draft.route.trim()
  if (!ROUTE.test(route)) return 'route'
  if (taken.includes(route)) return 'route-taken'
  if (!ENDPOINT.test(draft.baseURL.trim())) return 'baseURL'
  if (!isPixiesProviderApi(draft.api)) return 'api'
  if (draft.model.trim() === '') return 'model'
  return null
}

/**
 * Build the `llm-pi-ai` profile one draft stores. A typed key is referenced per
 * model, so two routes advertising the same model id never share one; a draft
 * without a key falls back to the route's conventional environment reference.
 * @param draft - a draft that passed {@link customProviderIssue}.
 * @returns the settings value for `providers.<route>`.
 */
export function customProviderProfile(draft: PixiesCustomProviderDraft): PixiesCustomProviderProfile {
  const route = draft.route.trim()
  const model = draft.model.trim()
  const displayName = draft.displayName.trim()
  return {
    ...(displayName === '' ? {} : { displayName }),
    baseURL: draft.baseURL.trim(),
    api: draft.api,
    apiKeyEnv: draft.apiKey.trim() === '' ? deriveCredentialRef(route) : modelCredentialRef(route, model),
    models: [{ id: model, name: model }],
  }
}
