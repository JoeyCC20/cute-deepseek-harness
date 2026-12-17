/**
 * Wire validation and constructor inputs for Host-owned orchestration
 * tunables. The Electron main process cannot read `cordis.yml`; the renderer
 * relays a read-only snapshot, which is narrowed here before it reaches the
 * task registry and speech arbiter.
 * @module apps/pixies/voice/orchestration-specs
 */
import { SpeechArbiter } from './speech-arbiter.ts'
import type { VoiceContract } from './voice-contract.ts'
import { VoiceTaskRegistry } from './voice-task-registry.ts'

/** Non-secret orchestration tunables relayed from the Host. */
export interface PixiesOrchestrationSpecs {
  /** Maximum simultaneously running task sessions. */
  readonly maxConcurrentTasks: number
  /** What a full pool does with a new task. */
  readonly overflowPolicy: 'queue' | 'reject'
  /** Maximum waiting results before the arbiter drops the newest arrival. */
  readonly maxQueue: number
  /** Milliseconds after which a pending result is too old to speak. */
  readonly speechTtlMs: number
  /** Whether repeated completion notices for one task collapse. */
  readonly dedupe: boolean
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Narrow one relayed snapshot at the IPC boundary. A malformed tunable leaves
 * the Electron launch-time defaults in charge instead of disabling a pipeline.
 * @param value - untrusted nested IPC payload.
 * @returns the validated tunables, or undefined when any field is unusable.
 */
export function parseOrchestrationSpecs(value: unknown): PixiesOrchestrationSpecs | undefined {
  const object = record(value)
  if (object === undefined) return undefined
  const maxConcurrentTasks = object.maxConcurrentTasks
  const overflowPolicy = object.overflowPolicy
  const maxQueue = object.maxQueue
  const speechTtlMs = object.speechTtlMs
  const dedupe = object.dedupe
  if (!(typeof maxConcurrentTasks === 'number'
    && Number.isSafeInteger(maxConcurrentTasks) && maxConcurrentTasks > 0)
    || (overflowPolicy !== 'queue' && overflowPolicy !== 'reject')
    || !(typeof maxQueue === 'number' && Number.isSafeInteger(maxQueue) && maxQueue > 0)
    || !(typeof speechTtlMs === 'number' && Number.isSafeInteger(speechTtlMs) && speechTtlMs > 0)
    || typeof dedupe !== 'boolean') return undefined
  return { maxConcurrentTasks, overflowPolicy, maxQueue, speechTtlMs, dedupe }
}

/** Fresh registry and arbiter carrying the deployed limits. */
export interface OrchestrationParts {
  /** Execution-side concurrency and overflow behavior. */
  readonly tasks: VoiceTaskRegistry
  /** Output-side speech queue limits and deduplication. */
  readonly arbiter: SpeechArbiter
}

/**
 * Build the two orchestrator dependencies from one validated snapshot.
 * @param specs - validated Host tunables.
 * @returns fresh instances; callers replace the orchestrator once at launch.
 */
export function orchestrationParts(
  specs: PixiesOrchestrationSpecs,
  contract?: VoiceContract,
): OrchestrationParts {
  return {
    tasks: new VoiceTaskRegistry({
      maxConcurrentTasks: specs.maxConcurrentTasks,
      overflowPolicy: specs.overflowPolicy,
    }),
    arbiter: new SpeechArbiter({
      maxQueue: specs.maxQueue,
      speechTtlMs: specs.speechTtlMs,
      dedupe: specs.dedupe,
      ...contract === undefined ? {} : { contract },
    }),
  }
}
