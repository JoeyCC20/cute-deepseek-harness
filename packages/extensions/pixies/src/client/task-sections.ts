/**
 * Task grouping for the transcript: rows a background task produced belong
 * together, front-line rows stay where they happened. Pure so the panel and its
 * tests share one implementation.
 * @module @deepseek-ai/dsh-pixies/client/task-sections
 */

import type { PixiesResolvedMessages } from './locale.ts'
import type { PixiesTaskPhase } from './voice-task-bridge.ts'

/** One run of consecutive rows: a task's section, or untagged front-line rows. */
export interface TaskRun<T> {
  /** The task that owns every row in this run, or undefined for the front line. */
  readonly taskId: string | undefined
  readonly rows: readonly T[]
}

/**
 * Split ordered rows into runs, opening a new run whenever the owning task
 * changes. Order is preserved, so a task's rows never move past a front-line
 * row that came between them.
 * @param rows - transcript rows or blocks in display order.
 * @param taskIdOf - reads the task that owns one row, if any.
 * @returns the runs in display order.
 */
export function groupTaskRuns<T>(
  rows: readonly T[],
  taskIdOf: (row: T) => string | undefined,
): readonly TaskRun<T>[] {
  const runs: TaskRun<T>[] = []
  for (const row of rows) {
    const taskId = taskIdOf(row)
    const last = runs[runs.length - 1]
    if (last !== undefined && last.taskId === taskId) {
      ;(last.rows as T[]).push(row)
      continue
    }
    runs.push({ taskId, rows: [row] })
  }
  return runs
}

/**
 * Locale-owned label for one projected task phase.
 * @param phase - the phase the main process projected.
 * @param copy - the resolved interaction dictionary.
 * @returns the label the board and the section header render.
 */
export function taskPhaseLabel(phase: PixiesTaskPhase, copy: PixiesResolvedMessages): string {
  const labels: Record<PixiesTaskPhase, string> = {
    RECEIVED: copy.taskReceived,
    RUNNING: copy.taskRunning,
    READY: copy.taskReady,
    SPEAKING: copy.taskSpeaking,
    DONE: copy.taskDone,
    CANCELLED: copy.taskCancelled,
    FAILED: copy.taskFailed,
    EXPIRED: copy.taskExpired,
  }
  return labels[phase]
}
