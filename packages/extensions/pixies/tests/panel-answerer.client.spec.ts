/** Result-panel controller: one display point, queued by voice task id. */
import { describe, expect, it } from 'vitest'
import {
  PIXIES_PANEL_DISPLAY_ID,
  PIXIES_PANEL_HEADER,
  parsePanelPayload,
} from '@deepseek-ai/dsh-pixies-panel/types'
import type { AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types'
import { createPixiesPanelController } from '../src/client/panel-answerer.ts'

function request(items: readonly unknown[], interactive: boolean, taskId?: string): AskUserQuestionRequestEvent {
  const questions = [{
    id: PIXIES_PANEL_DISPLAY_ID,
    question: 'Result panel',
    header: PIXIES_PANEL_HEADER,
    detail: JSON.stringify({
      ...parsePanelPayload({ items, ...taskId === undefined ? {} : { taskId } }),
      interactive,
    }),
  }]
  return { questions }
}

const textItems = [{ kind: 'text', content: 'hi' }]
const choiceItems = [{ kind: 'choice', question: 'Proceed?', options: [{ label: 'Yes' }], multi_select: false }]

describe('createPixiesPanelController', () => {
  it('delegates requests that are not panel-owned', () => {
    const controller = createPixiesPanelController(() => {})
    expect(controller.claim({ questions: [{ id: 'x', question: 'q', header: 'Other UI' }] })).toBeUndefined()
    expect(controller.getSnapshot()).toEqual({ pending: undefined, awaitingAnswer: false, queued: 0 })
  })

  it('acknowledges a display-only panel without waiting', async () => {
    const shown: unknown[] = []
    const controller = createPixiesPanelController((payload) => { shown.push(payload) })
    await expect(controller.claim(request(textItems, false))).resolves.toEqual({ answers: [] })
    expect(shown).toHaveLength(1)
    expect(controller.getSnapshot().awaitingAnswer).toBe(false)
    expect(controller.getSnapshot().queued).toBe(0)
  })

  it('keeps the legacy supersede behaviour for untagged panels', async () => {
    const controller = createPixiesPanelController(() => {})
    const first = controller.claim(request(choiceItems, true))
    const superseded = expect(first).rejects.toThrow(/superseded/)
    await controller.claim(request(textItems, false))
    await superseded

    const second = controller.claim(request(choiceItems, true))
    const disposed = expect(second).rejects.toThrow(/disposed/)
    controller.dispose()
    await disposed
    expect(controller.getSnapshot().pending).toBeUndefined()
    expect(controller.getSnapshot().queued).toBe(0)
  })

  it('queues a different task behind a visible choice instead of rejecting it', async () => {
    const shown: string[] = []
    const controller = createPixiesPanelController((payload) => { shown.push(payload.taskId ?? '') })
    const first = controller.claim(request(choiceItems, true, 'a'))
    const second = controller.claim(request(choiceItems, true, 'b'))
    expect(controller.getSnapshot().pending?.payload.taskId).toBe('a')
    expect(controller.getSnapshot().awaitingAnswer).toBe(true)
    expect(controller.getSnapshot().queued).toBe(1)
    expect(shown).toEqual(['a'])

    controller.submit({ answers: [{ id: 'item-0', selected: ['A'] }] })
    await expect(first).resolves.toEqual({ answers: [{ id: 'item-0', selected: ['A'] }] })
    expect(controller.getSnapshot().pending?.payload.taskId).toBe('b')
    expect(controller.getSnapshot().queued).toBe(0)
    expect(shown).toEqual(['a', 'b'])

    controller.submit({ answers: [{ id: 'item-0', selected: ['B'] }] })
    await expect(second).resolves.toEqual({ answers: [{ id: 'item-0', selected: ['B'] }] })
    expect(controller.getSnapshot().pending).toBeUndefined()
    expect(controller.getSnapshot().awaitingAnswer).toBe(false)
  })

  it('replaces only the same task slot and keeps other tasks queued', async () => {
    const controller = createPixiesPanelController(() => {})
    const replaced = controller.claim(request(choiceItems, true, 'a'))
    const superseded = expect(replaced).rejects.toThrow(/superseded/)
    const other = controller.claim(request(choiceItems, true, 'b'))
    const newest = controller.claim(request(choiceItems, true, 'a'))
    await superseded
    expect(controller.getSnapshot().pending?.payload.taskId).toBe('b')
    expect(controller.getSnapshot().queued).toBe(1)

    controller.submit({ answers: [] })
    await expect(other).resolves.toEqual({ answers: [] })
    expect(controller.getSnapshot().pending?.payload.taskId).toBe('a')
    controller.submit({ answers: [] })
    await expect(newest).resolves.toEqual({ answers: [] })
  })

  it('does not let a display-only panel block a queued choice', async () => {
    const controller = createPixiesPanelController(() => {})
    const first = controller.claim(request(choiceItems, true, 'a'))
    await controller.claim(request(textItems, false, 'b'))
    const last = controller.claim(request(choiceItems, true, 'c'))
    expect(controller.getSnapshot().queued).toBe(2)

    controller.submit({ answers: [] })
    await expect(first).resolves.toEqual({ answers: [] })
    expect(controller.getSnapshot().pending?.payload.taskId).toBe('c')
    controller.submit({ answers: [] })
    await expect(last).resolves.toEqual({ answers: [] })
  })

  it('rejects every queued answer on dispose', async () => {
    const controller = createPixiesPanelController(() => {})
    const results = ['a', 'b', 'c'].map(taskId => controller.claim(request(choiceItems, true, taskId)))
    const rejections = results.map(result => expect(result).rejects.toThrow(/disposed/))
    controller.dispose()
    for (const rejection of rejections) await rejection
    expect(controller.getSnapshot().pending).toBeUndefined()
    expect(controller.getSnapshot().queued).toBe(0)
  })

  it('notifies subscribers when the queued count changes', () => {
    const controller = createPixiesPanelController(() => {})
    let notifications = 0
    const unsubscribe = controller.subscribe(() => { notifications += 1 })
    void controller.claim(request(choiceItems, true, 'a'))
    expect(notifications).toBeGreaterThan(0)
    const before = notifications
    void controller.claim(request(choiceItems, true, 'b'))
    expect(notifications).toBeGreaterThan(before)
    unsubscribe()
  })
})
