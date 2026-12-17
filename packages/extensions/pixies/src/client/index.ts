/**
 * Pixies client half: observes the forwarded approval/question waterfalls and
 * publishes them plus session-derived speech into a shared in-window store
 * the character panel renders from. Delegates every waterfall via `next()`,
 * so the existing answerer chain is untouched. When the page carries the
 * pixies shell marker, it also follows the sessions domain and mounts the
 * full-window character overlay.
 * @module @deepseek-ai/dsh-pixies/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: pulls the ctx.remote event surface and the credential/settings views.
import type { CredentialInfo, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the ctx.sessions face for the session follow.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { createPixiesStore } from './store.ts'
import { feedSessionEvent } from './feed.ts'
import {
  credentialRefFromSettings, createPixiesModelSettings, deriveCredentialRef, modelCredentialRef,
} from './models.ts'
import { customProviderProfile } from './custom-provider.ts'
import { setDeliveryMarkers } from './delivery-markers.ts'
import { classifyIntent, ROUTER_AGENT_PRESET } from './intent-classifier.ts'
import { createPixiesModelChoices } from './model-choices.ts'
import { mountPixiesModels } from './models-page.tsx'
import { probeModelConnection, PROBE_AGENT_PRESET } from './model-probe.ts'
import {
  createPixiesFollowResolver, createPixiesFrontLineChannel, createPixiesFrontLineTransport,
} from './front-session.ts'
import { mountPixiesSettings } from './settings.tsx'
import { createPixiesPanelController } from './panel-answerer.ts'
import { panelVisibleCharacters, resolvePixiesPanelBridge } from './panel-bridge.ts'
import { mountPixiesResultPanel } from './panel.tsx'
import {
  cancelPixiesSession,
  createPixiesSessionSelection,
  defaultPixiesMessages,
  followPixiesSession,
  mountPixiesShell,
  promptPixiesSession,
  resolvePixiesShellBridge,
  type PixiesFrontTarget,
  type PixiesSessionPanel,
} from './shell.tsx'
import {
  isPixiesOrchestrationSpecs, startPixiesVoiceTaskBridge,
} from './voice-task-bridge.ts'
import { createPixiesVoiceTaskSessions } from './voice-task-session.ts'
import type { VoiceTaskSessionHandle } from './voice-task-session.ts'

export { createPixiesStore } from './store.ts'
export type {
  PixiesClientState, PixiesListener, PixiesMessage, PixiesMessageDraft,
  PixiesMessageRole, PixiesProcessEntry, PixiesStore, PixiesThinking,
} from './store.ts'
export { feedSessionEvent } from './feed.ts'
export type { AssistantMessageEventData, SessionEventLike } from './feed.ts'
export {
  PixiesBubble,
  PixiesCharacter,
  PixiesCollapseButton,
  PixiesListeningRing,
  PixiesMicButton,
  PixiesPanel,
  PixiesThinkingRing,
  PixiesVoiceButton,
} from './character.tsx'
export type { PixiesPanelMessages } from './character.tsx'
export {
  cancelPixiesSession,
  createPixiesFollowResolver,
  createPixiesFrontLineChannel,
  createPixiesFrontLineTransport,
  createPixiesSessionSelection,
  defaultPixiesMessages,
  followPixiesSession,
  isPixiesVoiceCommandEvent,
  isPixiesVoiceReplyEvent,
  mountPixiesShell,
  pickPixiesSessionId,
  promptPixiesSession,
  resolvePixiesShellBridge,
} from './shell.tsx'
export type {
  PixiesFollowResolver,
  PixiesFollowResolverOptions,
  PixiesFrontLineChannel,
  PixiesFrontLineTransport,
  PixiesFrontTarget,
  PixiesSessionExclusion,
  PixiesSessionFollow,
  PixiesSessionPanel,
  PixiesSessionSelection,
  PixiesShellBridge,
  PixiesShellMode,
  PixiesShellSpeechEvent,
  PixiesShellVoiceCommandEvent,
  PixiesShellVoiceCommandMode,
  PixiesShellVoiceEvent,
} from './shell.tsx'
export type { PixiesInteraction, PixiesMood, PixiesPresentation } from '../types.ts'

/** The page marker the pixies host half injects for its own shell window. */
const PIXIES_SHELL_FLAG = '__DSH_PIXIES_SHELL__'

/** Function-plugin identity for the client composition row. */
export const name = 'pixies-client'

/** The Workspace Controller projection that owns the archived-session set. */
interface PixiesWorkspaceArchive {
  readonly list: {
    readonly getSnapshot: () => { readonly archivedSessionIds: readonly SessionId[] }
    readonly subscribe: (listener: () => void) => () => void
  }
  readonly archiveSession: (id: SessionId) => Promise<void>
}

/** The reference source this plugin holds while the character follows a session. */
declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** The pixies character's followed session (event follow + voice prompt). */
    pixiesShell: unknown
    /** One full-duplex background task session, retained for its whole turn. */
    pixiesVoiceTask: unknown
  }
}

/** Required services: Remote Events plus the session/credentials/settings namespaces for the settings drawer, Sessions for the follow. */
export const inject = [
  'remote', 'sessions', 'workspaces', 'remote.session', 'remote.credentials',
  'remote.settings', 'remote.llm',
]

/** The generated Remote namespace the Host voice plugin contributes. */
type PixiesVoiceJournal = ClientContext['remote']['pixiesVoice']

/**
 * Read the Host voice namespace when the profile includes that plugin. `$mount`
 * registers a namespace as its own service, so it is read by name: the context
 * proxy throws "cannot get property ... without inject" for a namespace this
 * plugin does not declare, while `ctx.get` yields undefined when the Host voice
 * plugin is absent and the shell stays usable on the Electron launch defaults.
 * @param ctx - client root context.
 * @returns the journal namespace, or undefined when the plugin is absent.
 */
function pixiesVoiceJournal(ctx: ClientContext): PixiesVoiceJournal | undefined {
  return ctx.get('remote.pixiesVoice') as PixiesVoiceJournal | undefined
}

/** The single in-window store shared by the observers and the shell panel. */
export const pixiesStore = createPixiesStore()

/** The overlay mount point created once per window when the shell marker is present. */
let shellOverlay: HTMLDivElement | undefined

/** True only in the standalone result-panel BrowserWindow. */
function isPixiesPanelFace(): boolean {
  return typeof globalThis.location !== 'undefined'
    && new URLSearchParams(globalThis.location.search).has('pixiesPanel')
}

/**
 * Mount the lightweight result-panel face. Only this window claims panel-owned
 * questions; the character and settings windows keep their delegating listener.
 * @param ctx - client root context.
 */
function applyPixiesPanelFace(ctx: ClientContext): void {
  const bridge = resolvePixiesPanelBridge()
  const controller = createPixiesPanelController((payload) => {
    bridge?.showResultPanel(payload.interactive, panelVisibleCharacters(payload))
  })
  const root = mountPixiesResultPanel({ controller, bridge })
  ctx.effect(() => () => {
    root.unmount()
    controller.dispose()
  }, 'pixies-client: result panel teardown')
  ctx.remote.$on('user-questions/request', function (request, next) {
    return controller.claim(request) ?? next()
  })
}

/**
 * Client plugin body: observe the forwarded approval and question waterfalls
 * into the shared store, always delegating; follow the live session feed; and
 * mount the character overlay when this window is the pixies shell.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  if (isPixiesPanelFace()) {
    applyPixiesPanelFace(ctx)
    return
  }
  const selection = createPixiesSessionSelection()
  // The settings window loads the same index with `?pixiesSettings=1`; the
  // Host's shell injections are process-wide, so the face is chosen in the
  // renderer rather than by serving different HTML.
  const settingsFace = new URLSearchParams(globalThis.location.search).has('pixiesSettings')
  /** The model-settings window loads the same index with `?pixiesModels=1`. */
  const modelsFace = new URLSearchParams(globalThis.location.search).has('pixiesModels')
  /**
   * Sessions this window created for background work: voice tasks and settings
   * connectivity probes. They own their own transcript rows, and the host
   * catalog can report the newest one as `current`, so no front-line caller may
   * resolve to one.
   */
  const backgroundSessionIds = new Set<SessionId>()
  // The main process owns audio and task ids; this window owns every session
  // call. Retaining a generation keeps its event connection live until the
  // caller releases it.
  const openTaskSession = async (sessionId: SessionId): Promise<VoiceTaskSessionHandle> => {
    const reference = ctx.sessions.retain(sessionId, { source: 'pixiesVoiceTask' })
    try {
      const binding = await reference.ready
      const source = binding.eventSource
      let highWaterSeq = -1
      for (const entry of source.getSnapshot().entries) {
        if (entry.type !== 'transient' && entry.event.seq > highWaterSeq) highWaterSeq = entry.event.seq
      }
      return {
        sessionId,
        subscribe: listener => source.subscribe(() => {
          for (const entry of source.getSnapshot().entries) {
            if (entry.type === 'transient' || entry.event.seq <= highWaterSeq) continue
            highWaterSeq = entry.event.seq
            listener({ seq: entry.event.seq, type: entry.event.type, data: entry.event.data })
          }
        }),
        prompt: async (text) => {
          const result = await binding.session.prompt([{ type: 'text', text }], 'queue')
          return result.ok ? null : `${result.error.code}: ${result.error.message}`
        },
        steer: async (text) => {
          const result = await binding.session.prompt([{ type: 'text', text }], 'steer')
          return result.ok ? null : `${result.error.code}: ${result.error.message}`
        },
        cancel: async () => {
          const result = await binding.session.cancel()
          if (!result.ok && result.error.code !== 'session/not-found') {
            throw new Error(`${result.error.code}: ${result.error.message}`)
          }
        },
        release: () => { reference.release() },
      }
    } catch (error: unknown) {
      reference.release()
      throw error
    }
  }
  // The Host list is the whole catalog, including cold sessions from other
  // workspaces. An extra refresh makes sure that baseline has arrived before
  // the user first opens the history drawer.
  void ctx.sessions.refresh().catch(() => {
    // A failed refresh leaves the subscribed baseline intact; history still
    // renders whatever the Host has already projected.
  })
  // ui-workspace shares this service; resolving it on demand keeps the shell
  // mountable when the Workspace Controller has not been installed.
  const archive = (): PixiesWorkspaceArchive | undefined =>
    ctx.get('workspaces') as PixiesWorkspaceArchive | undefined
  /**
   * The one front-line target every caller in this window shares. It is sticky:
   * any window can create a session, and a session that merely appears in the
   * catalog — a settings connectivity probe, a background voice task — must
   * never take the chat dialog over. The chat window announces its front line
   * over a cross-window channel, so the settings window applies a model to the
   * session the user actually chats in instead of guessing one of its own.
   */
  const frontLineChannel = createPixiesFrontLineChannel(createPixiesFrontLineTransport())
  ctx.effect(() => () => { frontLineChannel.dispose() }, 'pixies-client: front-line channel teardown')
  const frontLine = createPixiesFollowResolver({
    exclude: (id) => {
      if (backgroundSessionIds.has(id)) return true
      return archive()?.list.getSnapshot().archivedSessionIds.includes(id) === true
    },
    hint: () => frontLineChannel.read(),
    // Only the chat window owns the front line the user sees; the settings
    // window consumes it instead of guessing one of its own.
    ...(settingsFace ? {} : { onTarget: (id: SessionId | undefined) => { frontLineChannel.publish(id) } }),
  })
  const frontTarget: PixiesFrontTarget = state => frontLine.resolve(state, selection.get())
  const sessionPanel: PixiesSessionPanel = {
    getSnapshot: () => ctx.sessions.list.getSnapshot(),
    hiddenIds: () => archive()?.list.getSnapshot().archivedSessionIds ?? [],
    subscribe: (listener) => {
      const offList = ctx.sessions.list.subscribe(listener)
      const offSelection = selection.subscribe(listener)
      const offArchive = archive()?.list.subscribe(listener)
      return () => { offList(); offSelection(); offArchive?.() }
    },
    selectedId: () => frontTarget(ctx.sessions.list.getSnapshot()),
    select: (id) => { selection.set(id) },
    // create() publishes the catalog row before resolving, so the selection
    // switch rebinds the follow onto an id the list can already address.
    create: async () => {
      const id = await ctx.sessions.create()
      selection.set(id)
      return id
    },
    remove: async (id) => {
      const workspaces = archive()
      if (workspaces === undefined) throw new Error('workspace controller is unavailable')
      const state = ctx.sessions.list.getSnapshot()
      const wasFrontLine = frontTarget(state) === id
      await workspaces.archiveSession(id)
      // The Host session list still carries an archived id, so the follow must
      // leave it explicitly instead of waiting for a catalog removal.
      if (!wasFrontLine) return
      const hidden = new Set<string>(workspaces.list.getSnapshot().archivedSessionIds)
      const next = state.ids.find(candidate => candidate !== id && !hidden.has(candidate))
      if (next !== undefined) { selection.set(next); return }
      const created = await ctx.sessions.create()
      selection.set(created)
    },
  }
  ctx.effect(() => () => { pixiesStore.clear() }, 'pixies-client: store teardown')
  ctx.remote.$on('approval/request', function (request, next) {
    pixiesStore.setInteraction({ kind: 'approval', sessionId: '', summary: request.toolName })
    return next()
  })
  ctx.remote.$on('user-questions/request', function (request, next) {
    pixiesStore.setInteraction({ kind: 'question', sessionId: '', summary: request.questions[0]?.question ?? '' })
    return next()
  })
  const follow = followPixiesSession(ctx.sessions, pixiesStore, frontLine, selection)
  ctx.effect(() => () => { follow.dispose() }, 'pixies-client: session follow teardown')
  if ((globalThis as Record<string, unknown>)[PIXIES_SHELL_FLAG] === true) {
    // The Host resolves exactly one credential reference per provider, so a
    // model's key becomes effective by pointing its provider at that model's
    // reference. Pixies injects .env values into process.env (a read-only
    // launch layer), which is why every model gets its own writable reference
    // instead of trying to overwrite DEEPSEEK_API_KEY.
    const setApiKeyEnv = async (provider: string, ref: string): Promise<string | null> => {
      const ns = provider === 'deepseek-official' ? 'llm-deepseek' : 'llm-pi-ai'
      const described = await ctx.remote.settings.describe()
      if (!described.ok) return `${described.error.code}: ${described.error.message}`
      if (credentialRefFromSettings(provider, described.value.namespaces) === ref) return null
      const namespace = described.value.namespaces.find(entry => entry.ns === ns)
      if (namespace === undefined) return `settings namespace "${ns}" is not registered`
      const written = provider === 'deepseek-official'
        ? await ctx.remote.settings.mutate(ns, [
          { op: 'set', path: ['apiKeyEnv'], value: ref },
        ], namespace.revision)
        : await ctx.remote.settings.mutate(ns, [
          { op: 'set', path: ['providers', provider, 'apiKeyEnv'], value: ref },
        ], namespace.revision)
      return written.ok ? null : `${written.error.code}: ${written.error.message}`
    }
    const modelSettings = createPixiesModelSettings({
      catalog: () => ctx.remote.session.modelCatalog(),
      select: request => ctx.remote.session.selectModel(request),
      resolveSessionId: async () => {
        const followed = frontTarget(ctx.sessions.list.getSnapshot())
        if (followed !== undefined) return followed
        return ctx.sessions.create()
      },
      describeCredential: async (ref): Promise<RemoteResult<CredentialInfo | undefined>> => {
        const response = await ctx.remote.credentials.describe([ref])
        if (!response.ok) return response
        return { ok: true, value: response.value[ref] }
      },
      saveModelKey: async (provider, model, value) => {
        const ref = modelCredentialRef(provider, model)
        const stored = await ctx.remote.credentials.set(ref, value)
        if (!stored.ok) return `${stored.error.code}: ${stored.error.message}`
        return setApiKeyEnv(provider, ref)
      },
      activateModelKey: async (provider, model) => {
        const ref = modelCredentialRef(provider, model)
        const info = await ctx.remote.credentials.describe([ref])
        if (!info.ok) return `${info.error.code}: ${info.error.message}`
        if (info.value[ref]?.configured !== true) return null
        return setApiKeyEnv(provider, ref)
      },
      // pi-ai serves only models its route declares. A typed id is added to
      // that route's models list before selection: skipping the lookup alone
      // would still leave stream() without a wire descriptor to dispatch on.
      declareModel: async (provider, model) => {
        const catalog = await ctx.remote.session.modelCatalog()
        if (!catalog.ok) return `${catalog.error.code}: ${catalog.error.message}`
        const group = catalog.value.groups.find(entry => entry.id === provider)
        if (group?.models.some(entry => entry.id === model) === true) return null
        const directory = await ctx.remote.llm.listConfigurableProviders()
        if (!directory.ok) return `${directory.error.code}: ${directory.error.message}`
        if (directory.value.find(entry => entry.provider === provider)?.settingsNs !== 'llm-pi-ai') return null
        const described = await ctx.remote.settings.describe()
        if (!described.ok) return `${described.error.code}: ${described.error.message}`
        const namespace = described.value.namespaces.find(entry => entry.ns === 'llm-pi-ai')
        if (namespace === undefined) return 'settings namespace "llm-pi-ai" is not registered'
        const entries = [
          ...(group?.models.map(entry => ({ id: entry.id, name: entry.name })) ?? []),
          { id: model, name: model },
        ]
        const written = await ctx.remote.settings.mutate('llm-pi-ai', [
          { op: 'set', path: ['providers', provider, 'models'], value: entries },
        ], namespace.revision)
        if (!written.ok) return `${written.error.code}: ${written.error.message}`
        // Adapter registration follows the settings commit through a watcher.
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const refreshed = await ctx.remote.session.modelCatalog()
          if (refreshed.ok && refreshed.value.groups.some(entry => entry.id === provider
            && entry.models.some(candidate => candidate.id === model))) return null
          await new Promise((resolve) => { setTimeout(resolve, 250) })
        }
        return `model "${model}" did not become available after declaring it`
      },
      configurableProviders: () => ctx.remote.llm.listConfigurableProviders(),
      registeredProviders: () => ctx.remote.llm.listProviders(),
      // An installed catalog route needs only a profile entry to register live:
      // pi-ai inherits its endpoint, protocol and models. The profile names the
      // credential reference so a key typed here reaches the same route.
      enableProvider: async (route) => {
        const described = await ctx.remote.settings.describe()
        if (!described.ok) return `${described.error.code}: ${described.error.message}`
        const namespace = described.value.namespaces.find(entry => entry.ns === 'llm-pi-ai')
        if (namespace === undefined) return 'settings namespace "llm-pi-ai" is not registered'
        const written = await ctx.remote.settings.mutate('llm-pi-ai', [
          { op: 'set', path: ['providers', route], value: { apiKeyEnv: deriveCredentialRef(route) } },
        ], namespace.revision)
        if (!written.ok) return `${written.error.code}: ${written.error.message}`
        // Adapter registration follows the settings commit through a watcher,
        // so the write can succeed before the route can serve a selection.
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const providers = await ctx.remote.llm.listProviders()
          if (providers.ok && providers.value.some(entry => entry.id === route)) return null
          await new Promise((resolve) => { setTimeout(resolve, 250) })
        }
        return `provider "${route}" did not register after enabling it`
      },
      // A catalog route answers discovery from its own registry without a
      // network call, so the settings window's connectivity test prompts one
      // throwaway session instead. It runs the `minimal` preset: the standard
      // preset's tool catalog and instructions are large enough for a
      // small-tier route to reject a one-word probe on tokens per minute.
      testConnection: async (request) => {
        let probeSessionId: SessionId | undefined
        const failure = await probeModelConnection({
          createSession: async () => {
            probeSessionId = await ctx.sessions.create({ agentPreset: PROBE_AGENT_PRESET })
            backgroundSessionIds.add(probeSessionId)
            return probeSessionId
          },
          // Selecting a model also persists the deployment default, so the probe
          // reads it first and puts it back on its own throwaway session.
          readDefaultSelection: async () => {
            const catalog = await ctx.remote.session.modelCatalog()
            return catalog.ok ? catalog.value.default : null
          },
          selectModel: selectionRequest => ctx.remote.session.selectModel(selectionRequest),
          openSession: openTaskSession,
        }, request)
        const workspaces = archive()
        if (probeSessionId !== undefined && workspaces !== undefined) {
          // A probe session that stays in the catalog is cosmetic noise the user
          // can archive; it must never turn a working route into a failure.
          void workspaces.archiveSession(probeSessionId).catch(() => {})
        }
        return failure
      },
      discoverModels: request => ctx.remote.llm.discoverModels('llm-pi-ai', request),
      saveCustomProvider: async (draft) => {
        const route = draft.route.trim()
        const model = draft.model.trim()
        const described = await ctx.remote.settings.describe()
        if (!described.ok) return `${described.error.code}: ${described.error.message}`
        const namespace = described.value.namespaces.find(entry => entry.ns === 'llm-pi-ai')
        if (namespace === undefined) return 'settings namespace "llm-pi-ai" is not registered'
        // The key lands first: a profile that names a reference nothing holds
        // would answer the first request with a missing-credential failure.
        const key = draft.apiKey.trim()
        if (key !== '') {
          const stored = await ctx.remote.credentials.set(modelCredentialRef(route, model), key)
          if (!stored.ok) return `${stored.error.code}: ${stored.error.message}`
        }
        const written = await ctx.remote.settings.mutate('llm-pi-ai', [
          { op: 'set', path: ['providers', route], value: customProviderProfile(draft) },
        ], namespace.revision)
        if (!written.ok) return `${written.error.code}: ${written.error.message}`
        // Adapter registration follows the settings commit through a watcher.
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const providers = await ctx.remote.llm.listProviders()
          if (providers.ok && providers.value.some(entry => entry.id === route)) return null
          await new Promise((resolve) => { setTimeout(resolve, 250) })
        }
        return `provider "${route}" did not register after saving it`
      },
    })
    ctx.effect(
      () => ctx.remote.$on('credentials/reference-updated', () => { modelSettings.refreshCredential() }),
      'pixies-client: credential invalidations',
    )
    ctx.effect(
      () => ctx.remote.$on('llm/adapters-updated', () => { void modelSettings.load() }),
      'pixies-client: adapter invalidations',
    )
    // The settings window loads the same index with `?pixiesSettings=1`; the
    // Host's shell injections are process-wide, so the face is chosen in the
    // renderer rather than by serving different HTML.
    const shellBridge = resolvePixiesShellBridge()
    const modelChoices = createPixiesModelChoices({
      ...shellBridge?.getModelSettings === undefined ? {} : { getModelSettings: shellBridge.getModelSettings },
      ...shellBridge?.setModelSettings === undefined ? {} : { setModelSettings: shellBridge.setModelSettings },
      ...shellBridge?.onModelSettings === undefined ? {} : { onModelSettings: shellBridge.onModelSettings },
    })
    // The front line owns the followed session, so its persisted choice is
    // applied whenever it changes; a shell without the channel keeps the
    // deployment default.
    let appliedFront: string | undefined
    const applyFront = (): void => {
      const front = modelChoices.getSnapshot().front
      const key = front === null ? undefined : `${front.provider}/${front.model}/${front.reasoningEffort ?? ''}`
      if (key === appliedFront) return
      appliedFront = key
      if (front !== null) void modelSettings.select(front)
    }
    void modelChoices.load().then(applyFront)
    ctx.effect(() => modelChoices.subscribe(applyFront), 'pixies-client: front model choices')
    /** Main owns utterance routing under full duplex; false until it says so. */
    let orchestrated = false
    if (!settingsFace && !modelsFace) {
      const voiceTasks = createPixiesVoiceTaskSessions({
        createSession: async () => {
          const sessionId = await ctx.sessions.create()
          backgroundSessionIds.add(sessionId)
          return sessionId
        },
        openSession: openTaskSession,
        // A task session is never the followed front line, so the background
        // role's choice (or the deployment default) must be applied to the new
        // id explicitly.
        applyTaskModel: async (sessionId) => {
          const catalog = await ctx.remote.session.modelCatalog()
          if (!catalog.ok) throw new Error(`${catalog.error.code}: ${catalog.error.message}`)
          const { front, back } = modelChoices.getSnapshot()
          const applied = await ctx.remote.session.selectModel({ sessionId, ...(back ?? catalog.value.default) })
          if (!applied.ok) throw new Error(`${applied.error.code}: ${applied.error.message}`)
          if (back === null) return
          // Selecting also moves the deployment default, so the front line's own
          // choice goes back on its session before anything else reads it.
          const followed = frontTarget(ctx.sessions.list.getSnapshot())
          if (followed === undefined) return
          await ctx.remote.session.selectModel({ sessionId: followed, ...(front ?? catalog.value.default) })
        },
        // A retired route leaves the running turn on its previous model, so the
        // main process logs this instead of failing the task.
        reportModelRefreshFailure: (sessionId, reason) => {
          shellBridge?.notifyVoiceTask?.({
            type: 'diagnostic', source: 'task-model-refresh', reason: `${sessionId}: ${reason}`,
          })
        },
        promptFront: text => promptPixiesSession(ctx.sessions, text, frontTarget),
        // The Host owns the durable `user/message` append; the client session
        // face has no way to write one without waking the front-line agent.
        appendFrontMessage: async (text) => {
          const followed = frontTarget(ctx.sessions.list.getSnapshot())
          if (followed === undefined) return 'pixies: no followed front-line session'
          // A deployment without the Host voice plugin keeps the shell usable;
          // the task result then reaches the front line only by voice.
          const journal = pixiesVoiceJournal(ctx)
          if (journal === undefined) return 'pixies: Host voice journal unavailable'
          const written = await journal.appendFrontMessage(followed, text)
          return written.ok ? null : `${written.error.code}: ${written.error.message}`
        },
        speak: (text) => { shellBridge?.speakReply?.(text) },
        stopPlayback: () => { shellBridge?.cancelReply?.() },
        // A task session's own events feed the transcript under its task id, so
        // the panel shows the work a background task is doing.
        onTaskEvent: (taskId, sessionId, event) => {
          feedSessionEvent(pixiesStore, sessionId, event, false, taskId)
        },
      })
      const stopVoiceTasks = startPixiesVoiceTaskBridge({
        onVoiceTask: shellBridge?.onVoiceTask,
        notifyVoiceTask: shellBridge?.notifyVoiceTask,
        onTaskState: (tasks) => { pixiesStore.setTasks(tasks) },
        onMode: (active) => { orchestrated = active },
        ops: voiceTasks,
      })
      // Main asks for a fast classification of an ambiguous utterance; the model
      // calls live here, so the request travels over the same notice wire.
      const offRoute = shellBridge?.onVoiceTask?.((event: unknown) => {
        if (typeof event !== 'object' || event === null) return
        const value = event as { type?: unknown; requestId?: unknown; text?: unknown; markers?: unknown }
        if (value.type === 'contract') {
          // Main owns the marker names; the transcript strips them from task replies.
          const markers = value.markers
          if (typeof markers === 'object' && markers !== null) {
            const names = markers as { delivery?: unknown; urgency?: unknown }
            if (typeof names.delivery === 'string' && typeof names.urgency === 'string') {
              setDeliveryMarkers({ delivery: names.delivery, urgency: names.urgency })
            }
          }
          return
        }
        if (value.type !== 'route' || typeof value.requestId !== 'string' || typeof value.text !== 'string') return
        const requestId = value.requestId
        void classifyIntent({
          createSession: async () => {
            const sessionId = await ctx.sessions.create({ agentPreset: ROUTER_AGENT_PRESET })
            backgroundSessionIds.add(sessionId)
            return sessionId
          },
          selectModel: request => ctx.remote.session.selectModel(request),
          openSession: openTaskSession,
          // The front line's route, with the cheapest effort it offers: this call
          // only classifies, so it must not spend time thinking.
          resolveSelection: async () => {
            const front = modelChoices.getSnapshot().front
            if (front === null) return null
            const catalog = await ctx.remote.session.modelCatalog()
            const efforts = catalog.ok
              ? catalog.value.groups.find(group => group.id === front.provider)?.models
                .find(model => model.id === front.model)?.reasoning?.efforts ?? []
              : []
            const cheapest = efforts.find(effort => effort.id === 'off') ?? efforts[0]
            return {
              provider: front.provider,
              model: front.model,
              ...cheapest === undefined ? {} : { reasoningEffort: cheapest.id },
            }
          },
        }, value.text).then((decision) => {
          // For an answer the classifier's `text` is the finished reply, not the
          // instruction; main tells the two apart by `reply`.
          const routed = decision !== null && decision.kind === 'answer'
            ? { kind: 'answer' as const, text: value.text as string, reply: decision.text }
            : decision
          shellBridge.notifyVoiceTask?.({ type: 'route-result', requestId, decision: routed })
        }).catch(() => {
          shellBridge.notifyVoiceTask?.({ type: 'route-result', requestId, decision: null })
        })
      })
      // The mode is a launch-time decision the renderer cannot push-receive, so
      // ask once; a shell without the query keeps the half-duplex round.
      void shellBridge?.voiceTaskMode?.().then((mode) => {
        if (mode === true) orchestrated = true
      }).catch(() => {
        // An older shell never answers; the half-duplex round stays in charge.
      })
      // The Electron main process cannot read cordis.yml, so relay the Host's
      // non-secret orchestration tunables over the same notice wire.
      ctx.effect(() => {
        let active = true
        const journal = pixiesVoiceJournal(ctx)
        // A deployment without the Host voice plugin keeps the Electron
        // launch-time defaults in charge.
        if (journal === undefined) return () => { active = false }
        void journal.getOrchestrationSpecs()
          .then((result) => {
            if (!active || !result.ok || !isPixiesOrchestrationSpecs(result.value)) return
            shellBridge?.notifyVoiceTask?.({
              type: 'orchestration-specs', specs: result.value,
            })
          })
          .catch((_error: unknown) => {
            // A missing Host Remote leaves the Electron launch-time defaults in charge.
          })
        return () => { active = false }
      }, 'pixies-client: orchestration specs relay teardown')
      ctx.effect(() => () => {
        stopVoiceTasks()
        offRoute?.()
        voiceTasks.dispose()
      }, 'pixies-client: voice task bridge teardown')
      // A registered or removed adapter and a committed credential change can
      // retire the route a running task selected, so live task sessions
      // re-apply the configured model.
      ctx.effect(
        () => ctx.remote.$on('llm/adapters-updated', () => { void voiceTasks.refreshTaskModels() }),
        'pixies-client: task model adapter invalidations',
      )
      ctx.effect(
        () => ctx.remote.$on('credentials/reference-updated', () => { void voiceTasks.refreshTaskModels() }),
        'pixies-client: task model credential invalidations',
      )
    }
    shellOverlay ??= globalThis.document.createElement('div')
    // The injected shell style hides every direct body child without this
    // marker, so the overlay container itself must carry it.
    shellOverlay.dataset.pixiesShell = ''
    globalThis.document.body.append(shellOverlay)
    const unmount = modelsFace
      ? mountPixiesModels(shellOverlay, modelSettings, modelChoices, defaultPixiesMessages)
      : settingsFace
        ? mountPixiesSettings(shellOverlay, defaultPixiesMessages, () => { shellBridge?.openModels?.() })
        : mountPixiesShell(
          shellOverlay,
          pixiesStore,
          defaultPixiesMessages,
          shellBridge,
          (text) => {
          // The main process owns routing under full duplex, so typed input is
          // an utterance exactly like a final transcript; the half-duplex round
          // still prompts the followed session directly.
            if (orchestrated) {
              shellBridge?.notifyVoiceTask?.({ type: 'utterance', text })
              return
            }
            return promptPixiesSession(ctx.sessions, text, frontTarget)
          },
          sessionPanel,
          () => {
            if (orchestrated) {
            // Main owns the task sessions, so a stop that only cancels the
            // front line leaves background work running. The orchestrator must
            // see it, exactly like the stop shortcut does.
              shellBridge?.notifyVoiceTask?.({ type: 'stop' })
            }
            return cancelPixiesSession(ctx.sessions, frontTarget)
          },
        )
    ctx.effect(() => () => {
      unmount()
      modelSettings.dispose()
      shellOverlay?.remove()
      shellOverlay = undefined
    }, 'pixies-client: shell overlay teardown')
  }
}
