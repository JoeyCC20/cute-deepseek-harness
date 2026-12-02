import { describe, expect, it } from 'vitest'
import {
  ControlDecoder, encodeControlLine, encodeFrame, FrameDecoder, MAX_FRAME_BYTES,
} from '../src/voice/engine-protocol.ts'

const pcm = (...bytes: number[]): Uint8Array => new Uint8Array(bytes)

describe('PCM frame protocol', () => {
  it('round-trips a microphone frame', () => {
    const frames = new FrameDecoder().push(encodeFrame({ kind: 'mic-pcm', pcm: pcm(1, 2, 3, 4) }))
    expect(frames).toHaveLength(1)
    expect(frames[0]?.kind).toBe('mic-pcm')
    expect(Array.from(frames[0]?.pcm ?? [])).toEqual([1, 2, 3, 4])
  })

  it('reassembles a frame split across arbitrary chunk boundaries', () => {
    const wire = encodeFrame({ kind: 'tts-pcm', pcm: pcm(9, 8, 7) })
    const decoder = new FrameDecoder()
    expect(decoder.push(wire.slice(0, 3))).toEqual([])
    expect(decoder.push(wire.slice(3, 8))).toEqual([])
    expect(decoder.push(wire.slice(8))).toHaveLength(1)
  })

  it('decodes two frames arriving in one chunk', () => {
    const a = encodeFrame({ kind: 'mic-pcm', pcm: pcm(1) })
    const b = encodeFrame({ kind: 'tts-pcm', pcm: pcm(2, 3) })
    const wire = new Uint8Array([...a, ...b])
    const frames = new FrameDecoder().push(wire)
    expect(frames.map(frame => frame.kind)).toEqual(['mic-pcm', 'tts-pcm'])
  })

  it('rejects a bad magic byte and an oversized length', () => {
    const bad = encodeFrame({ kind: 'mic-pcm', pcm: pcm(1) })
    bad[0] = 0
    expect(() => new FrameDecoder().push(bad)).toThrow(/bad magic/)
    const huge = encodeFrame({ kind: 'mic-pcm', pcm: pcm(1) })
    new DataView(huge.buffer).setUint32(2, MAX_FRAME_BYTES + 1, true)
    expect(() => new FrameDecoder().push(huge)).toThrow(/too large/)
  })
})

describe('NDJSON control protocol', () => {
  it('keeps an unterminated tail for the next chunk', () => {
    const line = encodeControlLine({ type: 'asr-partial', text: '你好' })
    const decoder = new ControlDecoder()
    const first = `${encodeControlLine({ type: 'ready', engine: 'sherpa' })}${line.slice(0, 18)}`
    expect(decoder.push(first)).toEqual([{ type: 'ready', engine: 'sherpa' }])
    expect(decoder.push(line.slice(18))).toEqual([{ type: 'asr-partial', text: '你好' }])
  })

  it('parses every control variant', () => {
    const controls = [
      { type: 'asr-final', text: '完成' }, { type: 'tts-start', sentence: '第一句' },
      { type: 'tts-end' }, { type: 'error', message: 'failed' },
    ] as const
    const decoder = new ControlDecoder()
    expect(decoder.push(controls.map(control => encodeControlLine(control)).join('')))
      .toEqual(controls.map(control => ({ ...control })))
  })

  it('fails loudly on invalid JSON, a wrong field, or an unknown type', () => {
    expect(() => new ControlDecoder().push('not json\n')).toThrow(/invalid JSON/)
    expect(() => new ControlDecoder().push('{"type":"ready"}\n')).toThrow(/engine must be a string/)
    expect(() => new ControlDecoder().push('{"type":"wat"}\n')).toThrow(/unknown type/)
  })
})
