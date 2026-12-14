/** One-shot sherpa-onnx synthesis through an injected child process. */
import { describe, expect, it } from 'vitest'
import { LocalTtsEngine } from '../src/voice/local-tts-engine.ts'
import type { LocalTtsAssets } from '../src/voice/local-tts-assets.ts'
import type { LocalTtsSpawn } from '../src/voice/local-tts-process.ts'
import { fakeChild, type FakeChild } from './local-tts-fakes.ts'

const ASSETS: LocalTtsAssets = {
  binary: '/cache/runtime/bin/sherpa-onnx-offline-tts',
  model: '/cache/models/voice/zh_CN-huayan-medium.onnx',
  tokens: '/cache/models/voice/tokens.txt',
  dataDir: '/cache/models/voice/espeak-ng-data',
}

function harness(spawnError?: Error): {
  engine: LocalTtsEngine
  children: FakeChild[]
  calls: Array<{ binary: string; args: readonly string[] }>
} {
  const children: FakeChild[] = []
  const calls: Array<{ binary: string; args: readonly string[] }> = []
  const spawn: LocalTtsSpawn = (binary, args) => {
    calls.push({ binary, args })
    if (spawnError !== undefined) throw spawnError
    const child = fakeChild()
    children.push(child)
    return child
  }
  return { engine: new LocalTtsEngine({ assets: ASSETS, threads: 4, spawnProcess: spawn }), children, calls }
}

describe('LocalTtsEngine', () => {
  it('passes the resolved weights and resolves on a clean exit', async () => {
    const { engine, children, calls } = harness()
    const pending = engine.synthesize('你好。', '/tmp/out.wav')
    expect(engine.active).toBe(true)
    expect(calls).toEqual([{
      binary: ASSETS.binary,
      args: [
        '--num-threads=4',
        `--vits-model=${ASSETS.model}`,
        `--vits-tokens=${ASSETS.tokens}`,
        `--vits-data-dir=${ASSETS.dataDir}`,
        '--output-filename=/tmp/out.wav',
        '你好。',
      ],
    }])
    children[0]?.stdout('progress\n')
    children[0]?.exit(0)
    await expect(pending).resolves.toBeUndefined()
    expect(engine.active).toBe(false)
  })

  it('rejects with the stderr tail when the runtime fails', async () => {
    const { engine, children } = harness()
    const pending = engine.synthesize('你好。', '/tmp/out.wav')
    children[0]?.stderr('Failed to convert text to token IDs')
    children[0]?.exit(1)
    await expect(pending).rejects.toThrow('local tts engine exited (code 1): Failed to convert text to token IDs')
  })

  it('reports a signal exit and a process error', async () => {
    const signalled = harness()
    const signalledPending = signalled.engine.synthesize('你好。', '/tmp/out.wav')
    signalled.children[0]?.exit(null, 'SIGTERM')
    await expect(signalledPending).rejects.toThrow('local tts engine exited (signal SIGTERM)')

    const broken = harness()
    const brokenPending = broken.engine.synthesize('你好。', '/tmp/out.wav')
    broken.children[0]?.fail('spawn broken')
    await expect(brokenPending).rejects.toThrow('local tts engine process error: spawn broken')
    expect(broken.engine.active).toBe(false)
  })

  it('rejects when the child cannot be spawned at all', async () => {
    const { engine, calls } = harness(new Error('EACCES'))
    await expect(engine.synthesize('你好。', '/tmp/out.wav')).rejects.toThrow('local tts engine could not start: EACCES')
    expect(calls).toHaveLength(1)
  })

  it('cancels a running child and settles its promise once', async () => {
    const { engine, children } = harness()
    const pending = engine.synthesize('你好。', '/tmp/out.wav')
    engine.cancel()
    expect(children[0]?.kills).toBe(1)
    expect(engine.active).toBe(false)
    children[0]?.exit(null, 'SIGTERM')
    children[0]?.exit(0)
    await expect(pending).rejects.toThrow('local tts engine exited (signal SIGTERM)')
    engine.cancel()
    expect(children[0]?.kills).toBe(1)
  })
})
