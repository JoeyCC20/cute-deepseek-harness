/** Host tool and wire-contract tests for the task-tagged result panel. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import * as panel from '@deepseek-ai/dsh-pixies-panel'
import {
  decodePanelDetail,
  PIXIES_PANEL_HEADER,
  panelResultMeta,
  parsePanelPayload,
  parsePanelPayloadWire,
} from '@deepseek-ai/dsh-pixies-panel/types'

const imageArgs = {
  title: 'Result',
  items: [
    { kind: 'image', source: 'https://example.com/a.png', alt: 'A chart' },
    { kind: 'text', content: '**42**', format: 'markdown' },
    { kind: 'link', label: 'Docs', url: 'https://example.com/docs' },
  ],
}

async function setup(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(panel)
  return ctx
}

describe('task-tagged panel payload', () => {
  it('carries an optional task id and refuses hostile shapes', () => {
    expect(parsePanelPayload(imageArgs).taskId).toBeUndefined()
    expect(parsePanelPayload({ ...imageArgs, taskId: 'voice-task-1' }).taskId).toBe('voice-task-1')
    expect(() => parsePanelPayload({ ...imageArgs, taskId: '  ' })).toThrow(/taskId/)
    expect(() => parsePanelPayload({ ...imageArgs, taskId: 7 })).toThrow(/taskId/)
    expect(() => parsePanelPayload({ ...imageArgs, taskId: 'x'.repeat(129) })).toThrow(/taskId/)
  })

  it('round-trips a task id over the question detail and refuses hostile wire ids', () => {
    const original = parsePanelPayload({ ...imageArgs, taskId: 'voice-task-2' })
    const question = (detail: string) => ({
      questions: [{ id: 'x', question: 'q', header: PIXIES_PANEL_HEADER, detail }],
    })
    expect(decodePanelDetail(question(JSON.stringify(original)))).toEqual(original)
    expect(decodePanelDetail(question(JSON.stringify({ ...original, taskId: 3 })))).toBeUndefined()
    expect(decodePanelDetail(question(JSON.stringify({ ...original, taskId: '' })))).toBeUndefined()
    expect(() => parsePanelPayloadWire({ ...original, taskId: 3 })).toThrow(/taskId/)
    expect(parsePanelPayloadWire({
      version: 1, items: [{ kind: 'text', content: 'x' }], interactive: false,
    }).taskId).toBeUndefined()
  })

  it('projects the task id into result meta without changing the v1 shape', () => {
    const plain = parsePanelPayload(imageArgs)
    expect(panelResultMeta(plain, [])).toEqual({
      pixiesPanel: {
        version: 1,
        title: 'Result',
        items: plain.items.map(item => ({ ...item })),
        interactive: false,
        answers: [],
      },
    })
    const tagged = parsePanelPayload({ ...imageArgs, taskId: 'voice-task-3' })
    expect(panelResultMeta(tagged, [])).toMatchObject({ pixiesPanel: { taskId: 'voice-task-3' } })
  })
})

describe('show_result_panel tool', () => {
  it('exposes an optional task correlation id without making it required', async () => {
    const ctx = await setup()
    const schema = ctx.tools.schemas().find(tool => tool.name === 'show_result_panel')
    const parameters = schema?.parameters as { properties: Record<string, unknown>; required: string[] }
    expect(parameters.properties).toHaveProperty('taskId')
    expect(parameters.required).toEqual(['items'])
  })
})
