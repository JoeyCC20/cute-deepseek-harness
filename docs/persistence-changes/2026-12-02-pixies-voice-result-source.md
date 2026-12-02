---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-pixies-voice-result-source

English | [中文](2026-12-02-pixies-voice-result-source.zh.md)

## Summary

Pixies full-duplex voice needs a background task result to be reconstructable from the front-line session log without waking its agent. A new attribution-only message source kind `pixies-voice-result` marks the durable `user/message` events written by the `pixiesVoice/appendFrontMessage` Remote; the event discriminator and payload shape are unchanged.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The new member is declared in the producing plugin with `@persistenceAttribution` and carries only an optional `principal` for the caller identity, so it is an attribution-only source-kind addition under the same-version rule. The event type stays `user/message`, its required fields are untouched, and an older reader treats an unknown `source.kind` as opaque data while a newer reader preserves every existing kind. No existing discriminator can be read unsafely, so SESSION_FORMAT_VERSION is not bumped. The Remote is classified `owner-only` in the liveshare viewer endpoint table, so the new writer cannot be reached by a share-viewer peer.

<a id="verification"></a>
## Verification

`verify-persistence-catalog`, `verify-session-format-catalog`, `gen-persistence-catalog` and `verify-persistence-changes` pass on the current tree. `packages/extensions/pixies-voice/tests/front-journal.spec.ts` covers the committed event (`surfaceOp: append`, trimmed text, source kind), rejection of empty and oversized summaries, rejection of an unknown session and refusal to write into a subagent session. `packages/extensions/pixies/tests/voice-task-bridge.client.spec.ts` covers the renderer diagnostic path when the append fails.

<a id="dev-note"></a>
## Dev Note

None.
