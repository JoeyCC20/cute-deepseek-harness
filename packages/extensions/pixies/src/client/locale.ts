/**
 * Locale-owned interaction copy for the Pixies client. Presentation code never
 * owns product text: every label, placeholder, and status line arrives through
 * {@link PixiesPanelMessages} and is merged with this dictionary.
 * @module @deepseek-ai/dsh-pixies/client/locale
 */

import type { PixiesMood } from '../types.ts'

/** Localized interaction labels; the caller owns every string. */
export interface PixiesPanelMessages {
  /** Headline for a pending approval request. */
  readonly approval?: string
  /** Headline for a pending question request. */
  readonly question?: string
  /** Mini→expand click label (shell bridge present only). */
  readonly expand?: string
  /** Mic click label (shell bridge present only). */
  readonly mic?: string
  /** Mic active-state label. */
  readonly micActive?: string
  /** Collapse-to-mini click label. */
  readonly collapse?: string
  /** Bubble placeholder while listening with no partial text yet. */
  readonly listening?: string
  /** Bubble headline for a failed speech round (the reason is appended by the caller). */
  readonly speechFailed?: string
  /** Bubble text when the mic button is clicked without a shell bridge. */
  readonly speechUnavailable?: string
  /** Bubble headline for a failed send round (the reason is appended by the caller). */
  readonly promptFailed?: string
  /** Bubble text shown between a user prompt and the first assistant reply. */
  readonly thinking?: string
  /** Expanded panel title. */
  readonly title?: string
  /** Expanded panel subtitle. */
  readonly subtitle?: string
  /** Status line while idle. */
  readonly statusIdle?: string
  /** Status line while the agent is mid-turn. */
  readonly statusThinking?: string
  /** Status line while the microphone is live. */
  readonly statusListening?: string
  /** Status line while a reply is being spoken. */
  readonly statusSpeaking?: string
  /** Mini avatar label while a voice-command shortcut round is live. */
  readonly voiceCommandListening?: string
  /** Speaker toggle label while voice replies are on. */
  readonly voiceOn?: string
  /** Speaker toggle label while voice replies are muted. */
  readonly voiceOff?: string
  /** Headline for a failed speech-synthesis round. */
  readonly voiceFailed?: string
  /** Welcome headline shown for an empty conversation. */
  readonly welcome?: string
  /** Welcome hint shown for an empty conversation. */
  readonly empty?: string
  /** Textarea placeholder. */
  readonly placeholder?: string
  /** Send button label. */
  readonly send?: string
  /** Composer action label while a turn is running (replaces Send). */
  readonly stop?: string
  /** System message shown after a turn is interrupted or cancelled. */
  readonly taskStopped?: string
  /** Keyboard hint under the composer. */
  readonly sendHint?: string
  /** Textarea accessible label. */
  readonly inputLabel?: string
  /** History drawer headline and collapsed entry label. */
  readonly history?: string
  /** Accessible label of the button that opens the history drawer. */
  readonly historyOpen?: string
  /** Accessible label of the button that closes the history drawer. */
  readonly historyClose?: string
  /** Label of the button that starts a fresh session. */
  readonly newSession?: string
  /** Compact label for the always-visible header action. */
  readonly newSessionShort?: string
  /** Label while a fresh session is being created. */
  readonly newSessionPending?: string
  /** Prefix for a failed session creation. */
  readonly newSessionFailed?: string
  /** Per-row remove action label. */
  readonly deleteSession?: string
  /** Confirmation copy explaining what removal does. */
  readonly deleteSessionConfirm?: string
  /** Confirm action label. */
  readonly deleteSessionAccept?: string
  /** Cancel action label. */
  readonly deleteSessionCancel?: string
  /** Label while removal is in flight. */
  readonly deleteSessionPending?: string
  /** Prefix for a failed removal. */
  readonly deleteSessionFailed?: string
  /** Right-click action that returns the floating icon to the tray. */
  readonly hideIcon?: string
  /** Section headline for the session list. */
  readonly sessions?: string
  /** Section headline for the current conversation's context. */
  readonly context?: string
  /** Unit suffix for the context message count. */
  readonly contextCount?: string
  /** Placeholder when the host catalog lists no session. */
  readonly noSessions?: string
  /** Session group for today before noon. */
  readonly groupMorning?: string
  /** Session group for today after noon. */
  readonly groupAfternoon?: string
  /** Session group for every earlier day. */
  readonly groupEarlier?: string
  /** Badge for a session that is still running. */
  readonly sessionRunning?: string
  /** Context preview label for a user entry. */
  readonly roleUser?: string
  /** Context preview label for an assistant entry. */
  readonly roleAssistant?: string
  /** Context preview label for a system entry. */
  readonly roleSystem?: string
  /** Collapsible thinking block headline. */
  readonly thinkingProcess?: string
  /** Accessible label of the button that expands the thinking block. */
  readonly showThinking?: string
  /** Accessible label of the button that collapses the thinking block. */
  readonly hideThinking?: string
  /** Badge while reasoning deltas are still arriving. */
  readonly thinkingStreaming?: string
  /** Badge once the reasoning stream has settled. */
  readonly thinkingDone?: string
  /** Collapsible turn-process block headline. */
  readonly processTitle?: string
  /** Accessible label of the button that expands the process block. */
  readonly showProcess?: string
  /** Accessible label of the button that collapses the process block. */
  readonly hideProcess?: string
  /** Kind label for a reasoning step in the process. */
  readonly processThinking?: string
  /** Kind label for a tool call in the process. */
  readonly processToolCall?: string
  /** Kind label for a tool result in the process. */
  readonly processToolResult?: string
  /** Settings drawer headline and collapsed entry label. */
  readonly settings?: string
  /** Accessible label of the button that opens settings. */
  readonly settingsOpen?: string
  /** Accessible label of the button that closes settings. */
  readonly settingsClose?: string
  /** Section headline for model settings. */
  readonly modelSection?: string
  /** Label for the effective model selection. */
  readonly modelCurrent?: string
  /** Label of the dropdown option that switches to a typed model id. */
  readonly modelCustom?: string
  /** Label for the provider selector. */
  readonly modelProvider?: string
  /** Label for the exclusive model dropdown. */
  readonly modelSelect?: string
  /** Label for the model id input. */
  readonly modelId?: string
  /** Placeholder for the model id input. */
  readonly modelIdPlaceholder?: string
  /** Label of the button that applies a selection. */
  readonly modelApply?: string
  /** Status while the catalog loads. */
  readonly modelLoading?: string
  /** Status while a selection is being installed. */
  readonly modelApplying?: string
  /** Headline for providers whose catalog lookup failed. */
  readonly modelFailures?: string
  /** Explains that the built-in entry and the typed id are exclusive. */
  readonly modelHint?: string
  /** Section headline for the selected model's own API key. */
  readonly keySection?: string
  /** Label naming the model a key belongs to. */
  readonly keyModel?: string
  /** Status when no model is selected yet, so no key belongs to anything. */
  readonly keyModelMissing?: string
  /** Status line prefix for the selected model's key. */
  readonly keyRef?: string
  /** Accessible label for the API key input. */
  readonly keyInput?: string
  /** Placeholder for the API key input. */
  readonly keyPlaceholder?: string
  /** Button label while a key is being stored. */
  readonly keySaving?: string
  /** Status when the model already has a key. */
  readonly keyConfigured?: string
  /** Status when the model has no key of its own. */
  readonly keyMissing?: string
  /** Note for a key that fails the input-format check. */
  readonly keyInvalid?: string
  /** Explains where the key is stored and when it takes effect. */
  readonly keyHint?: string
  /** Suffix for an installed provider route that is not enabled yet. */
  readonly providerUnregistered?: string
  /** Headline when enabling a provider route fails. */
  readonly providerEnableFailed?: string
  /** Button label while a provider route is being enabled. */
  readonly providerEnabling?: string
  /** Subtitle of the standalone settings window. */
  readonly settingsHint?: string
  /** Title of the standalone model-settings page. */
  readonly modelsTitle?: string
  /** Subtitle of the standalone model-settings page. */
  readonly modelsHint?: string
  /** Button that opens the model-settings page from the settings window. */
  readonly modelsOpen?: string
  /** Headline of the front-line model card. */
  readonly roleFront?: string
  /** Headline of the background-task model card. */
  readonly roleBack?: string
  /** Explains what the front-line model is for. */
  readonly roleFrontHint?: string
  /** Explains what the background model is for. */
  readonly roleBackHint?: string
  /** Label for the reasoning-effort selector. */
  readonly effortLabel?: string
  /** Dropdown option that leaves the reasoning effort to the model default. */
  readonly effortFollow?: string
  /** Status and checkbox label for a role that follows the deployment default. */
  readonly followDefault?: string
  /** Apply button of a model role card. */
  readonly modelsApply?: string
  /** States that the front line always runs without thinking. */
  readonly frontThinkingOff?: string
  /** Warns that the chosen front model cannot turn thinking off. */
  readonly frontThinkingUnsupported?: string
  /** Explains that the provider dropdown contains every installed route. */
  readonly providerHint?: string
  /** Fallback title of the standalone result panel. */
  readonly panelTitle?: string
  /** Accessible label of the result-panel close button. */
  readonly panelClose?: string
  /** Label of the button that submits a choice answer. */
  readonly panelSubmit?: string
  /** Fallback alt text for a result image. */
  readonly panelImageAlt?: string
  /** Copy button label inside a rendered Markdown code fence. */
  readonly markdownCopyLabel?: string
  /** Confirmation after copying a Markdown code fence. */
  readonly markdownCopiedLabel?: string
  /** Heading for rendered Markdown footnotes. */
  readonly markdownFootnotes?: string
  /** Section headline for result-panel preferences. */
  readonly panelSection?: string
  /** Label of the master result-panel switch. */
  readonly panelEnable?: string
  /** Label of the auto-hide delay selector. */
  readonly panelAutoHide?: string
  /** Hint under the result-panel preferences. */
  readonly panelHint?: string
  /** Unit suffix for a numeric auto-hide delay. */
  readonly panelSeconds?: string
  /** Auto-hide option: never. */
  readonly panelHideNever?: string
  /** Section headline for full-duplex voice preferences. */
  readonly voiceSection?: string
  /** Label of the full-duplex orchestrator switch. */
  readonly voiceEnable?: string
  /** Hint under the full-duplex voice preferences. */
  readonly voiceHint?: string
  /** Note shown when an environment override currently wins. */
  readonly voiceOverridden?: string
  /** Active-mode line when the full-duplex orchestrator is running. */
  readonly voiceActiveOn?: string
  /** Active-mode line when the half-duplex round is running. */
  readonly voiceActiveOff?: string
  /** Label of the spoken-reply tier selector. */
  readonly voiceTtsLabel?: string
  /** Tier option: the macOS system voice. */
  readonly voiceTtsSystem?: string
  /** Tier option: the local Piper voice. */
  readonly voiceTtsPiper?: string
  /** Hint under the spoken-reply tier selector. */
  readonly voiceTtsHint?: string
  /** Active-tier line when the local Piper voice is running. */
  readonly voiceTtsActivePiper?: string
  /** Active-tier line when the system voice is running. */
  readonly voiceTtsActiveSystem?: string
  /** Note shown when an environment override currently wins the tier. */
  readonly voiceTtsOverridden?: string
  /** Prefix for a standing condition about the voice pipeline in this process. */
  readonly voiceNotice?: string
  /** Section headline for the live background-task board. */
  readonly tasksTitle?: string
  /** Phase label for a task that was received but has no session yet. */
  readonly taskReceived?: string
  /** Phase label for a task whose session is mid-turn. */
  readonly taskRunning?: string
  /** Phase label for a task whose result is ready to speak. */
  readonly taskReady?: string
  /** Phase label for the task that currently owns the audio output. */
  readonly taskSpeaking?: string
  /** Phase label for a task whose result was spoken. */
  readonly taskDone?: string
  /** Phase label for a cancelled task. */
  readonly taskCancelled?: string
  /** Phase label for a failed task. */
  readonly taskFailed?: string
  /** Phase label for a task whose unspoken result expired. */
  readonly taskExpired?: string
  /** Badge for a result waiting for its turn to speak. */
  readonly taskQueued?: string
  /** Button label that runs one connectivity test against the selected model. */
  readonly probeTest?: string
  /** Status while the connectivity test is in flight. */
  readonly probeTesting?: string
  /** Status once the selected model answered the test prompt. */
  readonly probeOk?: string
  /** Prefix for a failed connectivity test (the reason is appended by the caller). */
  readonly probeFailed?: string
  /** Section headline for a user-defined provider route. */
  readonly customSection?: string
  /** Label for the custom route id input. */
  readonly customRoute?: string
  /** Placeholder for the custom route id input. */
  readonly customRoutePlaceholder?: string
  /** Label for the custom provider display name input. */
  readonly customDisplayName?: string
  /** Label for the custom provider base URL input. */
  readonly customBaseUrl?: string
  /** Placeholder for the custom provider base URL input. */
  readonly customBaseUrlPlaceholder?: string
  /** Label for the custom provider protocol selector. */
  readonly customApi?: string
  /** Label for the custom provider model id input. */
  readonly customModel?: string
  /** Label for the custom provider API key input. */
  readonly customKey?: string
  /** Placeholder for the custom provider API key input. */
  readonly customKeyPlaceholder?: string
  /** Button label that interrogates the draft endpoint. */
  readonly customDiscover?: string
  /** Button label that stores and enables the custom route. */
  readonly customSave?: string
  /** Button label while the custom route is being stored. */
  readonly customSaving?: string
  /** Prefix for the model ids a draft endpoint disclosed. */
  readonly customDiscovered?: string
  /** Hint under the custom provider form. */
  readonly customHint?: string
  /** Prefix for a custom provider draft that cannot be stored. */
  readonly customIssue?: string
  /** Draft issue: the route id is not a lowercase slug. */
  readonly customIssueRoute?: string
  /** Draft issue: the route id already exists. */
  readonly customIssueRouteTaken?: string
  /** Draft issue: the base URL is not an http(s) endpoint. */
  readonly customIssueBaseUrl?: string
  /** Draft issue: no protocol was selected. */
  readonly customIssueApi?: string
  /** Draft issue: no model id was typed. */
  readonly customIssueModel?: string
}

/** Every field resolved to a concrete string. */
export type PixiesResolvedMessages = Required<PixiesPanelMessages>

/** The plugin's default (Simplified Chinese) interaction copy. */
export const defaultPixiesMessages: PixiesResolvedMessages = {
  approval: '需要你的确认',
  question: '有个问题想问你',
  expand: '展开对话',
  mic: '语音输入',
  micActive: '正在聆听',
  collapse: '收起',
  listening: '正在聆听…',
  speechFailed: '语音输入失败',
  speechUnavailable: '语音输入需要桌面窗口，当前页面不可用',
  promptFailed: '发送失败',
  thinking: '思考中…',
  title: 'Pixies · 蜘蛛侠',
  subtitle: '你的桌面 AI 伙伴',
  statusIdle: '随时待命',
  statusThinking: '正在思考',
  statusListening: '正在聆听',
  statusSpeaking: '正在播报',
  voiceCommandListening: '正在接受语音指令',
  voiceOn: '语音回复已开启',
  voiceOff: '语音回复已关闭',
  voiceFailed: '语音播报失败',
  welcome: '嘿，我是 Pixies！',
  empty: '在下面直接输入，或点麦克风说话。拖动顶部可以把我放到屏幕任何地方。',
  placeholder: '给 Pixies 发消息…',
  send: '发送',
  stop: '停止',
  taskStopped: '任务已停止',
  sendHint: 'Enter 发送 · Shift+Enter 换行 · Esc 收起 · ⌘⇧J 语音指令 · ⌘⇧K 展开/收起',
  inputLabel: '消息输入框',
  history: '历史会话',
  historyOpen: '展开历史会话',
  historyClose: '收起历史会话',
  newSession: '新建会话',
  newSessionShort: '新建',
  newSessionPending: '创建中…',
  newSessionFailed: '新建会话失败',
  deleteSession: '删除会话',
  deleteSessionConfirm: '确定从历史中移除该会话？会话记录会保留，可在设置中恢复。',
  deleteSessionAccept: '删除',
  deleteSessionCancel: '取消',
  deleteSessionPending: '删除中…',
  deleteSessionFailed: '删除会话失败',
  hideIcon: '隐藏到通知栏',
  sessions: '会话',
  context: '本轮上下文',
  contextCount: '条消息',
  noSessions: '暂无历史会话',
  groupMorning: '今天上午',
  groupAfternoon: '今天下午',
  groupEarlier: '更早',
  sessionRunning: '进行中',
  roleUser: '你',
  roleAssistant: 'Pixies',
  roleSystem: '系统',
  thinkingProcess: '思考过程',
  showThinking: '展开思考过程',
  hideThinking: '收起思考过程',
  thinkingStreaming: '生成中',
  thinkingDone: '已完成',
  processTitle: '执行过程',
  showProcess: '展开执行过程',
  hideProcess: '收起执行过程',
  processThinking: '思考',
  processToolCall: '工具调用',
  processToolResult: '工具结果',
  settings: '设置',
  settingsOpen: '打开设置',
  settingsClose: '关闭设置',
  modelSection: '模型',
  modelCurrent: '当前模型',
  modelCustom: '自定义模型…',
  modelProvider: '提供商',
  modelSelect: '选择模型',
  modelId: '模型 ID',
  modelIdPlaceholder: '输入模型 ID',
  modelApply: '应用',
  modelLoading: '加载中',
  modelApplying: '应用中',
  modelFailures: '部分模型加载失败',
  modelHint: '从下拉里选一个内置模型，或选「自定义模型…」填写模型 ID；两者互斥，只应用当前选中的那一个',
  keySection: '所选模型的 API Key',
  keyModel: '这个模型',
  keyModelMissing: '请先选择或填写模型 ID',
  keyRef: '密钥状态',
  keyInput: 'API Key',
  keyPlaceholder: '粘贴这个模型的 API Key（留空则不改动）',
  keySaving: '保存中',
  keyConfigured: '已配置',
  keyMissing: '未配置',
  keyInvalid: 'Key 格式不正确：请勿粘贴 NAME=value 或带引号的整行',
  keyHint: '每个模型各自保存一把 API Key：切换模型会显示它自己已保存的密钥，点「应用」后模型与它的密钥一起生效；没有单独保存密钥的模型沿用当前生效的密钥',
  providerUnregistered: '（未启用）',
  providerEnableFailed: '启用提供商失败',
  providerEnabling: '启用中',
  settingsHint: '选择模型并填写它自己的 API Key，改动会作用于当前会话',
  modelsTitle: '模型设置',
  modelsHint: '前台负责直接回答与追问，要求快；后台负责任务会话，可以更重。两者各用各的模型与思考强度',
  modelsOpen: '打开模型设置',
  roleFront: '前台模型',
  roleBack: '后台模型',
  roleFrontHint: '用于直接回答与追问，优先响应速度',
  roleBackHint: '用于后台任务会话，可以承担更重的工作',
  effortLabel: '思考强度',
  effortFollow: '跟随模型默认',
  followDefault: '跟随部署默认',
  modelsApply: '应用',
  frontThinkingOff: '前台固定关闭思考（不可选）',
  frontThinkingUnsupported: '该模型没有声明可关闭思考的档位，接口可能仍会思考；建议给前台换一个非思考模型',
  providerHint: '下拉包含所有已安装的内置方案；标注「未启用」的方案会在应用时自动启用',
  panelTitle: '任务结果',
  panelClose: '关闭面板',
  panelSubmit: '提交',
  panelImageAlt: '结果图片',
  markdownCopyLabel: '复制',
  markdownCopiedLabel: '已复制',
  markdownFootnotes: '脚注',
  panelSection: '结果面板',
  panelEnable: '显示结果面板',
  panelAutoHide: '自动隐藏',
  panelHint: '面板默认在屏幕右上角显示任务结果；含选择项的面板会等待你的回答，不会自动隐藏',
  panelSeconds: ' 秒后',
  panelHideNever: '不隐藏',
  voiceSection: '全双工语音',
  voiceEnable: '启用全双工语音',
  voiceHint: '开启后由语音编排器接管语音指令，可以边听边说并并发执行任务；改动在重启 Pixies 后生效。关闭时沿用原有的半双工语音链路。',
  voiceOverridden: '环境变量 DSH_PIXIES_VOICE_ORCHESTRATOR 当前覆盖了此设置',
  voiceActiveOn: '当前生效：全双工',
  voiceActiveOff: '当前生效：半双工（默认）',
  voiceTtsLabel: '语音输出引擎',
  voiceTtsSystem: '系统语音（AVSpeechSynthesizer）',
  voiceTtsPiper: '本地 Piper（离线）',
  voiceTtsHint: '本地 Piper 首次使用会下载约 80MB 中文音色权重并需要 sherpa-onnx 运行时；运行时或权重不可用时自动回退到系统语音。改动在重启 Pixies 后生效。',
  voiceTtsActivePiper: '当前生效：本地 Piper',
  voiceTtsActiveSystem: '当前生效：系统语音（默认）',
  voiceTtsOverridden: '环境变量 DSH_PIXIES_TTS 当前覆盖了此设置',
  voiceNotice: '语音运行提示',
  tasksTitle: '后台任务',
  taskReceived: '已接收',
  taskRunning: '执行中',
  taskReady: '待播报',
  taskSpeaking: '播报中',
  taskDone: '已完成',
  taskCancelled: '已取消',
  taskFailed: '失败',
  taskExpired: '已过期',
  taskQueued: '排队播报',
  probeTest: '测试连通',
  probeTesting: '测试中…',
  probeOk: '连通正常',
  probeFailed: '连通失败',
  customSection: '自定义提供商',
  customRoute: '路由 ID',
  customRoutePlaceholder: '例如 my-gateway',
  customDisplayName: '显示名称',
  customBaseUrl: 'Base URL',
  customBaseUrlPlaceholder: 'https://api.example.com/v1',
  customApi: '协议',
  customModel: '模型 ID',
  customKey: 'API Key',
  customKeyPlaceholder: '粘贴该提供商的 API Key（留空则改用环境变量）',
  customDiscover: '测试连通',
  customSave: '保存并启用',
  customSaving: '保存中…',
  customDiscovered: '端点返回的模型',
  customHint: '自定义提供商会写入 llm-pi-ai 配置（Base URL + 协议 + 模型），保存后自动启用并选中；已存在的路由 ID 会被拒绝，避免覆盖内置方案',
  customIssue: '无法保存',
  customIssueRoute: '路由 ID 只能包含小写字母、数字和连字符',
  customIssueRouteTaken: '该路由 ID 已存在，请换一个',
  customIssueBaseUrl: 'Base URL 必须是 http(s) 地址',
  customIssueApi: '请选择协议',
  customIssueModel: '请填写模型 ID',
}

/**
 * Merge a partial caller dictionary over the defaults. Undefined fields do not
 * erase a default, so callers can override one label at a time.
 * @param messages - caller-provided copy, possibly partial.
 * @returns a dictionary with every field defined.
 */
export function resolvePixiesMessages(messages: PixiesPanelMessages = {}): PixiesResolvedMessages {
  const resolved: Record<string, string> = { ...defaultPixiesMessages }
  for (const [key, value] of Object.entries(messages)) {
    if (typeof value === 'string') resolved[key] = value
  }
  return resolved as unknown as PixiesResolvedMessages
}

/** Mood keys the conversation view uses for its status chip and bubble. */
export type PixiesLiveMood = PixiesMood | 'error'
