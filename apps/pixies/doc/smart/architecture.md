# Pixies 全双工语音改造 · 架构设计（定稿 v1）

> 文档状态：架构定稿，**代码零改动**。本文只描述设计，不代表已实现。
> 配套：[plan.md](plan.md)（实施阶段）、[tasks.md](tasks.md)（任务状态）。
> 现状依据：`../../docs/architecture.md`、`../../docs/components.md`、`../../docs/behavior-map.md`、`../../docs/research/rtc-survey.md`、`../../docs/research/runtime-flow.md`。

## 0. 决策快照

| 决策项 | 结论 |
|---|---|
| 交付形态 | **继续基于现有 pixies 改**，语音子系统整体写进新插件（局部重写）；不推倒重写、不 fork 副本 |
| 插件落位 | **A：标准 workspace 包** `packages/extensions/pixies-voice/`，`@deepseek-ai/dsh-*` 命名 |
| 原项目文件 | 代码零改动；允许新增文件/插件；生成物（catalog / tsconfig / lockfile）追加式变更，单独 commit 重跑生成器 |
| VAD / 采集 | WebRTC 用于 `getUserMedia` 的 **AEC/NS/AGC**；VAD 用 **sherpa-onnx 自带 Silero VAD + 端点检测**（P0 核实版本能力），必要时引入语义端点 |
| ASR | 先 **sherpa-onnx 本地流式**；`AsrProvider` 接口 + Config 字段 + 设置页占位齐全，**远端只留扩展位、不接真实服务** |
| TTS | **三档，默认 Piper**：`local-piper`（默认，低延迟）、`local-kokoro`（Kokoro-82M，音质）、`remote-minimax`（MiniMax，设置页配置，实现时再问接口细节） |
| 打断 | 前端 **即时 barge-in**；后端 `TurnPolicy` 默认 **`cancel`**（对应现有 `replace`），`queue` 可选、设置页将来切换 |
| 取消作用域 | `cancelScope` 默认 **`turn`**：停播报 + 停当前 turn + **强杀已在跑的副作用工具**（v1 简单实现，后期按成本优化分级） |
| 后端模型 | 使用现有逻辑，**零改动**；**不注册新 tool**；转写文本照旧 `session.prompt` |
| 平台 | 先只 **macOS** |
| 音频边界 | 音频不进 session log、不进 `ctx.llm`、不进 `/api/remote.mux`；只有转写文本是模型可见输入 → 零持久化格式变更 |

## 1. 目标与边界

**目标**：把现有"按轮半双工"（Swift helper `listen` 用固定 1.5s 静音判定、`speak` 整段朗读）改造成全双工：免按键持续监听、边播边听、随时打断、流式出声。

**明确不做**：

- 端到端 speech-to-speech / `RTCPeerConnection` 实时语音模型；
- 新增 `SessionEventMap` 事件、新增 audio `ContentBlockMap`、改 `ModelModalityMap`；
- 改 `/api/remote.mux` 协议（它拒 binary，`stream-server.ts:116` 会 `close(1003)`）；
- 注册新的 agent tool、改 `ctx.llm` adapter、改现有工具集；
- Windows / Linux 支持（接口预留，实现后置）。

## 2. 总体分层架构图

```mermaid
flowchart TB
  subgraph EXT["外部服务"]
    MM["MiniMax TTS API<br/>第三方远端服务 · 远端 TTS 档"]
    DSA["DeepSeek / llm-pi-ai<br/>现有后端模型 · 零改动"]
  end

  subgraph RN["Renderer · Chromium<br/>apps/pixies + packages/extensions/pixies/src/client"]
    MIC["getUserMedia + WebRTC AEC/NS/AGC<br/>浏览器内置 API · 非第三方库"]
    AW["AudioWorklet<br/>48k 采集 → 16k PCM"]
    PLAY["Web Audio 分句播放队列<br/>第三方权重解码后的 PCM"]
    ORCH["VoiceOrchestrator<br/>LISTEN / THINK / SPEAK / BARGE_IN<br/>TurnPolicy · cancelScope · barge-in 门禁"]
    UI["设置页 Voice section<br/>client/settings.tsx + locale.ts"]
    SESSUI["现有 transcript / WorkGroup<br/>零改动"]
    MIC --> AW --> ORCH
    ORCH --> PLAY
    PLAY -. "回声参考" .-> MIC
  end

  subgraph MAIN["Electron 主进程 · apps/pixies/src"]
    PRE["preload-app.ts<br/>contextBridge 新通道"]
    IPCM["main.ts<br/>ipcMain.handle / webContents.send"]
    ENG["voice-engine 子进程<br/>复用 speech.ts / voice.ts 的 spawn 模式"]
    TCC["macOS TCC 权限归因 + 签名<br/>沿用 Swift helper 机制"]
    PRE <--> IPCM
    IPCM <--> ENG
  end

  subgraph HOST["Host 子进程 · 普通 Node（ELECTRON_RUN_AS_NODE=1）"]
    subgraph NEW["新增插件 packages/extensions/pixies-voice/（A 落位）"]
      CFG["Config: z&lt;Config&gt;<br/>asr / tts / vad / turnPolicy / cancelScope / remote"]
      SETS["ctx.settings.installSection()<br/>设置卡片 slot"]
      CRED["ctx.credentials<br/>MiniMax apiKeyRef，密钥不出 Host"]
      PROXY["ctx.webServer.register / registerUpgrade<br/>/api/pixies-voice/* 音频流代理"]
      PROV["Provider 接口与 Spec<br/>AsrProvider / TtsProvider / VadProvider"]
    end
    subgraph OLD["原项目 · 零改动"]
      WEB["dsh-app:// → loopback HTTP<br/>hostCookie 认证"]
      MUX["/api/remote.mux<br/>仅 JSON 文本事件流"]
      SC["Session Controller / Agent loop<br/>user/message · assistant/message"]
      TOOLS["现有工具集<br/>含 show_result_panel waterfall"]
      LLMS["ctx.llm / LlmAdapter"]
    end
  end

  ORCH <-->|"Electron IPC：PCM ArrayBuffer 转移 + 控制事件"| PRE
  ORCH -->|"final 转写 → session.prompt(text, replace)"| SC
  SC -->|"现有 HTTP RPC 经 dsh-app://"| WEB
  SC <--> LLMS
  LLMS <-->|"HTTPS 流式"| DSA
  SC --> TOOLS
  SC -->|"session 事件经 $events"| MUX
  MUX -->|"feed → store → transcript"| SESSUI
  UI <-->|"ctx.remote.settings / credentials（现有 Remote API）"| SETS
  UI <-->|"配置读写"| CFG
  PROXY -->|"Host 侧 HTTPS，Cookie/Token 不出 renderer"| MM
  ORCH <-->|"远端 TTS 档：音频帧经主进程 → 插件代理"| PROXY
  CFG --> PROV
  CRED --> PROXY
```

## 3. 包与文件落点

### 3.1 新增（全部是新文件）

| 路径 | 职责 |
|---|---|
| `packages/extensions/pixies-voice/package.json` | 标准 workspace 包；`dsh.bundle.patch`、`dsh.client`、`peerDependencies: @deepseek-ai/cordis`、ESM |
| `packages/extensions/pixies-voice/pixies-voice.cordis.yml` | `- insert: - id: pixies-voice / name: @deepseek-ai/dsh-pixies-voice`（纯附加，不 claim waterfall） |
| `packages/extensions/pixies-voice/src/index.ts` | 插件入口：`Config` + `z<Config>`、`ctx.settings.installSection()`、`ctx.effect()` 注册 |
| `packages/extensions/pixies-voice/src/config.ts` | 字段定义与 `resolve(request): Spec`（显式默认，不藏 `?? default`） |
| `packages/extensions/pixies-voice/src/providers/*` | 三轴 Provider 接口 + 本地/远端实现（远端 ASR 只留接口） |
| `packages/extensions/pixies-voice/src/stream-proxy.ts` | `ctx.webServer.register()` / `registerUpgrade()` 挂载 `/api/pixies-voice/tts` 等流端点 |
| `packages/extensions/pixies-voice/src/client/*` | 设置卡片 slot（`settings.plugin.item`）、provider 描述 |
| `packages/extensions/pixies-voice/tsconfig*.json` / `tsdown.config.ts` | 包级 face 配置与构建 |
| `packages/extensions/pixies-voice/tests/*` | 配置、provider、代理的单测 |
| `apps/pixies/src/voice-engine/*` | 子进程入口：sherpa-onnx ASR/VAD + ONNX TTS 推理、二进制帧协议 |
| `apps/pixies/src/voice/*` | `audio-capture.ts`、`audio-player.ts`、`voice-orchestrator.ts`、`voice-bridge.ts`、`voice-settings.ts` |
| `apps/pixies/tests/voice-*` | 编排状态机、barge-in、cancel 策略测试（fake audio source + 录制样本回放） |

### 3.2 修改（仅 pixies 三棵树内）

| 路径 | 改动 |
|---|---|
| `apps/pixies/scripts/stage.ts:32-35` | `PIXIES_BUNDLES` 增加第三个 bundle（`lib/index.js`，若有 client 产物再加 `lib/client.js`） |
| `apps/pixies/scripts/package-mac.ts:36-38` | `BUNDLE_ROOTS` / `PROFILE_BUNDLES` 同步加一条；模型权重不进 asar |
| `apps/pixies/scripts/dev.ts` | 若新包有 client 产物，补构建产物检查 |
| `apps/pixies/src/preload-app.ts` | 新 bridge 方法 + `ipcRenderer.on` 通道 |
| `apps/pixies/src/main.ts` | 新 `ipcMain.handle` / `webContents.send`、`voice-engine` spawn、TCC 归因 |
| `apps/pixies/src/speech.ts` / `voice.ts` | 半双工链路保留为设置项 fallback；新增引擎控制器 |
| `apps/pixies/src/panel-settings.ts` 附近 | 仿其纯策略模块放 `voice-settings.ts` |
| `packages/extensions/pixies/src/client/shell.tsx` | 只留 `startVoice()` / `onTranscriptFinal()` 两个接线点；`onSpeech` / `speakReply` 分支改为走编排层 |
| `packages/extensions/pixies/src/client/settings.tsx` + `locale.ts` | Voice section（provider 三档、MiniMax 配置、开关）；文案过 `verify-client-ui-i18n` |
| `packages/extensions/pixies/src/client/index.ts` | settings face 注入新 store / 卡片 |
| `apps/pixies/README.md` / `README.zh.md` 等 | 语音能力说明（pixies 树内文档） |

### 3.3 零改动（原项目代码）

`packages/core/*`、`packages/api/*`、`packages/llm/*`、`packages/host/*`、`packages/boot/*`、`packages/extensions/pixies-panel/*`（如无需）、`docs/**`（根）、`website/**`、`snapshots/**`、`python/**`、根 `package.json` / `scripts/**` / `pnpm-workspace.yaml`。

### 3.4 生成物（机器维护，单独 commit 重跑生成器）

| 文件 | 生成命令 | 触发原因 |
|---|---|---|
| `pnpm-lock.yaml` | `pnpm install --lockfile-only` | 新增 workspace 包 + npm 依赖 |
| `docs/config-catalog.md` + `.zh.md` + `.i18n.yaml` + `website/.generated/*` | `pnpm gen-config-catalog`、`verify-translation-pairing --write`、`docs:build` | `gen-config-catalog.ts:682` 全量 glob `packages/*/*`，新包必占一行 |
| `docs/module-graph.*` | `pnpm gen-module-graph` | `package-graph.ts:37-42`，`@deepseek-ai/dsh-*` 命名必入图 |
| `tsconfig.base.json` + `tsconfig.host.json` / `client.json` references | `pnpm gen-tsconfig-paths` | `gen-tsconfig-paths.ts:73-86`；aggregate references 需显式登记新包 |

冲突处理约定：**不手工合并生成物，rebase 后重跑生成器**。

## 4. 通信矩阵

| 源 → 目标 | 通道 | 载荷 | 认证 / 约束 | 落点 |
|---|---|---|---|---|
| Renderer ↔ Electron main | Electron IPC（`invoke/handle` + `webContents.send`） | 16k 单声道 PCM **ArrayBuffer 转移**（32KB/s，双工 64KB/s）+ 控制事件 `ready/partial/final/barge-in/state/error` | `contextBridge` 白名单；**禁止 JSON/base64 传音频** | `preload-app.ts`、`main.ts` |
| main ↔ voice-engine 子进程 | stdio：二进制 PCM 帧 + NDJSON 控制 | PCM / `partial` / `final` / `vad` / `tts-chunk` | 复用 `speech.ts` / `voice.ts` 的 spawn 模式；effect disposer 负责回收 | `apps/pixies/src/voice-engine/*` |
| Renderer → Host | `dsh-app://app` → loopback HTTP | `session.prompt` RPC、设置/凭据 Remote API | `hostCookie` + ready URL token；`forwardToPixiesHost` 重写 4 个头 | 原项目 `host-proxy.ts`（零改动） |
| Host → Renderer | `/api/remote.mux` 单 WebSocket，`$events` 逻辑流 | JSON session 事件（`turn/start`、`tool/call`、`assistant/message`…） | **仅 lossless JSON，binary 拒 1003**；音频绝不走此通道 | 原项目 gateway（零改动） |
| 新插件 → Host webserver | `ctx.webServer.register()` / `registerUpgrade()` | `/api/pixies-voice/tts` 等流式端点 | 路径不得与既有具名路由冲突（`webserver/src/index.ts:165,180`） | 新插件 `stream-proxy.ts` |
| 新插件 → MiniMax | Host 侧 HTTPS / 流式 | 文本 → 音频分块 | `ctx.credentials` ref；密钥不进 renderer | 新插件 `providers/remote-tts.ts` |
| 设置页 ↔ 新插件 | `ctx.remote.settings` / `ctx.remote.credentials` | provider、endpoint、model、voiceId、apiKeyRef、`turnPolicy`、`cancelScope` | 与现有 model/API-key 设置同轨 | `settings.tsx` + 新插件 Config |
| 采集/播放 | Chromium `getUserMedia` + Web Audio | 48k 采集 → 16k PCM → 分句播放 | WebRTC AEC/NS/AGC；**P0 验证跨 IPC 回灌后 AEC 是否仍生效** | `apps/pixies/src/voice/*` |
| 后端 | `ctx.llm` → DeepSeek / pi-ai | 文本流式 + 现有 tool calls | 零改动 | 原项目 |

## 5. 层级职责

| 层 | 位置 | 职责 | 是否第三方 |
|---|---|---|---|
| L0 平台 | macOS / Chromium | TCC 麦克风授权、进程签名、WebRTC 音频处理 | 浏览器内置 / OS |
| L1 采集播放 | Renderer | `getUserMedia`、AudioWorklet 重采样、Web Audio 分句队列 | 浏览器内置 API |
| L2 编排 | Renderer `voice-orchestrator.ts` | 状态机、partial 稳定化、barge-in 门禁、`TurnPolicy` / `cancelScope`、TTS 队列、cancel 传播 | 自研（唯一自研部分） |
| L3 推理引擎 | main 的 `voice-engine` 子进程 | sherpa-onnx ASR/VAD、ONNX TTS 推理 | **第三方库 + 模型权重** |
| L4 插件服务 | Host 新插件 | Config、settings section、credentials、流代理、Provider Spec | 仓库内服务 + 少量 workspace 依赖 |
| L5 会话/模型 | Host 原项目（零改动） | session log、agent loop、`ctx.llm`、现有工具集、mux 事件流 | 仓库内 |
| L6 壳与 UI | `apps/pixies` + pixies client | 窗口、IPC、设置页、transcript | 仓库内 + React 18（已有） |

**自研边界**：只写 L2 编排状态机与 provider 适配；**不自研推理内核**（ONNX 解析、算子、量化、SIMD/WebGPU 调度全交给现有运行时）。

## 6. 第三方库与外部服务清单

| 名称 | 类型 | 用途 | 落位 | 新增 npm 依赖 | P0 核实项 |
|---|---|---|---|---|---|
| `sherpa-onnx`（Node/native binding） | **第三方库** | 流式 ASR + 内置 Silero VAD + 端点检测 | `voice-engine` 子进程 | 是 | 具体 npm 包名/版本、macOS arm64+x64 预编译可用性、是否自带 VAD |
| `onnxruntime-node`（或 sherpa-onnx 自带 TTS 运行时） | **第三方库** | Piper / Kokoro ONNX 推理 | `voice-engine` 子进程 | 是（或复用同一运行时） | 能否与 ASR 共用一套运行时，避免双份二进制 |
| Silero VAD ONNX 权重 | **模型权重** | VAD | 本地缓存，不进 npm/git/asar | 否 | 是否由 sherpa-onnx 自带 |
| Piper 中文 voice ONNX | **模型权重** | TTS 默认档 | 本地缓存 | 否 | 音色、许可、体积 |
| Kokoro-82M ONNX（量化版优先） | **模型权重** | TTS 音质档 | 本地缓存 | 否 | 量化版本、体积、首句延迟 |
| MiniMax TTS | **第三方远端服务** | TTS 远端档 | Host 插件代理 | 否 | 接口细节由用户实现前提供 |
| WebRTC / Web Audio / AudioWorklet | 浏览器内置 | AEC/NS/AGC、采集与播放 | Renderer | 否 | AEC 跨 IPC 有效性 |
| Electron IPC / `dsh-app://` | 框架与仓库内 | 跨进程通道 | `apps/pixies` | 否 | — |
| `@deepseek-ai/cordis`、`@deepseek-ai/schemastery` | 仓库内 workspace 依赖 | 插件注册、`z<Config>` | 新插件 | `workspace:^` | — |
| `ctx.webServer` / `ctx.settings` / `ctx.credentials` / `ctx.llm` | 仓库内服务 | 路由、配置、凭据、模型 | 新插件 / Host | 否 | — |
| React 18 | 已有依赖 | 设置页 UI | pixies client | 否 | — |

**运行时库（小、走 npm、改 lockfile）与模型权重（大、按需下载到本地缓存、不进 git）必须分开管理**。权重分发策略：首次切到该档时下载 + 版本校验 + 懒加载；provider 切换时 `dispose()` 释放内存，三档不同时常驻。

## 7. 关键时序

### 7.1 正常一回合

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as Renderer 编排层
  participant E as voice-engine
  participant M as Electron main
  participant H as Host（现有逻辑）
  participant P as 新插件

  U->>R: 说话
  R->>R: getUserMedia + AEC → AudioWorklet 16k PCM
  R->>E: IPC PCM ArrayBuffer（连续流）
  E->>E: Silero VAD + 端点检测 + sherpa 流式 ASR
  E-->>R: partial（更新 listening 草稿）
  E-->>R: final（端点确认）
  R->>H: session.prompt(finalText, 'replace')，source=voice
  H->>H: Session Controller → Agent loop → ctx.llm → 现有工具集
  H-->>R: /api/remote.mux 事件流（turn/tool/assistant）
  R->>R: feed → store → transcript（不改动）
  R->>E: 按句切分回复文本，请求 TTS
  alt 本地档（Piper / Kokoro）
    E-->>R: pcm chunks（首句优先）
  else 远端档（MiniMax）
    R->>P: 经 main 转发的 TTS 请求
    P->>P: credential ref 取密钥 → HTTPS 流式
    P-->>R: pcm chunks
  end
  R->>U: Web Audio 分句播放
```

### 7.2 barge-in + cancel（默认策略）

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as Renderer 编排层
  participant E as voice-engine
  participant H as Host

  Note over R: 正在播放回复
  U->>R: 开口说话
  R->>E: PCM 持续送入
  E-->>R: VAD 概率 + 连续语音时长
  R->>R: barge-in 门禁：≥150-250ms 连续语音 + 阈值 + AEC 余量
  R->>R: 立即停 TTS、清播放队列（<50ms，不排队）
  R->>H: cancelPixiesSession() / prompt(newText,'replace')
  H->>H: cancel 传播到 exec.signal → **强杀已在跑的副作用工具**
  H-->>R: 已生成文本仍写 transcript（历史不丢），不再播报
  R->>E: 新一轮 final 转写
  Note over R,H: cancelScope='turn' 默认；queue 可选、设置页将来切换
```

## 8. 关键设计契约

### 8.1 Provider 三轴 + 显式 Spec

| 轴 | 接口 | v1 实现 | 扩展位 |
|---|---|---|---|
| ASR | `AsrProvider`：`resolve(request): Spec` → `feed(pcm)` / `final()` | sherpa-onnx 本地 | `RemoteAsrProvider` 接口 + Config 字段 + 设置页占位，**不接真实服务** |
| TTS | `TtsProvider`：`synthesize(text) → AsyncIterable<pcm>` | Piper（默认）、Kokoro-82M、MiniMax 远端（**三档全实现**） | 加第四档 = 新增实现 + 一个选项 |
| VAD/端点 | `VadProvider` | sherpa-onnx 自带 Silero VAD + 端点（P0 核实） | 语义端点 / 换模型只换实现 |

每个 seam 具备 **Service Definition / Service Provider / Consumer** 三角色；注册走 `ctx.effect()` 并返回 disposer；默认值在 `resolve(request): Spec` 显式给出，不在 `run()` 里 `?? default`。

### 8.2 打断与取消

- **前端 barge-in 永远即时**（停 TTS、清播放队列、开始新一轮监听），不排队；
- **后端 `TurnPolicy`**：默认 `cancel`（复用现有 `VoiceCommandMode: 'replace' | 'queue'` 与 `cancelPixiesSession`），`queue` 保留、设置页将来切换；
- **`cancelScope`**：默认 `turn` —— 停播报 + 停当前 turn + **强杀已在跑的副作用工具**。v1 采用简单实现：cancel 传播到 `exec.signal`，工具统一中止；**后期优化**为按工具类型分级（幂等/可恢复/纯只读不强杀），列为 P3 任务；
- **barge-in 置信度门禁**：连续语音 150–250ms + VAD 概率阈值 + 播放尾能量余量，避免回声/咳嗽误杀；
- **历史保留**：已生成文本照旧写 transcript，只是不播报；
- **风险**：cancel 强杀副作用工具可能留下半途文件写入、命令中断，或使 `show_result_panel` 的 `user-questions/request` waterfall 悬挂（answerer 必须 `next()`，否则整条链被截断）→ P1 必须验证面板复位与工具清理。

### 8.3 可重建性与密钥

- 音频**不是模型可见输入**（后端 LLM 只收到转写文本）；文本经 `user/message` 已可从 session log 重建 → **不新增 session 事件、不改 `ContentBlockMap`、不 bump `SESSION_FORMAT_VERSION`、不动双 SDK 快照**；
- MiniMax 密钥走 `ctx.credentials` ref（设置页用 `ctx.remote.credentials.set`），Host 侧代理出网，renderer 只接收音频流；
- 远端 TTS 请求不写 session event（不是模型可见输入），但插件的流代理需有可观测日志用于排障（owner-local，不进 session）。

### 8.4 配置结构（结构一次建全，UI 分期）

| 配置组 | 字段 | v1 默认值 |
|---|---|---|
| `asr` | `provider`、`remote.baseURL` / `model` / `apiKeyRef` | `sherpa-onnx`；远端字段留空 |
| `tts` | `provider`、`remote.provider` / `baseURL` / `model` / `voiceId` / `apiKeyRef` / `streamFormat` | `local-piper`；`remote.provider = 'minimax'`，其余实现时按用户提供值填 |
| `vad` | `threshold`、`minSpeechMs`、`endSilenceMs`、`semanticEndpoint` | P0 实测标定 |
| `bargeIn` | `turnPolicy`、`cancelScope`、`confidenceMs` | `cancel` / `turn` / 150–250ms |
| `queue`（预留） | `maxPending`、`mergeWindowMs` | 仅结构，v1 不启用 |

全部为 `Config` 字段（仓库禁止硬编码 tunables）+ `ctx.settings.installSection()`；设置页第一期至少提供 TTS 三档与 MiniMax 配置区，`turnPolicy` / `cancelScope` 开关将来直接挂上，不改数据契约。

### 8.5 打包与组合

- `dsh.bundle.patch` 由原项目 `packages/boot/app-boot/src/profile.ts:887-895` **只读**消费；Pixies 通过 `stage.ts` 把新包 link 进 staged project 的 `node_modules` 并追加 `dsh.profile.bundles`；
- macOS 打包沿用现有 Swift helper 的 `Info.plist` + ad-hoc 签名 + LaunchServices 权限归因机制；新增 native 二进制需一并签名；
- Office skills 资源那个启动坑照旧要带齐（`apps/pixies/scripts/package-mac.ts`）。

## 9. 性能预算（目标值，P0 实测校准）

| 环节 | 目标 | 说明 |
|---|---|---|
| 采集 + AEC + 重采样 | 10–20ms | 只 macOS 可用 native，不受 WebGPU 机型差异影响 |
| VAD / 端点 | 30ms 窗 + 200–400ms 静音判定 | 中文语气词易误切，需语义端点兜底 |
| 流式 ASR（sherpa-onnx） | 首字 100–200ms，final 再 50–150ms | int8 量化、bilingual streaming 模型 |
| 后端 LLM turn | 300–800ms 首 token | 最大不可控项，靠 backchannel + 分句 TTS 掩盖 |
| TTS 首句 | Piper 50–150ms / Kokoro 150–400ms / MiniMax 200–600ms | **按句增量合成，绝不整段合成** |
| barge-in 停止 | <50ms | 清 `AudioBufferSourceNode` 队列 |
| 端到端（说完 → 首句出声） | 本地档 <1s，远端档 <1.5s | 验收门槛 |

| 档 | 磁盘（权重+运行时） | 常驻内存 |
|---|---|---|
| ASR + VAD | ~80–250MB | ~250–450MB |
| + Piper | +~60MB | +~100MB |
| + Kokoro-82M | +~300MB | +~400–700MB |
| + MiniMax 远端 | ~0 | ~0 |

持续 VAD+ASR 约 5–15% 单核；Piper 适合常驻，Kokoro 仅切档时加载。PCM 用 ArrayBuffer 转移，播放队列设上限，ASR partial 只保留未提交增量。**默认 `cancel` 消除了上一版 `queue` 的队列堆积风险**；新风险是误触发误杀，由 barge-in 门禁控制。

## 10. 风险与 P0 待验证

1. WebRTC AEC 要求采集与播放在同一 Chromium audio graph，PCM 跨 IPC 回灌后是否仍生效；若失效，把播放留在 renderer、只把推理放 sidecar。
2. sherpa-onnx 当前版本是否自带可用的 Silero VAD 与端点检测、Node binding 是否提供 macOS 双架构预编译。
3. 中文流式识别质量与端点误切率（需录制样本回放）。
4. cancel 强杀副作用工具后的清理正确性，尤其是结果面板 waterfall 悬挂与 answerer 复位。
5. MiniMax 流式协议与鉴权（实现前由用户提供）。
6. 模型权重分发：首次下载、版本校验、离线可用、不进 git/asar；native 二进制 codesign。
7. 生成物门：`verify-config-catalog`、`verify-module-graph`、`verify-tsconfig-paths`、`verify-client-ui-i18n`、`doc-sync`。

## 11. 为什么是"改"而不是"重写"

必须复用、与语音无关的重资产：三窗口生命周期与 `chrome.ts` 几何、`dsh-app://` cookie 重写 + WebSocket 头认证、`__DSH_BOOT__` 运行时模块加载、staged project / bundle patch / `package-mac` 打包链（含 Office skills 启动坑）、session 绑定与历史抽屉、文档式 transcript + WorkGroup 折叠、结果面板 waterfall claim、model/API-key gateway、locale i18n、macOS TCC 归因与签名、10 个测试 + 5 份交接文档。

真正要换的只有 `speech.ts` / `voice.ts` / Swift helper 这条半双工链路，以及 `shell.tsx` 的两个语音分支。允许新增插件后，新写的代码 100% 落在 `packages/extensions/pixies-voice/` 与 `apps/pixies/src/voice*`，宿主只留 4 个接线点 —— 已拿到重写的干净度，不需要推倒宿主。成本量级：改 2–3 周；推倒重写 6–10 周；fork 副本 4–6 周且长期双份维护。

**唯一该重写的判据**：连交互形态一起换掉（不要三窗口 / 结果面板 / 文档式 transcript / 会话历史），或新应用不再跑在原项目 Host 上。已明确"后端模型用现有逻辑"，故重写不成立。
