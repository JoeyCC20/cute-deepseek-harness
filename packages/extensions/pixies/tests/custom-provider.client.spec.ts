/** Custom-provider drafts: validation order and the profile they store. */
import { describe, expect, it } from 'vitest'
import {
  customProviderIssue, customProviderProfile, isPixiesProviderApi, PIXIES_PROVIDER_APIS,
  type PixiesCustomProviderDraft,
} from '../src/client/custom-provider.ts'

const DRAFT: PixiesCustomProviderDraft = {
  route: 'my-gateway',
  displayName: '',
  baseURL: 'https://api.example.com/v1',
  api: 'openai-completions',
  model: 'gpt-4o-mini',
  apiKey: 'sk-test',
}

describe('isPixiesProviderApi', () => {
  it('accepts every supported protocol and nothing else', () => {
    for (const api of PIXIES_PROVIDER_APIS) expect(isPixiesProviderApi(api)).toBe(true)
    expect(isPixiesProviderApi('openai-chat')).toBe(false)
    expect(isPixiesProviderApi('')).toBe(false)
  })
})

describe('customProviderIssue', () => {
  it('accepts a complete draft', () => {
    expect(customProviderIssue(DRAFT)).toBeNull()
  })

  it('requires a lowercase slug route id', () => {
    expect(customProviderIssue({ ...DRAFT, route: 'My Gateway' })).toBe('route')
    expect(customProviderIssue({ ...DRAFT, route: '-leading' })).toBe('route')
    expect(customProviderIssue({ ...DRAFT, route: '' })).toBe('route')
    expect(customProviderIssue({ ...DRAFT, route: ' my-gateway ' })).toBeNull()
  })

  it('refuses a route the provider directory already lists', () => {
    expect(customProviderIssue(DRAFT, ['minimax-cn', 'my-gateway'])).toBe('route-taken')
    expect(customProviderIssue(DRAFT, ['minimax-cn'])).toBeNull()
  })

  it('requires an absolute http(s) endpoint', () => {
    expect(customProviderIssue({ ...DRAFT, baseURL: 'api.example.com' })).toBe('baseURL')
    expect(customProviderIssue({ ...DRAFT, baseURL: 'ftp://api.example.com' })).toBe('baseURL')
    expect(customProviderIssue({ ...DRAFT, baseURL: '' })).toBe('baseURL')
  })

  it('requires a supported protocol and a model id', () => {
    expect(customProviderIssue({ ...DRAFT, api: 'openai-chat' })).toBe('api')
    expect(customProviderIssue({ ...DRAFT, model: '  ' })).toBe('model')
  })

  it('reports the first issue in field order', () => {
    expect(customProviderIssue({ ...DRAFT, route: 'BAD', baseURL: 'nope' })).toBe('route')
  })
})

describe('customProviderProfile', () => {
  it('stores the endpoint, protocol and one model with a per-model key reference', () => {
    expect(customProviderProfile(DRAFT)).toEqual({
      baseURL: 'https://api.example.com/v1',
      api: 'openai-completions',
      apiKeyEnv: 'PIXIES_MY_GATEWAY_GPT_4O_MINI_API_KEY',
      models: [{ id: 'gpt-4o-mini', name: 'gpt-4o-mini' }],
    })
  })

  it('keeps a display name and falls back to the route reference without a key', () => {
    expect(customProviderProfile({ ...DRAFT, displayName: 'My gateway', apiKey: '' })).toEqual({
      displayName: 'My gateway',
      baseURL: 'https://api.example.com/v1',
      api: 'openai-completions',
      apiKeyEnv: 'MY_GATEWAY_API_KEY',
      models: [{ id: 'gpt-4o-mini', name: 'gpt-4o-mini' }],
    })
  })

  it('trims the values it stores', () => {
    const profile = customProviderProfile({
      ...DRAFT, route: ' my-gateway ', baseURL: ' https://api.example.com/v1 ', model: ' gpt-4o-mini ',
    })
    expect(profile.baseURL).toBe('https://api.example.com/v1')
    expect(profile.models).toEqual([{ id: 'gpt-4o-mini', name: 'gpt-4o-mini' }])
  })
})
