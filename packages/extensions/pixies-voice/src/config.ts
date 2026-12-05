/**
 * Explicit `resolve(request): Spec` steps for every voice seam. Defaults live
 * here and nowhere else: a consumer receives a complete Spec and never applies
 * `?? default` of its own. Configuration is an untrusted boundary, so every
 * tunable is validated on the way in and a bad value fails loudly at load.
 * @module @deepseek-ai/dsh-pixies-voice/config
 */
import type { Config } from './index.ts'

/** ASR provider ids; `remote` is a declared extension point, not an implementation. */
export const ASR_PROVIDERS = ['sherpa-onnx', 'remote'] as const
/** TTS tiers, in the order the settings page presents them. */
export const TTS_PROVIDERS = ['local-piper', 'local-kokoro', 'remote-minimax'] as const
/** Turn policies a new utterance may select. */
export const TURN_POLICIES = ['spawn', 'cancel', 'queue', 'steer'] as const
/** Scope an explicit cancel stops at. */
export const CANCEL_SCOPES = ['turn', 'task'] as const
/** Every supported cancel trigger source. */
export const CANCEL_SOURCES = ['phrase', 'model', 'shortcut'] as const
/** What happens when the execution pool is full. */
export const OVERFLOW_POLICIES = ['queue', 'reject'] as const

/** Id of an ASR provider declared in `ASR_PROVIDERS`. */
export type AsrProviderId = typeof ASR_PROVIDERS[number]
/** Id of a TTS tier declared in `TTS_PROVIDERS`. */
export type TtsProviderId = typeof TTS_PROVIDERS[number]
/** Policy a new utterance applies to the running turn. */
export type TurnPolicy = typeof TURN_POLICIES[number]
/** Scope an explicit cancel stops at. */
export type CancelScope = typeof CANCEL_SCOPES[number]
/** Origin of one cancel command. */
export type CancelSource = typeof CANCEL_SOURCES[number]
/** Behavior when the execution pool has reached its limit. */
export type OverflowPolicy = typeof OVERFLOW_POLICIES[number]

/** One remote endpoint; an empty `apiKeyRef` means the route needs no key. */
export interface RemoteEndpointSpec {
  readonly baseURL: string
  readonly model: string
  readonly apiKeyRef: string
}

/** Resolved ASR provider plus its remote extension-point endpoint. */
export interface AsrSpec {
  readonly provider: AsrProviderId
  readonly remote: RemoteEndpointSpec
}

/** Resolved TTS tier plus its optional remote streaming endpoint. */
export interface TtsSpec {
  readonly provider: TtsProviderId
  readonly remote: RemoteEndpointSpec & {
    readonly voiceId: string
    readonly streamFormat: string
  }
}

/** Resolved voice-activity detection thresholds and endpoint timing. */
export interface VadSpec {
  readonly threshold: number
  readonly minSpeechMs: number
  readonly endSilenceMs: number
  readonly semanticEndpoint: boolean
}

/** Resolved barge-in turn policy, cancel scope and confirmation window. */
export interface BargeInSpec {
  readonly turnPolicy: TurnPolicy
  readonly cancelScope: CancelScope
  readonly confidenceMs: number
  readonly cancelSources: readonly CancelSource[]
}

/** Resolved execution-side concurrency limit and overflow behavior. */
export interface ConcurrencySpec {
  readonly maxConcurrentTasks: number
  readonly overflowPolicy: OverflowPolicy
}

/** Resolved output-side speech queue limits and deduplication. */
export interface ArbiterSpec {
  readonly speechTtlMs: number
  readonly maxQueue: number
  readonly dedupe: boolean
}

/** One independently configurable model route. */
export interface ModelSpec {
  readonly provider: string
  readonly model: string
  readonly baseURL: string
  /** Empty for a localhost service; a value names a `ctx.credentials` ref. */
  readonly apiKeyRef: string
}

/** Front-line model, scoped to the one fixed conversation session. */
export interface FrontModelSpec extends ModelSpec {
  readonly sessionId: string
}

/** Every resolved Spec a deployment hands to its consumers. */
export interface ProviderSpecs {
  readonly enabled: boolean
  readonly asr: AsrSpec
  readonly tts: TtsSpec
  readonly vad: VadSpec
  readonly bargeIn: BargeInSpec
  readonly concurrency: ConcurrencySpec
  readonly arbiter: ArbiterSpec
  readonly front: FrontModelSpec
  readonly backend: ModelSpec
}

/** Non-secret orchestration tunables the Electron shell consumes at launch. */
export interface OrchestrationSpecs {
  /** Maximum simultaneously running task sessions. */
  readonly maxConcurrentTasks: number
  /** What a full pool does with a new task. */
  readonly overflowPolicy: OverflowPolicy
  /** Maximum waiting results before the arbiter drops the newest arrival. */
  readonly maxQueue: number
  /** Milliseconds after which a pending result is too old to speak. */
  readonly speechTtlMs: number
  /** Whether repeated completion notices for one task collapse. */
  readonly dedupe: boolean
}

/**
 * Project the Host-owned Specs onto the wire face the Electron shell consumes.
 * Model routes, credential refs and provider ids deliberately stay Host-side.
 * @param specs - every resolved seam specification.
 * @returns the non-secret orchestration tunables.
 */
export function orchestrationSpecs(specs: ProviderSpecs): OrchestrationSpecs {
  return {
    maxConcurrentTasks: specs.concurrency.maxConcurrentTasks,
    overflowPolicy: specs.concurrency.overflowPolicy,
    maxQueue: specs.arbiter.maxQueue,
    speechTtlMs: specs.arbiter.speechTtlMs,
    dedupe: specs.arbiter.dedupe,
  }
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`pixies-voice: ${field} must be a positive safe integer, got ${String(value)}`)
  }
  return value
}

function unitInterval(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`pixies-voice: ${field} must be a finite number in [0, 1], got ${String(value)}`)
  }
  return value
}

function oneOf<const T extends string>(value: string, allowed: readonly T[], field: string): T {
  const hit = allowed.find(candidate => candidate === value)
  if (hit === undefined) {
    throw new Error(`pixies-voice: ${field} must be one of ${allowed.join(', ')}, got "${value}"`)
  }
  return hit
}

/**
 * Resolve the ASR seam. Local sherpa-onnx is the default; remote stays an extension point.
 * @param request - the `asr` configuration section.
 * @returns the complete ASR specification.
 */
export function resolveAsr(request: Config['asr'] = {}): AsrSpec {
  return {
    provider: oneOf(request.provider ?? 'sherpa-onnx', ASR_PROVIDERS, 'asr.provider'),
    remote: {
      baseURL: request.remoteBaseURL ?? '',
      model: request.remoteModel ?? '',
      apiKeyRef: request.remoteApiKeyRef ?? '',
    },
  }
}

/**
 * Resolve the TTS seam. Piper is the default low-latency tier.
 * @param request - the `tts` configuration section.
 * @returns the complete TTS specification.
 */
export function resolveTts(request: Config['tts'] = {}): TtsSpec {
  return {
    provider: oneOf(request.provider ?? 'local-piper', TTS_PROVIDERS, 'tts.provider'),
    remote: {
      baseURL: request.remoteBaseURL ?? '',
      model: request.remoteModel ?? '',
      voiceId: request.remoteVoiceId ?? '',
      apiKeyRef: request.remoteApiKeyRef ?? '',
      streamFormat: request.remoteStreamFormat ?? 'pcm',
    },
  }
}

/**
 * Resolve VAD thresholds and endpoint timing.
 * @param request - the `vad` configuration section.
 * @returns the complete VAD specification.
 */
export function resolveVad(request: Config['vad'] = {}): VadSpec {
  return {
    threshold: unitInterval(request.threshold ?? 0.5, 'vad.threshold'),
    minSpeechMs: positiveInteger(request.minSpeechMs ?? 150, 'vad.minSpeechMs'),
    endSilenceMs: positiveInteger(request.endSilenceMs ?? 300, 'vad.endSilenceMs'),
    semanticEndpoint: request.semanticEndpoint ?? false,
  }
}

/**
 * Resolve barge-in policy; `spawn` and all three cancel sources are the defaults.
 * @param request - the `bargeIn` configuration section.
 * @returns the complete barge-in specification.
 */
export function resolveBargeIn(request: Config['bargeIn'] = {}): BargeInSpec {
  const sources = request.cancelSources ?? [...CANCEL_SOURCES]
  return {
    turnPolicy: oneOf(request.turnPolicy ?? 'spawn', TURN_POLICIES, 'bargeIn.turnPolicy'),
    cancelScope: oneOf(request.cancelScope ?? 'turn', CANCEL_SCOPES, 'bargeIn.cancelScope'),
    confidenceMs: positiveInteger(request.confidenceMs ?? 200, 'bargeIn.confidenceMs'),
    cancelSources: sources.map(source => oneOf(source, CANCEL_SOURCES, 'bargeIn.cancelSources[]')),
  }
}

/**
 * Resolve the execution-side concurrency gate.
 * @param request - the `concurrency` configuration section.
 * @returns the complete concurrency specification.
 */
export function resolveConcurrency(request: Config['concurrency'] = {}): ConcurrencySpec {
  return {
    maxConcurrentTasks: positiveInteger(request.maxConcurrentTasks ?? 3, 'concurrency.maxConcurrentTasks'),
    overflowPolicy: oneOf(request.overflowPolicy ?? 'queue', OVERFLOW_POLICIES, 'concurrency.overflowPolicy'),
  }
}

/**
 * Resolve the output-side speech arbiter.
 * @param request - the `arbiter` configuration section.
 * @returns the complete arbiter specification.
 */
export function resolveArbiter(request: Config['arbiter'] = {}): ArbiterSpec {
  return {
    speechTtlMs: positiveInteger(request.speechTtlMs ?? 60_000, 'arbiter.speechTtlMs'),
    maxQueue: positiveInteger(request.maxQueue ?? 16, 'arbiter.maxQueue'),
    dedupe: request.dedupe ?? true,
  }
}

/**
 * Resolve the front-line model; a localhost service legitimately has no key.
 * @param request - the `front` configuration section.
 * @returns the complete front-line model specification.
 */
export function resolveFrontModel(request: Config['front'] = {}): FrontModelSpec {
  return {
    sessionId: request.sessionId ?? '',
    provider: request.provider ?? '',
    model: request.model ?? '',
    baseURL: request.baseURL ?? '',
    apiKeyRef: request.apiKeyRef ?? '',
  }
}

/**
 * Resolve the background-task model, kept in its own configuration group.
 * @param request - the `backend` configuration section.
 * @returns the complete background-task model specification.
 */
export function resolveBackendModel(request: Config['backend'] = {}): ModelSpec {
  return {
    provider: request.provider ?? '',
    model: request.model ?? '',
    baseURL: '',
    apiKeyRef: request.apiKeyRef ?? '',
  }
}

/**
 * Resolve every seam at load so a misconfiguration fails before any audio starts.
 * @param config - the validated plugin configuration.
 * @returns every resolved seam specification.
 */
export function resolveSpecs(config: Config): ProviderSpecs {
  return {
    enabled: config.enabled ?? true,
    asr: resolveAsr(config.asr),
    tts: resolveTts(config.tts),
    vad: resolveVad(config.vad),
    bargeIn: resolveBargeIn(config.bargeIn),
    concurrency: resolveConcurrency(config.concurrency),
    arbiter: resolveArbiter(config.arbiter),
    front: resolveFrontModel(config.front),
    backend: resolveBackendModel(config.backend),
  }
}
