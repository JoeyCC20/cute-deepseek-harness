/** WAV playback through an injected player child. */
import { describe, expect, it } from 'vitest'
import type { LocalTtsSpawn } from '../src/voice/local-tts-process.ts'
import { WavPlayer } from '../src/voice/wav-player.ts'
import { fakeChild, type FakeChild } from './local-tts-fakes.ts'

const BINARY = '/usr/bin/afplay'

function harness(spawnError?: Error): {
  player: WavPlayer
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
  return { player: new WavPlayer({ binary: BINARY, spawnProcess: spawn }), children, calls }
}

describe('WavPlayer', () => {
  it('plays one file and resolves on a clean exit', async () => {
    const { player, children, calls } = harness()
    const pending = player.play('/tmp/pixies-tts-1.wav')
    expect(player.active).toBe(true)
    expect(calls).toEqual([{ binary: BINARY, args: ['/tmp/pixies-tts-1.wav'] }])
    children[0]?.stdout('ignored')
    children[0]?.stderr('ignored')
    children[0]?.exit(0)
    await expect(pending).resolves.toBeUndefined()
    expect(player.active).toBe(false)
  })

  it('rejects on a failed exit, a process error and a failed spawn', async () => {
    const failed = harness()
    const failedPending = failed.player.play('/tmp/a.wav')
    failed.children[0]?.exit(1)
    await expect(failedPending).rejects.toThrow('wav player exited (code 1)')

    const broken = harness()
    const brokenPending = broken.player.play('/tmp/a.wav')
    broken.children[0]?.fail('no device')
    await expect(brokenPending).rejects.toThrow('wav player process error: no device')

    const unspawnable = harness(new Error('ENOENT'))
    await expect(unspawnable.player.play('/tmp/a.wav')).rejects.toThrow('wav player could not start: ENOENT')
  })

  it('cancels the running player and reports a signal exit', async () => {
    const { player, children } = harness()
    const pending = player.play('/tmp/a.wav')
    player.cancel()
    expect(children[0]?.kills).toBe(1)
    children[0]?.exit(null, 'SIGTERM')
    await expect(pending).rejects.toThrow('wav player exited (signal SIGTERM)')
    expect(player.active).toBe(false)
  })
})
