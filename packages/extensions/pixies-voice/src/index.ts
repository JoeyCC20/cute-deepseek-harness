/**
 * Pixies full-duplex voice subsystem, Host half. Owns the deployment
 * configuration, resolves every provider seam to a complete Spec, and
 * contributes the front-line dispatch instructions to exactly one session.
 * Audio never enters the session log or the model request: only transcripts do.
 * @module @deepseek-ai/dsh-pixies-voice
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the `ctx.systemPrompt` Context declaration into scope.
import type {} from '@deepseek-ai/dsh-system-prompt'
import { orchestrationSpecs, resolveSpecs } from './config.ts'
import { PixiesVoiceFrontJournal } from './front-journal.ts'
import { FRONT_DISPATCH_SECTION, frontDispatchPrompt } from './front-prompt.ts'

/** Bundle-patch row identity. */
export const name = 'pixies-voice'

/** Services required before this plugin activates. */
export const inject = ['systemPrompt']

/**
 * Deployment configuration. Nested groups are optional; the schema supplies
 * every default and {@link resolveSpecs} validates every semantic choice.
 */
export interface Config {
  /** Master switch; disabling it withdraws the front-line dispatch section. */
  readonly enabled?: boolean
  /** Streaming speech-to-text selection and its remote extension fields. */
  readonly asr?: {
    /** Provider id, one of `ASR_PROVIDERS`; remote is an extension point only. */
    readonly provider?: string
    /** Base URL of a future remote ASR service; empty while unused. */
    readonly remoteBaseURL?: string
    /** Model name of a future remote ASR service; empty while unused. */
    readonly remoteModel?: string
    /** Credential reference for a future remote ASR service; empty while unused. */
    readonly remoteApiKeyRef?: string
  }
  /** Text-to-speech tier selection and its remote tier fields. */
  readonly tts?: {
    /** Provider id, one of `TTS_PROVIDERS`; Piper is the default tier. */
    readonly provider?: string
    /** Base URL of the remote MiniMax tier; empty for local tiers. */
    readonly remoteBaseURL?: string
    /** Model name of the remote MiniMax tier; empty for local tiers. */
    readonly remoteModel?: string
    /** Voice id of the remote MiniMax tier; empty for local tiers. */
    readonly remoteVoiceId?: string
    /** Credential reference for the remote MiniMax tier; empty for local tiers. */
    readonly remoteApiKeyRef?: string
    /** Audio format returned by the remote tier, defaulting to raw PCM. */
    readonly remoteStreamFormat?: string
  }
  /** Voice-activity detection thresholds and endpoint timing. */
  readonly vad?: {
    /** Speech probability threshold in the closed zero-to-one interval. */
    readonly threshold?: number
    /** Minimum continuous speech before barge-in is admitted, in milliseconds. */
    readonly minSpeechMs?: number
    /** Silence after speech that closes an utterance, in milliseconds. */
    readonly endSilenceMs?: number
    /** Whether a semantic endpoint detector may override the silence timer. */
    readonly semanticEndpoint?: boolean
  }
  /** Barge-in and cancellation policy for new utterances. */
  readonly bargeIn?: {
    /** Default policy for a new utterance, one of `TURN_POLICIES`. */
    readonly turnPolicy?: string
    /** What an explicit cancel stops, one of `CANCEL_SCOPES`. */
    readonly cancelScope?: string
    /** Continuous speech required before barge-in is admitted, in milliseconds. */
    readonly confidenceMs?: number
    /** Cancel trigger sources, each one of `CANCEL_SOURCES`. */
    readonly cancelSources?: string[]
  }
  /** Execution-side concurrency gate for background task sessions. */
  readonly concurrency?: {
    /** Maximum simultaneously running task sessions; overflow follows the policy below. */
    readonly maxConcurrentTasks?: number
    /** Overflow behavior, one of `OVERFLOW_POLICIES`; queueing is the default. */
    readonly overflowPolicy?: string
  }
  /** Output-side speech arbiter that serializes completed results. */
  readonly arbiter?: {
    /** Time after which an unspoken result expires, in milliseconds. */
    readonly speechTtlMs?: number
    /** Maximum number of results waiting to be spoken. */
    readonly maxQueue?: number
    /** Whether repeated completion notices collapse into one spoken result. */
    readonly dedupe?: boolean
  }
  /** Front-line model route, used only by the one fixed conversation session. */
  readonly front?: {
    /** Session id that alone receives the front-line dispatch section. */
    readonly sessionId?: string
    /** Provider route key, possibly a localhost OpenAI-compatible gateway. */
    readonly provider?: string
    /** Model id selected for the front-line session. */
    readonly model?: string
    /** Endpoint override; localhost services need no credential reference. */
    readonly baseURL?: string
    /** Credential reference; empty for a localhost service without a key. */
    readonly apiKeyRef?: string
  }
  /** Background-task model route, configured independently of the front line. */
  readonly backend?: {
    /** Provider route key for every task session. */
    readonly provider?: string
    /** Model id applied to every newly created task session. */
    readonly model?: string
    /** Credential reference for the background provider route. */
    readonly apiKeyRef?: string
  }
}

/** Runtime schema for {@link Config}. Semantic enums are validated by `resolveSpecs`. */
export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  asr: z.object({
    provider: z.string().default('sherpa-onnx'),
    remoteBaseURL: z.string().default(''),
    remoteModel: z.string().default(''),
    remoteApiKeyRef: z.string().default(''),
  }).default({}),
  tts: z.object({
    provider: z.string().default('local-piper'),
    remoteBaseURL: z.string().default(''),
    remoteModel: z.string().default(''),
    remoteVoiceId: z.string().default(''),
    remoteApiKeyRef: z.string().default(''),
    remoteStreamFormat: z.string().default('pcm'),
  }).default({}),
  vad: z.object({
    threshold: z.number().default(0.5),
    minSpeechMs: z.number().step(1).default(150),
    endSilenceMs: z.number().step(1).default(300),
    semanticEndpoint: z.boolean().default(false),
  }).default({}),
  bargeIn: z.object({
    turnPolicy: z.string().default('spawn'),
    cancelScope: z.string().default('turn'),
    confidenceMs: z.number().step(1).default(200),
    cancelSources: z.array(z.string()).default(['phrase', 'model', 'shortcut']),
  }).default({}),
  concurrency: z.object({
    maxConcurrentTasks: z.number().step(1).default(3),
    overflowPolicy: z.string().default('queue'),
  }).default({}),
  arbiter: z.object({
    speechTtlMs: z.number().step(1).default(60_000),
    maxQueue: z.number().step(1).default(16),
    dedupe: z.boolean().default(true),
  }).default({}),
  front: z.object({
    sessionId: z.string().default(''),
    provider: z.string().default(''),
    model: z.string().default(''),
    baseURL: z.string().default(''),
    apiKeyRef: z.string().default(''),
  }).default({}),
  backend: z.object({
    provider: z.string().default(''),
    model: z.string().default(''),
    apiKeyRef: z.string().default(''),
  }).default({}),
})

/**
 * Activate the voice configuration: resolve every Spec (failing loud on a bad
 * tunable) and contribute the dispatch section only to the configured front
 * session. Registration is an effect whose disposer retires the section.
 * @param ctx - Host root context.
 * @param config - validated plugin configuration.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const specs = resolveSpecs(config)
  ctx.effect(() => ctx.systemPrompt.section({
    name: FRONT_DISPATCH_SECTION,
    order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 1,
    retirement: 'Voice front-line dispatch instructions no longer apply.',
    text: context => specs.enabled && context.session !== undefined
      ? frontDispatchPrompt(context.session.id, specs.front)
      : '',
  }))
  await ctx.plugin(PixiesVoiceFrontJournal, { specs: orchestrationSpecs(specs) })
}

export { PixiesVoiceFrontJournal } from './front-journal.ts'
export type { FrontJournalConfig } from './front-journal.ts'
export type {
  ArbiterSpec, AsrProviderId, AsrSpec, BargeInSpec, CancelScope, CancelSource,
  ConcurrencySpec, FrontModelSpec, ModelSpec, OrchestrationSpecs, OverflowPolicy,
  ProviderSpecs, RemoteEndpointSpec, TtsProviderId, TtsSpec, TurnPolicy, VadSpec,
} from './config.ts'
