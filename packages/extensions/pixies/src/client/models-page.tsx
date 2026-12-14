/**
 * The standalone model-settings page: one card per role (front line and
 * background tasks) with its own provider, model and reasoning effort, plus the
 * API key and connectivity test for the model a card currently shows, and the
 * custom-provider form. The shell persists the two roles; each window applies a
 * role to the sessions it owns.
 * @module @deepseek-ai/dsh-pixies/client/models-page
 */
import { createElement, useEffect, useState, type ChangeEvent, type CSSProperties, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  isPixiesApiKeyValid, modelCredentialRef, type PixiesModelSettings, type PixiesModelState,
} from './models.ts'
import type { PixiesModelChoice, PixiesModelChoicesStore } from './model-choices.ts'
import { customProviderIssue, isPixiesProviderApi, PIXIES_PROVIDER_APIS } from './custom-provider.ts'
import type { PixiesCustomProviderDraft, PixiesCustomProviderIssue } from './custom-provider.ts'
import {
  defaultPixiesMessages, resolvePixiesMessages, type PixiesPanelMessages, type PixiesResolvedMessages,
} from './locale.ts'

const PAGE_STYLE = 'position:fixed;inset:0;width:100vw;height:100vh;overflow:auto;background:#f7f8fa;color:#1f2329;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;font-size:14px;line-height:1.5'
const PAGE: CSSProperties = { boxSizing: 'border-box', minHeight: '100%', padding: '28px 20px 40px' }
const CARD: CSSProperties = {
  boxSizing: 'border-box', maxWidth: 720, margin: '0 auto', padding: '20px 24px 24px',
  background: '#ffffff', border: '1px solid #e4e7ec', borderRadius: 12,
}
const TITLE: CSSProperties = { fontSize: 20, fontWeight: 600, marginBottom: 4 }
const SUBTITLE: CSSProperties = { fontSize: 12, color: '#667085', marginBottom: 24 }
const SECTION: CSSProperties = { fontSize: 13, fontWeight: 600, margin: '20px 0 8px' }
const CURRENT: CSSProperties = {
  fontSize: 13, color: '#344054', background: '#f2f4f7', borderRadius: 8, padding: '8px 12px', margin: '8px 0',
}
const ROW: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }
const LABEL: CSSProperties = { width: 92, flexShrink: 0, fontSize: 13, color: '#475467' }
const INPUT: CSSProperties = {
  flex: 1, minWidth: 0, boxSizing: 'border-box', padding: '6px 10px', fontSize: 13,
  border: '1px solid #d0d5dd', borderRadius: 8, background: '#ffffff', color: '#1f2329',
}
const BUTTON: CSSProperties = {
  padding: '6px 14px', fontSize: 13, borderRadius: 8, border: '1px solid #1570ef',
  background: '#1570ef', color: '#ffffff', cursor: 'pointer',
}
const SECONDARY_BUTTON: CSSProperties = {
  ...BUTTON, border: '1px solid #d0d5dd', background: '#ffffff', color: '#344054',
}
const OK: CSSProperties = { fontSize: 12, color: '#067647', margin: '4px 0 0 100px' }
const NOTE: CSSProperties = { fontSize: 12, color: '#667085', margin: '4px 0 0 100px' }
const ERROR: CSSProperties = { fontSize: 12, color: '#d92d20', margin: '4px 0 0 100px' }
const ACTIONS: CSSProperties = { ...ROW, margin: '20px 0 0 100px' }

const CUSTOM_MODEL_CHOICE = '__pixies_custom_model__'
const FOLLOW_EFFORT = '__pixies_follow_effort__'

/** One role's choices, its key and its connectivity test. */
function PixiesModelRoleCard(props: {
  readonly role: 'front' | 'back'
  readonly copy: PixiesResolvedMessages
  readonly settings: PixiesModelSettings
  readonly state: PixiesModelState
  readonly choices: PixiesModelChoicesStore
  readonly choice: PixiesModelChoice | null
  readonly active: boolean
  readonly onActivate: () => void
}): ReactElement {
  const { copy, settings, state, choices, role, choice, active } = props
  // Derived from the persisted choice until the user toggles it, so a choice
  // that arrives after the first render still reveals its selectors.
  const [followDraft, setFollowDraft] = useState<boolean | null>(null)
  const follow = followDraft ?? choice === null
  const [providerDraft, setProviderDraft] = useState('')
  const [modelDraft, setModelDraft] = useState('')
  const [customDraft, setCustomDraft] = useState<string | null>(null)
  const [effortDraft, setEffortDraft] = useState('')
  const [keyDraft, setKeyDraft] = useState('')
  const [keyInvalid, setKeyInvalid] = useState(false)
  const [providerError, setProviderError] = useState<string | null>(null)

  const providers = state.providers.length > 0
    ? state.providers
    : state.groups.map(group => ({ id: group.id, name: group.name, registered: true }))
  const provider = providers.some(option => option.id === providerDraft)
    ? providerDraft
    : (choice?.provider ?? state.current?.provider ?? providers[0]?.id ?? '')
  const selectedProvider = providers.find(option => option.id === provider)
  const models = state.groups.find(group => group.id === provider)?.models ?? []
  const chosen = choice !== null && choice.provider === provider ? choice : null
  const currentModel = chosen?.model ?? ''
  const currentIsBuiltIn = chosen !== null && models.some(model => model.id === currentModel)
  const modelChoice = modelDraft !== ''
    && (modelDraft === CUSTOM_MODEL_CHOICE || models.some(model => model.id === modelDraft))
    ? modelDraft
    : (chosen !== null && !currentIsBuiltIn
      ? CUSTOM_MODEL_CHOICE
      : (currentIsBuiltIn ? currentModel : (models[0]?.id ?? CUSTOM_MODEL_CHOICE)))
  const customValue = customDraft ?? (chosen !== null && !currentIsBuiltIn ? currentModel : '')
  const model = modelChoice === CUSTOM_MODEL_CHOICE ? customValue.trim() : modelChoice
  const efforts = models.find(option => option.id === model)?.efforts ?? []
  // The front line must answer fast, so it never reasons: the role pins the
  // cheapest level the route offers and shows no selector at all.
  const offEffort = efforts.find(option => option.id === 'off')
  const effort = role === 'front'
    ? (offEffort?.id ?? FOLLOW_EFFORT)
    : (effortDraft !== '' && (effortDraft === FOLLOW_EFFORT || efforts.some(option => option.id === effortDraft))
      ? effortDraft
      : (chosen?.reasoningEffort !== undefined && efforts.some(option => option.id === chosen.reasoningEffort)
        ? chosen.reasoningEffort
        : FOLLOW_EFFORT))
  const frontCannotDisableThinking = role === 'front' && model !== '' && offEffort === undefined
  const busy = state.enabling !== null || state.status === 'selecting' || state.credential.saving
  const inspected = state.credential.ref === modelCredentialRef(provider, model)
  const keyStatus = !inspected
    ? copy.modelLoading
    : state.credential.configured ? copy.keyConfigured : copy.keyMissing
  const keyStateText = model === ''
    ? `${copy.keyModel}: ${provider} · ${copy.keyModelMissing}`
    : `${copy.keyModel}: ${provider} / ${model} · ${copy.keyRef}: ${keyStatus}`

  useEffect(() => {
    // The key belongs to whatever route the card shows, so it is inspected even
    // while the role still follows the deployment default.
    if (active && provider !== '' && model !== '') settings.inspectCredential(provider, model)
  }, [active, provider, model, settings])

  const apply = async (): Promise<void> => {
    if (follow) {
      await choices.save(role, null)
      return
    }
    if (provider === '' || model === '') return
    setProviderError(null)
    // Enabling writes the route's profile, so it must precede the key write
    // that adds the model's reference to that same profile.
    if (selectedProvider !== undefined && !selectedProvider.registered) {
      const failure = await settings.enableProvider(provider)
      if (failure !== null) { setProviderError(failure); return }
    }
    if (keyDraft.trim() !== '') {
      if (!isPixiesApiKeyValid(keyDraft)) { setKeyInvalid(true); return }
      setKeyInvalid(false)
      const saved = await settings.saveCredential(provider, model, keyDraft)
      if (!saved) return
      setKeyDraft('')
    }
    const selection = {
      provider,
      model,
      ...effort === FOLLOW_EFFORT ? {} : { reasoningEffort: effort },
    }
    // The front line owns the followed session, so applying it also installs the
    // deployment default; the background role is applied per task session.
    if (role === 'front') await settings.select(selection)
    await choices.save(role, selection)
  }

  return createElement('div', { 'data-testid': `pixies-role-${role}`, onFocus: props.onActivate, onClick: props.onActivate },
    createElement('div', { style: SECTION }, role === 'front' ? copy.roleFront : copy.roleBack),
    createElement('div', { style: NOTE }, role === 'front' ? copy.roleFrontHint : copy.roleBackHint),
    createElement('div', { style: CURRENT, 'data-testid': `pixies-role-${role}-current` },
      choice === null
        ? copy.followDefault
        : `${choice.provider} / ${choice.model}${choice.reasoningEffort === undefined ? '' : ` · ${choice.reasoningEffort}`}`),
    createElement('div', { style: ROW },
      createElement('label', { style: LABEL, htmlFor: `pixies-role-${role}-follow` }, copy.followDefault),
      createElement('input', {
        id: `pixies-role-${role}-follow`, type: 'checkbox', 'data-testid': `pixies-role-${role}-follow`,
        checked: follow, disabled: busy, style: { flex: 'none' },
        onChange: (event: ChangeEvent<HTMLInputElement>) => { setFollowDraft(event.currentTarget.checked) },
      })),
    // The selectors stay visible even while the role follows the deployment
    // default: hiding them left a fresh install with nothing to choose. Picking
    // anything means "this role gets its own route", so it clears the checkbox.
    createElement('div', null,
      createElement('div', { style: ROW },
        createElement('label', { style: LABEL, htmlFor: `pixies-role-${role}-provider` }, copy.modelProvider),
        createElement('select', {
          id: `pixies-role-${role}-provider`, 'data-testid': `pixies-role-${role}-provider`,
          value: provider, disabled: busy, style: INPUT,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => {
            setProviderDraft(event.currentTarget.value)
            setModelDraft('')
            setCustomDraft(null)
            setEffortDraft('')
            setKeyDraft('')
            setKeyInvalid(false)
            setFollowDraft(false)
          },
        }, ...providers.map(option => createElement('option', {
          key: option.id, value: option.id,
        }, option.registered ? option.name : `${option.name}${copy.providerUnregistered}`)))),
      createElement('div', { style: ROW },
        createElement('label', { style: LABEL, htmlFor: `pixies-role-${role}-model` }, copy.modelSelect),
        createElement('select', {
          id: `pixies-role-${role}-model`, 'data-testid': `pixies-role-${role}-model`,
          value: modelChoice, disabled: busy, style: INPUT,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => {
            setModelDraft(event.currentTarget.value)
            setEffortDraft('')
            setKeyDraft('')
            setKeyInvalid(false)
            setFollowDraft(false)
          },
        },
        ...models.map(option => createElement('option', { key: option.id, value: option.id }, `${option.name} · ${option.id}`)),
        createElement('option', { key: CUSTOM_MODEL_CHOICE, value: CUSTOM_MODEL_CHOICE }, copy.modelCustom))),
      modelChoice === CUSTOM_MODEL_CHOICE
        ? createElement('div', { style: ROW },
          createElement('label', { style: LABEL, htmlFor: `pixies-role-${role}-custom-model` }, copy.modelId),
          createElement('input', {
            id: `pixies-role-${role}-custom-model`, 'data-testid': `pixies-role-${role}-custom-model`,
            'aria-label': copy.modelId, placeholder: copy.modelIdPlaceholder, value: customValue,
            disabled: busy, style: INPUT,
            onChange: (event: ChangeEvent<HTMLInputElement>) => {
              setCustomDraft(event.currentTarget.value)
              setFollowDraft(false)
            },
          }))
        : null,
      role === 'back' && efforts.length > 0
        ? createElement('div', { style: ROW },
          createElement('label', { style: LABEL, htmlFor: `pixies-role-${role}-effort` }, copy.effortLabel),
          createElement('select', {
            id: `pixies-role-${role}-effort`, 'data-testid': `pixies-role-${role}-effort`,
            value: effort, disabled: busy, style: INPUT,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => {
              setEffortDraft(event.currentTarget.value)
              setFollowDraft(false)
            },
          },
          createElement('option', { key: FOLLOW_EFFORT, value: FOLLOW_EFFORT }, copy.effortFollow),
          ...efforts.map(option => createElement('option', { key: option.id, value: option.id }, option.name))))
        : null,
      role === 'front'
        ? createElement('div', { 'data-testid': 'pixies-role-front-thinking', style: frontCannotDisableThinking ? ERROR : NOTE },
          frontCannotDisableThinking ? copy.frontThinkingUnsupported : copy.frontThinkingOff)
        : null,
      providerError !== null
        ? createElement('div', { 'data-testid': `pixies-role-${role}-provider-error`, style: ERROR },
          `${copy.providerEnableFailed}: ${providerError}`)
        : null,
      createElement('div', { style: SECTION }, copy.keySection),
      createElement('div', { style: CURRENT, 'data-testid': `pixies-role-${role}-key-state` },
        active ? keyStateText : copy.modelLoading),
      createElement('div', { style: ROW },
        createElement('label', { style: LABEL, htmlFor: `pixies-role-${role}-key` }, copy.keyInput),
        createElement('input', {
          id: `pixies-role-${role}-key`, type: 'password', 'data-testid': `pixies-role-${role}-key`,
          autoComplete: 'off', placeholder: copy.keyPlaceholder, value: keyDraft,
          disabled: busy || model === '', style: INPUT,
          onChange: (event: ChangeEvent<HTMLInputElement>) => {
            setKeyDraft(event.currentTarget.value)
            setKeyInvalid(false)
            setFollowDraft(false)
          },
        })),
      keyInvalid
        ? createElement('div', { 'data-testid': `pixies-role-${role}-key-invalid`, style: ERROR }, copy.keyInvalid)
        : null,
      state.credential.error !== null && active
        ? createElement('div', { 'data-testid': `pixies-role-${role}-key-error`, style: ERROR }, state.credential.error)
        : null),
    createElement('div', { style: ACTIONS },
      createElement('button', {
        type: 'button', 'data-testid': `pixies-role-${role}-apply`,
        disabled: busy || (!follow && (provider === '' || model === '')), style: BUTTON,
        onClick: () => { void apply() },
      }, state.credential.saving
        ? copy.keySaving
        : state.enabling !== null ? copy.providerEnabling : copy.modelsApply),
      createElement('button', {
        type: 'button', 'data-testid': `pixies-role-${role}-probe`,
        disabled: busy || provider === '' || model === '' || state.probe.status === 'testing',
        style: SECONDARY_BUTTON,
        onClick: () => { void settings.testConnection(provider, model) },
      }, state.probe.status === 'testing' ? copy.probeTesting : copy.probeTest)),
    state.probe.status === 'ok'
      ? createElement('div', { 'data-testid': `pixies-role-${role}-probe-ok`, style: OK }, copy.probeOk)
      : state.probe.status === 'failed'
        ? createElement('div', { 'data-testid': `pixies-role-${role}-probe-failed`, style: ERROR },
          `${copy.probeFailed}: ${state.probe.message ?? ''}`)
        : null,
  )
}

/** A user-defined provider route, which then serves either role. */
function PixiesCustomProviderSection(props: {
  readonly copy: PixiesResolvedMessages
  readonly settings: PixiesModelSettings
  readonly state: PixiesModelState
  readonly taken: readonly string[]
}): ReactElement {
  const { copy, settings, state } = props
  const [draft, setDraft] = useState<PixiesCustomProviderDraft>({
    route: '', displayName: '', baseURL: '', api: PIXIES_PROVIDER_APIS[0], model: '', apiKey: '',
  })
  const [issue, setIssue] = useState<PixiesCustomProviderIssue | null>(null)
  const busy = state.custom.saving || state.custom.probing
  const issueCopy: Record<PixiesCustomProviderIssue, string> = {
    route: copy.customIssueRoute,
    'route-taken': copy.customIssueRouteTaken,
    baseURL: copy.customIssueBaseUrl,
    api: copy.customIssueApi,
    model: copy.customIssueModel,
  }
  const update = (patch: Partial<PixiesCustomProviderDraft>): void => {
    setDraft(current => ({ ...current, ...patch }))
    setIssue(null)
  }
  const canProbe = draft.baseURL.trim() !== '' && isPixiesProviderApi(draft.api)
  const save = async (): Promise<void> => {
    const found = customProviderIssue(draft, props.taken)
    if (found !== null) { setIssue(found); return }
    const failure = await settings.saveCustomProvider(draft)
    if (failure !== null) return
    setDraft(current => ({ ...current, apiKey: '' }))
  }
  const textField = (
    id: string, label: string, placeholder: string, value: string,
    onChange: (value: string) => void, type = 'text',
  ): ReactElement => createElement('div', { style: ROW },
    createElement('label', { style: LABEL, htmlFor: id }, label),
    createElement('input', {
      id, type, 'data-testid': id, 'aria-label': label, placeholder, value,
      autoComplete: type === 'password' ? 'off' : undefined,
      disabled: busy, style: INPUT,
      onChange: (event: ChangeEvent<HTMLInputElement>) => { onChange(event.currentTarget.value) },
    }))

  return createElement('div', null,
    createElement('div', { style: SECTION }, copy.customSection),
    textField('pixies-custom-route', copy.customRoute, copy.customRoutePlaceholder, draft.route,
      (value) => { update({ route: value }) }),
    textField('pixies-custom-display-name', copy.customDisplayName, copy.customDisplayName, draft.displayName,
      (value) => { update({ displayName: value }) }),
    textField('pixies-custom-base-url', copy.customBaseUrl, copy.customBaseUrlPlaceholder, draft.baseURL,
      (value) => { update({ baseURL: value }) }),
    createElement('div', { style: ROW },
      createElement('label', { style: LABEL, htmlFor: 'pixies-custom-api' }, copy.customApi),
      createElement('select', {
        id: 'pixies-custom-api', 'data-testid': 'pixies-custom-api', value: draft.api,
        disabled: busy, style: INPUT,
        onChange: (event: ChangeEvent<HTMLSelectElement>) => { update({ api: event.currentTarget.value }) },
      }, ...PIXIES_PROVIDER_APIS.map(api => createElement('option', { key: api, value: api }, api)))),
    textField('pixies-custom-model', copy.customModel, copy.modelIdPlaceholder, draft.model,
      (value) => { update({ model: value }) }),
    textField('pixies-custom-key', copy.customKey, copy.customKeyPlaceholder, draft.apiKey,
      (value) => { update({ apiKey: value }) }, 'password'),
    issue !== null
      ? createElement('div', { 'data-testid': 'pixies-custom-issue', style: ERROR },
        `${copy.customIssue}: ${issueCopy[issue]}`)
      : null,
    state.custom.message !== null
      ? createElement('div', { 'data-testid': 'pixies-custom-message', style: ERROR }, state.custom.message)
      : null,
    state.custom.discovered.length > 0
      ? createElement('div', { 'data-testid': 'pixies-custom-discovered', style: NOTE },
        `${copy.customDiscovered}: ${state.custom.discovered.join(', ')}`)
      : null,
    createElement('div', { style: ACTIONS },
      createElement('button', {
        type: 'button', 'data-testid': 'pixies-custom-discover',
        disabled: busy || !canProbe, style: SECONDARY_BUTTON,
        onClick: () => { void settings.discoverCustomProvider(draft) },
      }, state.custom.probing ? copy.probeTesting : copy.customDiscover),
      createElement('button', {
        type: 'button', 'data-testid': 'pixies-custom-save', disabled: busy, style: BUTTON,
        onClick: () => { void save() },
      }, state.custom.saving ? copy.customSaving : copy.customSave)),
    createElement('div', { style: NOTE }, copy.customHint),
  )
}

/** The model-settings page body. */
export function PixiesModelsPage(props: {
  readonly copy: PixiesResolvedMessages
  readonly settings: PixiesModelSettings
  readonly choices: PixiesModelChoicesStore
}): ReactElement {
  const [state, setState] = useState<PixiesModelState>(props.settings.getSnapshot())
  const [choices, setChoices] = useState(props.choices.getSnapshot())
  const [activeRole, setActiveRole] = useState<'front' | 'back'>('front')

  useEffect(() => {
    void props.settings.load()
    void props.choices.load()
    const offSettings = props.settings.subscribe(() => { setState(props.settings.getSnapshot()) })
    const offChoices = props.choices.subscribe(() => { setChoices(props.choices.getSnapshot()) })
    return () => { offSettings(); offChoices() }
  }, [props.settings, props.choices])

  const providers = state.providers.length > 0
    ? state.providers
    : state.groups.map(group => ({ id: group.id, name: group.name, registered: true }))

  return createElement('div', { style: PAGE },
    createElement('div', { 'data-testid': 'pixies-models-page', style: CARD },
      createElement('div', { style: TITLE }, props.copy.modelsTitle),
      createElement('div', { style: SUBTITLE }, props.copy.modelsHint),
      createElement('div', { 'data-testid': 'pixies-model-current', style: CURRENT },
        `${props.copy.modelCurrent}: ${state.current === null
          ? props.copy.modelLoading
          : `${state.current.provider} / ${state.current.model}`}`),
      state.error !== null
        ? createElement('div', { 'data-testid': 'pixies-model-error', style: ERROR }, state.error)
        : null,
      createElement(PixiesModelRoleCard, {
        key: 'front', role: 'front', copy: props.copy, settings: props.settings, state,
        choices: props.choices, choice: choices.front, active: activeRole === 'front',
        onActivate: () => { setActiveRole('front') },
      }),
      createElement(PixiesModelRoleCard, {
        key: 'back', role: 'back', copy: props.copy, settings: props.settings, state,
        choices: props.choices, choice: choices.back, active: activeRole === 'back',
        onActivate: () => { setActiveRole('back') },
      }),
      createElement(PixiesCustomProviderSection, {
        key: 'custom-provider', copy: props.copy, settings: props.settings, state,
        taken: providers.map(option => option.id),
      }),
    ),
  )
}

/**
 * Mount the model-settings face into the overlay of the standalone window.
 * @param container - the `[data-pixies-shell]` overlay of this window.
 * @param modelSettings - the Host-backed model and credential store.
 * @param choices - the shell-persisted front/back choices.
 * @param messages - optional locale overrides.
 * @returns a disposer that unmounts the React root.
 */
export function mountPixiesModels(
  container: HTMLElement,
  modelSettings: PixiesModelSettings,
  choices: PixiesModelChoicesStore,
  messages: PixiesPanelMessages = {},
): () => void {
  container.style.cssText = PAGE_STYLE
  const root: Root = createRoot(container)
  root.render(createElement(PixiesModelsPage, {
    copy: resolvePixiesMessages(messages),
    settings: modelSettings,
    choices,
  }))
  return () => { root.unmount() }
}

/** The locale keys this page needs beyond the shared model copy. */
export type PixiesModelsPageMessages = Pick<PixiesResolvedMessages,
  'modelsTitle' | 'modelsHint' | 'roleFront' | 'roleBack' | 'roleFrontHint' | 'roleBackHint'
  | 'effortLabel' | 'effortFollow' | 'followDefault' | 'modelsApply'>

/** Re-exported so the page's own tests can build a full copy. */
export { defaultPixiesMessages }
