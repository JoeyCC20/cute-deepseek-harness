# Pixies 全双工语音改造 · 任务列表

> 更新时间：2026-11-22
> **当前状态：仅完成评估与文档整理，代码零改动；所有实现任务均未开始。**
> 配套：[architecture.md](architecture.md)（架构）、[plan.md](plan.md)（阶段与验收）。

## 状态定义与汇总

| 状态 | 含义 |
|---|---|
| `已完成` | 评估、决策或文档整理已产出结论 |
| `未开始` | 实施任务，尚未写任何代码 |
| `待输入` | 需要用户提供信息/拍板后才能开始 |

| 状态 | 数量 |
|---|---|
| 已完成 | **14** |
| 未开始 | **33** |
| 待输入 | **3** |
| 合计 | 50 |

阶段状态：P0 / P1 / P2 / P3 全部**未开始**；**不要直接开干**，下一动作是等用户确认后再进入 P0。

---

## A. 评估与决策（全部已完成）

| ID | 任务 | 状态 | 落点 / 依据 | 备注 |
|---|---|---|---|---|
| A1 | Pixies 三棵树、窗口/IPC、语音半双工链路现状调研 | 已完成 | `apps/pixies/docs/architecture.md`、`components.md`、`features.md` | 现状：按轮、音频不出本机 |
| A2 | Host 子进程、认证代理、`/api/remote.mux`、session 事件流链路核查 | 已完成 | `apps/pixies/docs/research/runtime-flow.md`、`rtc-survey.md` | mux 仅 JSON，binary 拒 1003 |
| A3 | "新增插件"跨树接触面核查：生成器、tsconfig、lockfile、bundle patch、webServer/settings 扩展点 | 已完成 | `gen-config-catalog.ts:682`、`gen-tsconfig-paths.ts:73-86`、`package-graph.ts:37-42`、`app-boot/src/profile.ts:887` | 结论：A 落位需同步 4 类生成物 |
| A4 | 技术选型：VAD / ASR / TTS / 前端推理运行时 / Vercel AI SDK | 已完成 | 见 `architecture.md` 第 6 节 | WebRTC 用于 AEC；不自研内核、不引入 AI SDK |
| A5 | 后端模型 / session / 持久化约束评估（Model-visible ⟺ logged、格式版本、双 SDK 快照） | 已完成 | `packages/llm/llm/src/types.ts:125,217`、`docs/session-format-status.md` | 结论：音频不进模型/日志，零格式变更 |
| A6 | "继续改 vs 推倒重写 vs fork 副本"成本与判据评估 | 已完成 | `architecture.md` 第 11 节 | 结论：基于现有 pixies 改 + 新插件局部重写 |
| A7 | 打断策略定稿：前端即时 barge-in；`TurnPolicy` 默认 `cancel`（`replace`）；`cancelScope` 默认 `turn` 且**强杀副作用工具**；`queue` 可扩展 | 已完成 | `architecture.md` 第 8.2 节 | 后期按成本优化分级 |
| A8 | TTS 三档定稿：Piper（默认）/ Kokoro-82M / MiniMax 远端（设置页配置） | 已完成 | `architecture.md` 第 0、8.4 节 | ASR 先 sherpa-onnx，远端只留扩展位 |
| A9 | 平台范围定稿：先只 macOS | 已完成 | `architecture.md` 第 1 节 | Win/Linux 仅接口预留 |
| A10 | 生成物冲突策略：单独 commit + 重跑生成器，不手工合并 | 已完成 | `plan.md` 第 9 节 | 对应 A 落位的必然代价 |
| A11 | lockfile 概念、运行时库 vs 模型权重的边界澄清 | 已完成 | `architecture.md` 第 6 节 | 权重不进 npm/git/asar |

## B. 文档整理（全部已完成，本轮交付）

| ID | 任务 | 状态 | 落点 | 备注 |
|---|---|---|---|---|
| B1 | 架构图与架构设计文档（包、通信方式、层级、第三方库、时序、性能预算、风险） | 已完成 | `apps/pixies/doc/smart/architecture.md` | 含 3 张 mermaid 图 + 通信矩阵 |
| B2 | 实施计划（P0–P3、验收门槛、测试策略、回滚、不做的事、待用户输入） | 已完成 | `apps/pixies/doc/smart/plan.md` | 计划未执行 |
| B3 | 带状态的任务列表 | 已完成 | `apps/pixies/doc/smart/tasks.md` | 本文件 |

## C. P0 · 可行性 spike（全部未开始）

| ID | 任务 | 状态 | 包 / 文件落点 | 验收或备注 |
|---|---|---|---|---|
| C1 | 采集/播放最小 demo + **WebRTC AEC 跨 IPC 回灌验证** | 未开始 | `apps/pixies/src/voice/*`（spike） | 播放中说话不误触发；失效则确定"播放留 renderer"变体 |
| C2 | sherpa-onnx 版本能力核实：Node binding、macOS 双架构预编译、自带 Silero VAD / 端点、中文流式模型 | 未开始 | `apps/pixies/src/voice-engine/*`（spike） | 给出包名/版本/模型、体积、内存、首字延迟 |
| C3 | ONNX TTS 运行时核实：能否与 ASR 共用一套运行时；Piper / Kokoro 权重与首句延迟实测 | 未开始 | 同上 | 避免双份二进制 |
| C4 | 延迟基线实测并回填预算表 | 未开始 | `architecture.md` 第 9 节 | 每个环节有数字 |
| C5 | 依赖与权重分发策略确定（哪些进 npm、哪些按需下载） | 未开始 | 新包 `package.json` 草案 | 明确 lockfile 影响面 |

## D. P1 · 最小全双工闭环（全部未开始）

| ID | 任务 | 状态 | 包 / 文件落点 | 验收或备注 |
|---|---|---|---|---|
| D1 | 新建标准 workspace 包骨架：`package.json`（`dsh.bundle.patch` / `dsh.client` / ESM / peer cordis）、`pixies-voice.cordis.yml`、tsconfig / tsdown | 未开始 | `packages/extensions/pixies-voice/**` | A 落位，纯新增文件 |
| D2 | Bundle 清单接线：`PIXIES_BUNDLES`、`BUNDLE_ROOTS` / `PROFILE_BUNDLES`、dev 产物检查 | 未开始 | `apps/pixies/scripts/stage.ts`、`package-mac.ts`、`dev.ts` | 仅改 pixies 树内 |
| D3 | Provider 三轴接口 + `resolve(request): Spec` 显式默认；ASR(sherpa) / TTS(Piper) / VAD 实现 | 未开始 | 新插件 `src/providers/*`、`src/config.ts` | seam 三角色齐全，effect 注册 + disposer |
| D4 | `voice-engine` 子进程：二进制 PCM 帧 + NDJSON 控制，sherpa ASR/VAD 接入 | 未开始 | `apps/pixies/src/voice-engine/*` | 复用 `speech.ts` / `voice.ts` 的 spawn 模式 |
| D5 | Piper TTS 分句增量合成（默认档） | 未开始 | 新插件 + `voice-engine` | 首句 50–150ms，绝不整段合成 |
| D6 | AudioWorklet 采集（48k→16k PCM，ArrayBuffer 转移）+ Web Audio 分句播放队列 | 未开始 | `apps/pixies/src/voice/audio-capture.ts`、`audio-player.ts` | 禁止 JSON/base64 传音频 |
| D7 | `VoiceOrchestrator` 状态机、partial 稳定化、TTS 队列与背压 | 未开始 | `apps/pixies/src/voice/voice-orchestrator.ts` | 唯一自研部分 |
| D8 | barge-in 置信度门禁 + `TurnPolicy` 默认 `cancel` + `cancelScope` 默认 `turn` + **强杀副作用工具**（v1 简单统一中止） | 未开始 | 编排层 + 现有 `cancelPixiesSession` 路径 | cancel 经 `exec.signal` 传播 |
| D9 | preload 新通道、main IPC、子进程生命周期、macOS TCC 归因 | 未开始 | `preload-app.ts`、`main.ts` | 沿用现有权限机制 |
| D10 | `shell.tsx` 收敛为 `startVoice()` / `onTranscriptFinal()` 两个接线点；转写文本走 `session.prompt(text,'replace')`、source=voice | 未开始 | `packages/extensions/pixies/src/client/shell.tsx` | 后端/现有工具集零改动 |
| D11 | 旧半双工链路保留为 fallback + 全双工开关 | 未开始 | `speech.ts` / `voice.ts` / Swift helper / 设置 | 可一键回退，J/Q/S 语义不变 |
| D12 | 单测：状态机、barge-in 门禁、cancel、fake audio source + 录制样本回放；**结果面板 waterfall / answerer 复位验证** | 未开始 | `apps/pixies/tests/voice-*`、`packages/extensions/pixies-voice/tests/*` | cancel 不留悬挂 Promise、工具清理无残留 |
| D13 | P1 验收：端到端 <1s、barge-in <50ms、无误触发误杀、历史不丢、gates 绿 | 未开始 | `plan.md` 第 4 节 | `vitest` / `tsc -b tsconfig.client.json` / `git diff --check` |

## E. P2 · 三档 TTS + 设置页 + 生成物（全部未开始）

| ID | 任务 | 状态 | 包 / 文件落点 | 验收或备注 |
|---|---|---|---|---|
| E1 | `Config: z<Config>` 全字段（asr / tts / vad / bargeIn / queue 预留）+ `ctx.settings.installSection()` | 未开始 | 新插件 `src/index.ts`、`src/config.ts` | 结构一次建全，无硬编码 tunables |
| E2 | 设置页 Voice section（TTS 三档、MiniMax 配置区、预留 `turnPolicy`/`cancelScope` 开关位）+ locale 文案 | 未开始 | `settings.tsx`、`locale.ts`、`client/index.ts` | 过 `verify-client-ui-i18n` |
| E3 | 密钥链路：`ctx.remote.credentials.set` → `ctx.credentials` ref → Host 侧代理出网 | 未开始 | 设置页 + 新插件 | 密钥不进 renderer |
| E4 | Kokoro-82M 音质档 + 权重懒加载 / 切档 `dispose()` 释放 | 未开始 | `TtsProvider` 实现 + 权重管理器 | 三档不同时常驻 |
| E5 | MiniMax 远端档：`RemoteTtsProvider`（`AsyncIterable<pcm>`，不锁底层协议）+ `ctx.webServer.register/registerUpgrade` 流代理 | 未开始 | 新插件 `providers/remote-tts.ts`、`stream-proxy.ts` | 接口细节见 G1 |
| E6 | 权重分发器：按需下载 + 版本校验 + 本地缓存 + 离线降级 | 未开始 | `apps/pixies/src/voice/*` | 权重不进 git/asar |
| E7 | 生成物重跑并**单独 commit**：`pnpm-lock.yaml`、`config-catalog.*` + 网站副本、`module-graph.*`、`tsconfig.base.json` + aggregate references | 未开始 | 根（机器生成） | 冲突一律重跑生成器 |
| E8 | P2 验收：三档热切换、切档内存回落、MiniMax 密钥零泄漏、远端档 <1.5s、gates 全绿 | 未开始 | `plan.md` 第 5 节 | `verify-*` / `doc-sync` |

## F. P3 · 扩展位、回归、打包（全部未开始）

| ID | 任务 | 状态 | 包 / 文件落点 | 验收或备注 |
|---|---|---|---|---|
| F1 | 远端 ASR 扩展位兑现：`RemoteAsrProvider` 接口 + Config 字段 + 设置页占位（**不接真实服务**） | 未开始 | 新插件 | 单测可验证可插拔 |
| F2 | `cancelScope` 后期优化：按工具类型分级（幂等/只读不强杀，副作用型强杀） | 未开始 | 编排层 | 默认仍 `turn` + 强杀 |
| F3 | `queue` 可选路径兑现 + 设置页切换；多句合并/队列上限/不乱序 | 未开始 | 编排层 + 设置页 | 默认仍 `cancel` |
| F4 | 全链路性能回归：延迟、内存、CPU、误触发率、连说多句 | 未开始 | 测试 + 录制样本集 | 达到 `architecture.md` 第 9 节预算 |
| F5 | macOS 打包：native 二进制签名、权重不进 asar、Office skills 资源齐备、权限归因 | 未开始 | `package-mac.ts`、签名脚本 | 安装包可启动、首次授权可用 |
| F6 | 文档更新：`apps/pixies/README.md` / `README.zh.md`、`apps/pixies/docs/*` 中受影响的现状描述 | 未开始 | pixies 树内文档 | 与实现一致 |
| F7 | 生成物最终重跑 + 全部 gates 绿、发布前检查 | 未开始 | 根（机器生成） | `doc-sync` / `git diff --check` |

## G. 待用户输入 / 拍板（全部待输入）

| ID | 任务 | 状态 | 何时需要 | 备注 |
|---|---|---|---|---|
| G1 | MiniMax 接口细节：endpoint、`model`、`voiceId`、鉴权、返回格式（PCM/Opus/MP3）、是否流式分块、限流并发、中文音色、音频出境许可 | 待输入 | **开始实现 P2/E5 时**（用户已指定届时再问） | 不阻塞 P0/P1 |
| G2 | 确认全局默认 TTS 是否保持 Piper（当前设计），或改为 MiniMax | 待输入 | 开始实现时 | 只改一个 Config 默认值 |
| G3 | 确认"生成物单独 commit + 重跑生成器"的团队约定 | 待输入 | P2/E7 前 | 防 merge 冲突 |

---

## 下一步（仅当用户明确开工后执行）

1. 从 C1–C5 进入 P0，先打掉 AEC 跨 IPC 与 sherpa-onnx 版本两个硬点；
2. P0 结论回填 `architecture.md` 第 9 节延迟预算，并把本表中 C 组状态改为 `已完成`；
3. 再按 D → E → F 顺序推进；G1 在 E5 前由用户提供。

**本次交付只完成 A、B 两组；C–F 全部 `未开始`，未写任何实现代码。**
