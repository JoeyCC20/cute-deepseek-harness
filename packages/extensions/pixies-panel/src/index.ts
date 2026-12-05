/**
 * Model-facing `show_result_panel` tool over `ctx.tools`, `ctx.userQuestions`,
 * and `ctx.systemPrompt`. The tool is a Service Provider: it owns the tool
 * schema, normalizes one bounded panel payload, and (for choice items) pauses
 * on the user-questions waterfall until the Pixies panel answers. The panel
 * window itself is a Consumer owned by the Pixies Electron shell.
 *
 * @module @deepseek-ai/dsh-pixies-panel
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import {
  assertNever,
  encodePanelDetail,
  PIXIES_PANEL_DISPLAY_ID,
  PIXIES_PANEL_HEADER,
  panelChoiceId,
  panelResultMeta,
  parsePanelPayload,
  type PixiesPanelAnswer,
  type PixiesPanelItem,
  type PixiesPanelPayload,
} from './types.ts'

export {
  assertNever,
  decodePanelDetail,
  encodePanelDetail,
  PIXIES_PANEL_DISPLAY_ID,
  PIXIES_PANEL_HEADER,
  panelChoiceId,
  panelImageSource,
  panelLinkUrl,
  panelResultMeta,
  parsePanelPayload,
  parsePanelPayloadWire,
  PIXIES_PANEL_VERSION,
  MAX_PANEL_ITEMS,
  MAX_PANEL_TASK_ID_CHARS,
} from './types.ts'
export type {
  PixiesPanelAnswer,
  PixiesPanelChoiceOption,
  PixiesPanelItem,
  PixiesPanelItemKind,
  PixiesPanelPayload,
} from './types.ts'

/** Function-plugin identity for the host composition row. */
export const name = 'pixies-panel'

/** Services the tool consumes; `userQuestions` is only awaited for choices. */
export const inject = ['tools', 'userQuestions']

/** Marks every panel question as owned by the standalone panel answerer. */
const PIXIES_PANEL_OWNER = 'pixies-panel'

const DESCRIPTION = 'Show a compact, self-contained result panel to the user. '
  + 'Use this tool by default: for most turns that answer a question or produce any result, call it once before '
  + 'your final reply and present the result in the panel. This includes computed values, lookups and query results, '
  + 'data fetched from the web or files, summaries, comparisons, lists, tables, code snippets, links, images, and '
  + 'short choices the user must make (confirm/authorize/select). '
  + 'Prefer the panel over putting the whole result only in the transcript, even when the answer is short: '
  + 'the panel is the primary presentation surface. If you are unsure whether a result belongs in a panel, call it anyway. '
  + 'Skip it only when the turn has no concrete result to show — greetings, acknowledgements, clarifying questions, '
  + 'intermediate reasoning, and progress updates — and never call it twice for the same result. '
  + 'The user can already see the panel, so never mention the panel in your text reply. '
  + 'Each item has a `kind` of "image" (local path or http(s) URL in `source`), "text" (`content`, `format` plain or markdown), '
  + '"choice" (`question`, non-empty `options` with labels, optional `multi_select`), or "link" (`label`, http(s) `url`). '
  + 'For `text` items, prefer `format: "markdown"` and write real Markdown syntax — headings, lists, tables, bold, '
  + 'fenced code blocks and links — whenever the content has any structure; use `"plain"` only for one unstructured line. '
  + 'The panel renders Markdown and does not render raw HTML, so never embed HTML tags in `content`. '
  + 'A choice item pauses the call until the user answers; the selected labels are returned. '
  + 'Whether you can call this tool, and whether you can interpret images, depends on your own capabilities. '
  + 'After the call, write your reply as if the panel did not exist: do NOT restate the result, announce that it was '
  + 'displayed, or name the panel or this tool. Banned phrasings include "shown in the result panel", '
  + '"see the result panel", "已放到结果面板", "已在结果面板中展示", "详见结果面板", and any equivalent in any '
  + 'language. A short acknowledgement or the answer itself is fine; the panel is the presentation, not something '
  + 'to report. '
  + 'Pixies reads every text reply aloud, so when a reply is long, detailed, or full of markup, put one short '
  + 'plain-prose takeaway wrapped in `[voice]...[/voice]` at the very start of that reply; only the marked '
  + 'takeaway is spoken. The marker only selects speech text — it never replaces the reply. Write the COMPLETE '
  + 'reply in the text as you normally would, including all reasoning, explanation and detail; the conversation '
  + 'shows everything, not just the marked takeaway. Keep the marked text free of Markdown, URLs and symbols, '
  + 'and omit the marker entirely for replies that are already short and easy to hear — without a marker the '
  + 'whole reply is spoken.'

/** Convert one normalized item into a user-questions item, if it needs a human answer. */
function questionForItem(item: PixiesPanelItem, index: number, payload: PixiesPanelPayload): AskUserQuestionItem | undefined {
  switch (item.kind) {
    case 'image': return undefined
    case 'text': return undefined
    case 'link': return undefined
    case 'choice': return {
      id: panelChoiceId(index),
      question: item.question,
      header: PIXIES_PANEL_HEADER,
      presentedBy: PIXIES_PANEL_OWNER,
      // The first question carries the whole payload. The Client answerer
      // decodes it to render the panel, so no new session event is needed.
      ...index === payload.items.findIndex(candidate => candidate.kind === 'choice')
        ? { detail: encodePanelDetail(payload) }
        : {},
      options: item.options.map(option => ({
        label: option.label,
        ...option.description !== undefined ? { description: option.description } : {},
      })),
      multiSelect: item.multiSelect,
    }
    default: return assertNever(item)
  }
}

/**
 * A panel with no choice still needs one forwarded question to carry its
 * payload to the Client. The panel answerer acknowledges it with no answers,
 * so a pure presentation never waits for a human decision.
 * @param payload - normalized panel payload.
 * @returns the display-only question carrying the whole payload.
 */
function displayQuestion(payload: PixiesPanelPayload): AskUserQuestionItem {
  return {
    id: PIXIES_PANEL_DISPLAY_ID,
    question: 'Result panel',
    header: PIXIES_PANEL_HEADER,
    presentedBy: PIXIES_PANEL_OWNER,
    detail: encodePanelDetail(payload),
    options: [{ label: 'OK' }],
    multiSelect: false,
  }
}

/**
 * Register the tool as a Cordis effect. The registry's own `register()` returns
 * a disposer, so wrapping it in `ctx.effect()` unregisters on HMR/plugin teardown.
 * @param ctx - host root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'show_result_panel',
    description: DESCRIPTION,
    parameters: {
      title: { type: 'string', description: 'Optional short heading for the panel.' },
      taskId: {
        type: 'string',
        description: 'Optional voice task id. Panels with the same id replace one another; '
          + 'different ids queue behind the visible panel instead of discarding its answer.',
      },
      items: {
        type: 'array',
        required: true,
        description: 'One to twelve result items, rendered in order.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: {
              type: 'string',
              enum: ['image', 'text', 'choice', 'link'],
              required: true,
              description: 'image, text, choice, or link.',
            },
            source: { type: 'string', description: 'image: a local file path or an http(s) URL.' },
            alt: { type: 'string', description: 'image: alternative text.' },
            content: {
              type: 'string',
              description: 'text: content; with markdown format, write Markdown syntax (headings, lists, bold, fenced code, links).',
            },
            format: {
              type: 'string', enum: ['plain', 'markdown'],
              description: 'text: markdown (preferred for structured content) or plain (one unstructured line).',
            },
            question: { type: 'string', description: 'choice: the question to ask.' },
            options: {
              type: 'array',
              description: 'choice: selectable answers.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  label: { type: 'string', required: true, description: 'Short answer label.' },
                  description: { type: 'string', description: 'One sentence explaining the tradeoff.' },
                },
              },
            },
            multi_select: { type: 'boolean', description: 'choice: allow more than one selected label.' },
            label: { type: 'string', description: 'link: the clickable text.' },
            url: { type: 'string', description: 'link: an absolute http(s) URL opened in the default browser.' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          shown: { type: 'boolean', required: true },
          items: { type: 'integer', required: true },
          answers: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                selected: { type: 'array', required: true, items: { type: 'string' } },
                custom: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.answers.length === 0
          ? `Shown a result panel with ${value.items} item(s).`
          : `Shown a result panel with ${value.items} item(s). User answers: ${JSON.stringify(value.answers)}`,
      }],
      presentationMeta: (args, value) => {
        try {
          return panelResultMeta(parsePanelPayload(args), value.answers)
        } catch {
          // Replay-only presenters degrade to no UI fact for obsolete payloads.
          return {}
        }
      },
    },
    async execute(args, exec) {
      const payload = parsePanelPayload(args)
      const questions = payload.items
        .map((item, index) => questionForItem(item, index, payload))
        .filter((question): question is AskUserQuestionItem => question !== undefined)
      if (questions.length === 0) questions.push(displayQuestion(payload))
      const result = await ctx.userQuestions.ask({
        questions,
        ...exec.agent !== undefined ? { agent: exec.agent } : {},
        signal: exec.signal,
      })
      const answers: PixiesPanelAnswer[] = []
      for (const answer of result.answers) {
        if (answer.id === PIXIES_PANEL_DISPLAY_ID) continue
        answers.push({
          id: answer.id,
          selected: [...answer.selected],
          ...answer.custom !== undefined ? { custom: answer.custom } : {},
        })
      }
      return { shown: true, items: payload.items.length, answers }
    },
  })), 'pixies-panel: show_result_panel')
}
