/**
 * Wire protocol for the voice-engine child process. PCM travels as length-
 * prefixed binary frames; ASR/TTS lifecycle events travel as NDJSON lines.
 * Both directions cross a process boundary, so every length and payload is
 * validated here instead of trusting the child.
 * @module apps/pixies/voice/engine-protocol
 */

/** Frame layout: magic(1) + kind(1) + uint32LE length(4) + PCM payload. */
export const FRAME_MAGIC = 0xd5
export const FRAME_HEADER_BYTES = 6
/** Rejects a hostile or corrupt child before it can allocate unbounded memory. */
export const MAX_FRAME_BYTES = 1 << 20

export type FrameKind = 'mic-pcm' | 'tts-pcm'

const KIND_BYTE: Record<FrameKind, number> = { 'mic-pcm': 0x01, 'tts-pcm': 0x02 }
const BYTE_KIND = new Map<number, FrameKind>([[0x01, 'mic-pcm'], [0x02, 'tts-pcm']])

export interface EngineFrame {
  readonly kind: FrameKind
  /** 16 kHz mono int16 PCM; the transport never base64-encodes it. */
  readonly pcm: Uint8Array
}

/** Encode one PCM frame. */
export function encodeFrame(frame: EngineFrame): Uint8Array {
  const length = frame.pcm.byteLength
  if (length > MAX_FRAME_BYTES) throw new Error(`voice-engine frame too large: ${String(length)} bytes`)
  const out = new Uint8Array(FRAME_HEADER_BYTES + length)
  out[0] = FRAME_MAGIC
  out[1] = KIND_BYTE[frame.kind]
  new DataView(out.buffer).setUint32(2, length, true)
  out.set(frame.pcm, FRAME_HEADER_BYTES)
  return out
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

/** Incremental frame decoder for a byte stream with arbitrary chunk boundaries. */
export class FrameDecoder {
  private pending: Uint8Array = new Uint8Array(0)

  /** Feed one chunk and return every complete frame it produced. */
  push(chunk: Uint8Array): EngineFrame[] {
    this.pending = chunk.length === 0 ? this.pending : concat(this.pending, chunk)
    const frames: EngineFrame[] = []
    while (this.pending.length >= FRAME_HEADER_BYTES) {
      if (this.pending[0] !== FRAME_MAGIC) throw new Error('voice-engine frame: bad magic byte')
      const kind = BYTE_KIND.get(this.pending[1] ?? -1)
      if (kind === undefined) throw new Error('voice-engine frame: unknown kind byte')
      const view = new DataView(this.pending.buffer, this.pending.byteOffset, this.pending.byteLength)
      const length = view.getUint32(2, true)
      if (length > MAX_FRAME_BYTES) throw new Error(`voice-engine frame too large: ${String(length)} bytes`)
      const total = FRAME_HEADER_BYTES + length
      if (this.pending.length < total) break
      frames.push({ kind, pcm: new Uint8Array(this.pending.slice(FRAME_HEADER_BYTES, total)) })
      this.pending = this.pending.slice(total)
    }
    return frames
  }
}

export type EngineControl =
  | { readonly type: 'ready'; readonly engine: string }
  | { readonly type: 'asr-partial'; readonly text: string }
  | { readonly type: 'asr-final'; readonly text: string }
  | { readonly type: 'tts-start'; readonly sentence: string }
  | { readonly type: 'tts-end' }
  | { readonly type: 'error'; readonly message: string }

/** Encode one NDJSON control line, including its terminator. */
export function encodeControlLine(control: EngineControl): string {
  return `${JSON.stringify(control)}\n`
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('voice-engine control: expected a JSON object')
  }
  return value as Record<string, unknown>
}

function stringField(object: Record<string, unknown>, key: string): string {
  const value = object[key]
  if (typeof value !== 'string') throw new Error(`voice-engine control: ${key} must be a string`)
  return value
}

/** Parse and validate one NDJSON line from the child. */
export function parseControlLine(line: string): EngineControl {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch (error) {
    throw new Error(`voice-engine control: invalid JSON (${String(error)})`)
  }
  const object = asRecord(raw)
  switch (object.type) {
    case 'ready': return { type: 'ready', engine: stringField(object, 'engine') }
    case 'asr-partial': return { type: 'asr-partial', text: stringField(object, 'text') }
    case 'asr-final': return { type: 'asr-final', text: stringField(object, 'text') }
    case 'tts-start': return { type: 'tts-start', sentence: stringField(object, 'sentence') }
    case 'tts-end': return { type: 'tts-end' }
    case 'error': return { type: 'error', message: stringField(object, 'message') }
    default: throw new Error(`voice-engine control: unknown type ${String(object.type)}`)
  }
}

/** Incremental NDJSON decoder; an unterminated tail is kept for the next chunk. */
export class ControlDecoder {
  private pending = ''

  /** Feed one text chunk and return every complete control message it produced. */
  push(chunk: string): EngineControl[] {
    this.pending += chunk
    const lines = this.pending.split('\n')
    const tail = lines.pop() ?? ''
    this.pending = tail
    return lines.filter(line => line.trim() !== '').map(parseControlLine)
  }
}
