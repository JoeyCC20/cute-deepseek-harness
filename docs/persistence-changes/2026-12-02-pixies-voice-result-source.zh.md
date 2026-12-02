---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-pixies-voice-result-source

[English](2026-12-02-pixies-voice-result-source.md) | 中文

## 概述

Pixies 全双工语音需要把后台任务结果摘要写进前台主线 session log 且不唤醒前台 agent。新增的归属信息专用消息来源 kind `pixies-voice-result` 用于标记 `pixiesVoice/appendFrontMessage` Remote 写入的 durable `user/message` 事件；事件判别字段与载荷结构均未改变。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-pixies-voice-result-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-19-cua-input-notices"
    after: "9cfd10ff19ae3556c1289f7806e793a3b895ae171a604a2dd84f91d3f1938703"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-19-cua-input-notices"
    after: "0494c72b707c5ce4942baa6ae18f4b89edc186db8b317a147b912a0760452efb"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-19-cua-input-notices"
    after: "541c7518bf455b339e40e430eaa4d048df6bbe484d1b31e82a41b03cd041b889"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-19-cua-input-notices"
    after: "e1d2de4f18a80d32be7cbc9afa911c71ed0952e661edd34c0205f1c3fbc81028"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

该成员由生产插件声明并带 `@persistenceAttribution`，只额外携带可选的调用者身份 `principal`，属于同版本允许范围内的「仅归属信息」source kind 新增。事件类型仍是 `user/message`，必填字段不变；旧读取器把未知的 `source.kind` 当作不透明值处理，新读取器保留全部既有 kind。没有既有判别信息会被不安全地解释，因此不提升 SESSION_FORMAT_VERSION。该 Remote 在 liveshare viewer 端点表中归类为 `owner-only`，share-viewer 对端无法调用这个新写入口。

<a id="verification"></a>
## 验证

当前树上 `verify-persistence-catalog`、`verify-session-format-catalog`、`gen-persistence-catalog` 与 `verify-persistence-changes` 均通过。`packages/extensions/pixies-voice/tests/front-journal.spec.ts` 覆盖写入事件（`surfaceOp: append`、文本裁剪、source kind）、空摘要与超长摘要拒绝、未知 session 拒绝，以及拒绝写入 subagent session；`packages/extensions/pixies/tests/voice-task-bridge.client.spec.ts` 覆盖 append 失败时 renderer 上报 diagnostic 的路径。

<a id="dev-note"></a>
## 开发备注

无。
