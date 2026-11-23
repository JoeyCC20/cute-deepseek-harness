# Pixies 全双工语音改造 · 实施计划

> 状态：**计划已定稿，尚未开工，代码零改动**。
> 配套：[architecture.md](architecture.md)（架构与通信矩阵）、[tasks.md](tasks.md)（任务状态）。
> 前置决策见 `architecture.md` 第 0 节；实施前需要的用户输入见本文第 7 节。

## 1. 总原则

1. **在现有 pixies 上改**：新插件承载全新语音子系统，宿主只留 4 个接线点；不推倒重写、不 fork 副本。
2. **原项目代码零改动**：只新增文件/插件 + 修改 pixies 三棵树内文件；生成物（catalog / tsconfig / lockfile）单独 commit，冲突一律重跑生成器。
3. **后端模型与现有工具集零改动**：转写文本照旧 `session.prompt`，不注册新 tool，不动 `ctx.llm` / session 格式 / mux。
4. **音频不进 session log**：只有转写文本是模型可见输入，天然满足 Model-visible ⟺ logged。
5. **配置结构一次建全、UI 分期**：避免将来加字段牵动所有 consumer。
6. **可回退**：旧半双工链路保留为设置项 fallback，全双工开关可一键切回。

## 2. 阶段总览

| 阶段 | 目标 | 状态 | 退出条件 |
|---|---|---|---|
| P0 | 可行性 spike，把不确定性打掉 | 未开始 | AEC、sherpa、延迟基线、模型体积全部有实测结论 |
| P1 | 最小全双工闭环（本地档） | 未开始 | 免按键一回合可跑，barge-in + cancel 生效，端到端 <1s |
| P2 | 三档 TTS + 设置页 + 生成物同步 | 未开始 | Piper / Kokoro / MiniMax 热切换，密钥不进 renderer，gates 全绿 |
| P3 | 扩展位兑现、性能回归、打包与文档 | 未开始 | 远端 ASR 扩展位可验证，取消策略优化，macOS 包可安装 |

## 3. P0 · 可行性 spike

**目标**：验证 4 个决定架构成立与否的硬点，不写产品代码。

| 交付物 | 落点 | 验收 |
|---|---|---|
| 采集/播放最小 demo：`getUserMedia`(AEC/NS/AGC) → AudioWorklet 16k PCM → Web Audio 播放 | `apps/pixies/src/voice/*`（可先放 spike 目录） | 播放中说话不误触发；barge-in 停止 <50ms |
| **AEC 跨 IPC 验证**：PCM 回灌后回声消除是否仍生效 | 同上 | 结论明确；若失效，确定"播放留在 renderer、推理放 sidecar"的变体 |
| sherpa-onnx 版本能力核实：Node/native binding、macOS arm64+x64 预编译、自带 Silero VAD 与端点检测、中文流式模型 | `voice-engine` spike + 本地缓存 | 给出选定包名/版本/模型与体积、内存、首字延迟实测 |
| ONNX TTS 运行时核实：能否与 ASR 共用一套运行时 | 同上 | 避免双份二进制；Piper / Kokoro 权重体积与首句延迟实测 |
| 延迟基线表 | 本文 `architecture.md` 第 9 节的实测回填 | 每个环节有数字 |
| 依赖与生成物策略确认 | 新包 `package.json` 草案 | 明确哪些是 npm 依赖（改 lockfile）、哪些是模型权重（按需下载） |

**风险兜底**：若 sherpa-onnx 不自带可用 VAD，引入 Silero VAD ONNX / `@ricky0123/vad-web` 作为独立 `VadProvider` 实现，不改编排层。

## 4. P1 · 最小全双工闭环

**目标**：本地 ASR + Piper + 编排状态机 + 现有 session，跑通一回合。

| 交付物 | 落点 |
|---|---|
| `VoiceOrchestrator` 状态机（LISTEN/THINK/SPEAK/BARGE_IN）、partial 稳定化、TTS 分句队列 | `apps/pixies/src/voice/voice-orchestrator.ts` |
| 三轴 Provider 接口与 `AsrProvider` / `TtsProvider`(Piper) / `VadProvider` 实现 | 新插件 `src/providers/*` |
| `voice-engine` 子进程：二进制 PCM 帧 + NDJSON 控制，effect disposer 回收 | `apps/pixies/src/voice-engine/*` |
| preload 新通道 + main IPC + `voice-engine` spawn | `preload-app.ts`、`main.ts` |
| `shell.tsx` 收敛为 `startVoice()` / `onTranscriptFinal()` 两个接线点 | `packages/extensions/pixies/src/client/shell.tsx` |
| `TurnPolicy` 默认 `cancel`（`replace`）、`cancelScope` 默认 `turn`、barge-in 置信度门禁 | 编排层 |
| **强杀副作用工具**：cancel 经 `exec.signal` 传播，v1 简单统一中止 | 编排层 + 现有 cancel 路径 |
| 旧半双工链路保留为 fallback + 设置开关 | `speech.ts` / `voice.ts` / Swift helper |
| 单测：状态机、barge-in、cancel、fake audio source + 录制样本回放 | `apps/pixies/tests/voice-*` |

**验收门槛**：

- 说完 → 首句出声 <1s（本地档）；barge-in 停止 <50ms；无误触发误杀（录制样本集）。
- cancel 后：已生成文本仍在 transcript、不再播报；**结果面板 waterfall/answerer 能正确复位**、无悬挂 Promise；工具清理无残留。
- `pnpm exec vitest run packages/extensions/pixies apps/pixies` 绿；`tsc -b tsconfig.client.json` 绿；`git diff --check` 绿。

## 5. P2 · 三档 TTS + 设置页 + 生成物

**目标**：三档可用、配置可改、密钥安全、生成物同步。

| 交付物 | 落点 |
|---|---|
| **Piper**（默认档，已完成 P1） | `TtsProvider` 实现 |
| **Kokoro-82M**（音质档，量化 ONNX） | `TtsProvider` 实现 + 权重按需加载 |
| **MiniMax 远端档**：`RemoteTtsProvider` 抽象 `AsyncIterable<pcm>`，底层协议由适配器承担 | 新插件 `providers/remote-tts.ts` + `stream-proxy.ts` |
| `Config: z<Config>` 全字段 + `ctx.settings.installSection()` | 新插件 `src/config.ts` / `index.ts` |
| 设置页 Voice section：TTS 三档、MiniMax endpoint/model/voiceId/apiKeyRef、`turnPolicy`/`cancelScope` 字段预留 | `settings.tsx`、`locale.ts`、`client/index.ts` |
| 密钥链路：`ctx.remote.credentials.set` → `ctx.credentials` ref → Host 侧代理出网 | 设置页 + 新插件 |
| 权重分发：按需下载 + 版本校验 + 懒加载 + 切档 `dispose()` 释放 | 本地缓存管理器 |
| 生成物重跑并单独 commit：`pnpm-lock.yaml`、`config-catalog.*`、`module-graph.*`、`tsconfig.base.json` + aggregate references | 根（机器生成） |

**验收门槛**：

- 三档热切换成功；切离 Kokoro 后内存回落；Piper 离线可用。
- MiniMax 密钥不出现在 renderer 的任何存储/日志；设置页写入后可正常出声。
- `verify-config-catalog`、`verify-module-graph`、`verify-tsconfig-paths`、`verify-client-ui-i18n`、`pnpm run doc-sync` 全绿。
- 端到端远端档 <1.5s。

## 6. P3 · 扩展位、回归、打包

| 交付物 | 落点 | 验收 |
|---|---|---|
| 远端 ASR 扩展位兑现：`RemoteAsrProvider` 接口 + Config 字段 + 设置页占位（**不接真实服务**） | 新插件 | 单测可验证扩展点可插拔 |
| **cancelScope 后期优化**：按工具类型分级（幂等/只读不强杀，副作用型强杀） | 编排层 | 可配置、有测试；默认仍为 `turn` + 强杀 |
| `queue` 策略可选路径兑现（默认仍 `cancel`） | 编排层 + 设置页开关 | 切换生效、多句合并不乱序 |
| 全链路性能回归：延迟、内存、CPU、误触发率 | 测试 + 录制样本集 | 达到第 9 节预算 |
| macOS 打包：native 二进制签名、权重不进 asar、Office skills 资源齐备、权限归因 | `package-mac.ts`、签名脚本 | 安装包可启动、首次授权可用 |
| 文档更新：`apps/pixies/README.md` / `README.zh.md`、`apps/pixies/docs/*` 中受影响的现状描述 | pixies 树内文档 | 与实现一致 |
| 生成物最终重跑 + 单独 commit | 根（机器生成） | gates 全绿 |

## 7. 实施前需要用户提供的输入

| 输入 | 用于 | 何时 |
|---|---|---|
| MiniMax 接口文档 / endpoint、`model`、`voiceId`、鉴权方式、返回格式（PCM/Opus/MP3）、是否支持流式分块、限流与并发、中文音色、是否允许音频出境 | P2 远端 TTS 档 | **开始实现时**（用户已指定届时再问） |
| 若全局默认 TTS 需要改为 MiniMax（当前默认 Piper） | 一个 Config 默认值 | 开始实现时确认 |
| 生成物单独 commit + 重跑生成器的团队约定 | 交付流程 | P2 前 |

## 8. 测试与验证策略

- **单元**：编排状态机、barge-in 门禁、`TurnPolicy` / `cancelScope`、Provider Spec 解析、设置页配置读写 —— 用 fake audio source 与录制样本回放，保证 keyless、可重复。
- **集成**：`session.prompt` → 事件流 → transcript 的现有链路不回归；结果面板 waterfall 在 cancel 后复位。
- **手工音频验收**：真机麦克风/扬声器、回声、咳嗽/键盘噪声、连说多句、长工具执行中打断。
- **命令**（沿用 `apps/pixies/docs/behavior-map.md` 的验证路径）：
  `CI=1 pnpm exec vitest run packages/extensions/pixies packages/extensions/pixies-voice apps/pixies`、
  `tsc -b tsconfig.client.json`、`tsx scripts/run-oxlint.ts .`、`tsdown --env.DSH_BUILD_FACE client`、
  `pnpm run test:docs`、`pnpm run doc-sync`、`git diff --check`。
- **不做**：不新增 keyless session snapshot（未改 session 事件/模型可见输入）、不动双 SDK expected outputs、不动 `snapshots/`。

## 9. 回滚与降级

1. 设置页全双工开关关闭 → 回退到现有 Swift helper 半双工链路（J/Q/S 语义不变）。
2. 权重下载失败 / 引擎启动失败 → 自动降级到 `local-piper`；仍失败则降级到 macOS 原生 `AVSpeechSynthesizer` 播报文本。
3. 远端 MiniMax 不可用 → 降级本地档，不阻塞一回合。
4. 生成物冲突 → 不手工合并，rebase 后重跑生成器。

## 10. 明确不做

- 不实现 speech-to-speech / WebRTC `RTCPeerConnection` 实时语音模型；
- 不新增 session 事件、audio content block、`SESSION_FORMAT_VERSION` 迁移；
- 不注册新 agent tool、不改 `ctx.llm` / `LlmAdapter` / 现有工具集；
- 不改 `/api/remote.mux` 二进制限制、不改 `packages/api/gateway`；
- 不实现远端 ASR 真实服务（仅扩展位）；
- 不做 Windows / Linux 实现（接口预留）；
- 不自研推理内核、不引入 Vercel AI SDK。
