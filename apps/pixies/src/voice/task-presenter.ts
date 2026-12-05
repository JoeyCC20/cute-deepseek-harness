/**
 * Project the orchestrator's task state into the grouped view the transcript
 * renders. Pure: no Electron, session, or audio imports, so the same snapshot
 * feeds the wire guard and the unit tests.
 * @module apps/pixies/voice/task-presenter
 */
import type { VoiceOrchestratorState } from './voice-orchestrator.ts'
import type { TaskPhase, VoiceTaskSnapshot } from './voice-task-registry.ts'

/** One task group: its identity, its phase, and what it still owes. */
export interface PixiesTaskGroup {
  readonly taskId: string
  /** Empty until the renderer reports the real host session id. */
  readonly sessionId: string
  /** The original spoken request. */
  readonly text: string
  readonly phase: TaskPhase
  /** Present once the task reported a speakable result. */
  readonly summary?: string
  /** Still running, ready, or being spoken; terminal groups stay as history. */
  readonly active: boolean
  /** Owns the audio output right now. */
  readonly speaking: boolean
  /** Waiting behind the speaking task in the arbiter queue. */
  readonly queuedSpeech: boolean
}

const ACTIVE_PHASES: ReadonlySet<TaskPhase> = new Set<TaskPhase>([
  'RECEIVED', 'RUNNING', 'READY', 'SPEAKING',
])

/**
 * Project one orchestrator snapshot into task groups.
 * @param state - the orchestrator's immutable snapshot.
 * @returns one group per task, in creation order.
 */
export function presentVoiceTasks(state: VoiceOrchestratorState): readonly PixiesTaskGroup[] {
  const queued = new Set(state.queuedSpeech)
  return state.tasks.tasks.map((task: VoiceTaskSnapshot) => ({
    taskId: task.taskId,
    sessionId: task.sessionId,
    text: task.text,
    phase: task.phase,
    ...task.summary !== undefined ? { summary: task.summary } : {},
    active: ACTIVE_PHASES.has(task.phase),
    speaking: state.speaking === task.taskId,
    queuedSpeech: queued.has(task.taskId),
  }))
}
