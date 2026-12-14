/**
 * Node-side controller for the `pixies-speech` Swift CLI (SFSpeechRecognizer
 * subprocess). Spawns the binary in `listen` mode, parses its NDJSON stdout
 * into typed events, and drives in-process playback over stdin so the helper's
 * voice processing can cancel the shell's own voice from the microphone
 * signal. A missing binary, a failed spawn, or a dead child is surfaced as an
 * `error` event instead of leaving the UI stuck on listening. Testable against
 * an injected spawn.
 * @module @deepseek-ai/dsh-pixies-app/speech
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'

/** One event surfaced from the speech CLI's NDJSON stream. */
export type PixiesSpeechEvent =
  | { readonly type: 'ready'; readonly duplex: boolean }
  | { readonly type: 'vad'; readonly speech: boolean }
  | { readonly type: 'partial'; readonly text: string }
  | { readonly type: 'final'; readonly text: string }
  | { readonly type: 'warning'; readonly message: string }
  /** Capture diagnostics for the log only; never shown in the UI. */
  | { readonly type: 'diagnostic'; readonly message: string }
  | { readonly type: 'error'; readonly message: string }
  | { readonly type: 'playback'; readonly id: string; readonly state: 'speaking' | 'done' | 'cancelled' }
  | { readonly type: 'playback-error'; readonly id: string; readonly message: string }

/** One state of a playback requested through {@link PixiesSpeechController.playback}. */
export type PixiesPlaybackEvent =
  | { readonly type: 'speaking' }
  | { readonly type: 'done' }
  | { readonly type: 'cancelled' }
  | { readonly type: 'error'; readonly message: string }

/** What the capture process should play. */
export type PixiesPlaybackRequest =
  | {
    readonly kind: 'text'
    readonly text: string
    readonly locale: string
    readonly onEvent?: (event: PixiesPlaybackEvent) => void
  }
  | {
    readonly kind: 'file'
    readonly file: string
    readonly onEvent?: (event: PixiesPlaybackEvent) => void
  }

/** The `probe` subcommand's parsed report. */
export interface PixiesSpeechProbe {
  readonly status: 'notDetermined' | 'denied' | 'authorized' | 'restricted' | 'unknown'
  readonly microphone: 'notDetermined' | 'denied' | 'authorized' | 'unknown'
}

const PROBE_STATUSES = new Set(['notDetermined', 'denied', 'authorized', 'restricted', 'unknown'])
const MICROPHONE_STATUSES = new Set(['notDetermined', 'denied', 'authorized', 'unknown'])
const PLAYBACK_STATES = new Set(['speaking', 'done', 'cancelled'])

/**
 * Parse one NDJSON line from the speech CLI into an event.
 * @param line - a single stdout line (no trailing newline).
 * @returns the parsed event, or undefined for blank/garbage lines.
 */
export function parseSpeechLine(line: string): PixiesSpeechEvent | undefined {
  const trimmed = line.trim()
  if (trimmed === '') return undefined
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return undefined
  }
  const type = payload.type
  if (type === 'ready') return { type: 'ready', duplex: payload.duplex === true }
  if (type === 'vad' && typeof payload.speech === 'boolean') return { type: 'vad', speech: payload.speech }
  if (type === 'partial' && typeof payload.text === 'string') return { type: 'partial', text: payload.text }
  if (type === 'final' && typeof payload.text === 'string') return { type: 'final', text: payload.text }
  if (type === 'warning' && typeof payload.message === 'string') return { type: 'warning', message: payload.message }
  if (type === 'diagnostic' && typeof payload.message === 'string') return { type: 'diagnostic', message: payload.message }
  if (type === 'error' && typeof payload.message === 'string') return { type: 'error', message: payload.message }
  if (type === 'playback' && typeof payload.id === 'string'
    && typeof payload.state === 'string' && PLAYBACK_STATES.has(payload.state)) {
    return { type: 'playback', id: payload.id, state: payload.state as 'speaking' | 'done' | 'cancelled' }
  }
  if (type === 'playback-error' && typeof payload.id === 'string' && typeof payload.message === 'string') {
    return { type: 'playback-error', id: payload.id, message: payload.message }
  }
  return undefined
}

/**
 * Parse the `probe` subcommand's JSON output.
 * @param text - the full probe stdout.
 * @returns the parsed report, or undefined when the output is not a valid probe.
 */
export function parseProbeOutput(text: string): PixiesSpeechProbe | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(text.slice(start)) as Record<string, unknown>
  } catch {
    return undefined
  }
  if (payload.type !== 'probe') return undefined
  if (typeof payload.status !== 'string' || !PROBE_STATUSES.has(payload.status)) return undefined
  const microphone = typeof payload.microphone === 'string' && MICROPHONE_STATUSES.has(payload.microphone)
    ? payload.microphone as PixiesSpeechProbe['microphone']
    : 'unknown' as const
  return { status: payload.status as PixiesSpeechProbe['status'], microphone }
}

/** Injectable spawn signature (mirrors `node:child_process` spawn). */
export type PixiesSpeechSpawn = (
  binary: string,
  args: readonly string[],
  options: { readonly stdio: ['pipe', 'pipe', 'pipe'] },
) => ChildProcess

/** Deps and sinks for the controller. */
export interface PixiesSpeechDeps {
  /** The `pixies-speech` binary path (missing binaries disable speech). */
  readonly binary: string
  /** Where parsed recognition events go (renderer notification, diagnostics). */
  readonly onEvent: (event: PixiesSpeechEvent) => void
  /** Spawn override for tests; defaults to `node:child_process` spawn. */
  readonly spawnProcess?: PixiesSpeechSpawn
}

interface PendingPlayback {
  readonly onEvent: ((event: PixiesPlaybackEvent) => void) | undefined
  readonly resolve: () => void
  readonly reject: (error: Error) => void
}

/**
 * Own the at-most-one speech-recognition child. `start()` while active is a
 * no-op; every failure to start, spawn, or keep the child alive is surfaced as
 * an `error` event so the UI never stays stuck on "listening". `stop()` and
 * `dispose()` terminate the child (stdin EOF first, SIGTERM as fallback).
 */
export class PixiesSpeechController {
  private readonly binary: string
  private readonly onEvent: (event: PixiesSpeechEvent) => void
  private readonly spawnProcess: PixiesSpeechSpawn
  private readonly playbacks = new Map<string, PendingPlayback>()
  private child: ChildProcess | undefined
  /** A child that stopped capturing but still renders a playback already in flight. */
  private draining: ChildProcess | undefined
  private buffer = ''
  private stderr = ''
  private sawError = false
  private duplexReady = false
  private nextPlaybackId = 0

  constructor(deps: PixiesSpeechDeps) {
    this.binary = deps.binary
    this.onEvent = deps.onEvent
    this.spawnProcess = deps.spawnProcess ?? ((bin, args, options) => spawn(bin, [...args], options))
  }

  /** Whether a listener child is currently alive. */
  get active(): boolean {
    return this.child !== undefined
  }

  /** Whether the listener can render playback with echo cancellation. */
  get duplex(): boolean {
    return this.child !== undefined && this.duplexReady
  }

  /** Whether a playback request is still in flight. */
  get speaking(): boolean {
    return this.playbacks.size > 0
  }

  /** Start listening and report any reason it cannot stay alive. */
  start(): void {
    if (this.child !== undefined) return
    if (!existsSync(this.binary)) {
      this.onEvent({ type: 'error', message: 'speech helper is missing; rebuild with pnpm run build:speech' })
      return
    }
    let child: ChildProcess
    try {
      child = this.spawnProcess(this.binary, ['listen'], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      this.onEvent({ type: 'error', message: `speech helper could not start: ${error instanceof Error ? error.message : String(error)}` })
      return
    }
    this.child = child
    this.buffer = ''
    this.stderr = ''
    this.sawError = false
    this.duplexReady = false
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => { this.consume(chunk) })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { this.stderr = `${this.stderr}${chunk}`.slice(-2048) })
    // A child we stopped ourselves must not be reported as a failure.
    const fail = (message: string): void => {
      if (this.draining === child) {
        this.draining = undefined
        this.failPlaybacks(message)
        return
      }
      if (this.child !== child) return
      this.child = undefined
      this.buffer = ''
      this.duplexReady = false
      this.failPlaybacks(message)
      if (!this.sawError) this.onEvent({ type: 'error', message })
    }
    child.once('error', (error: Error) => { fail(`speech helper process error: ${error.message}`) })
    child.once('exit', (code, signal) => {
      const reason = code !== null ? `code ${String(code)}` : `signal ${String(signal)}`
      const privacyHint = signal === 'SIGABRT'
        ? '; macOS denied a privacy permission — grant Speech Recognition and Microphone access in System Settings'
        : ''
      const detail = this.stderr.trim().slice(0, 300)
      fail(`speech helper exited (${reason})${privacyHint}${detail === '' ? '' : `: ${detail}`}`)
    })
  }

  /**
   * Stop the listener (no-op when idle). A playback already in flight keeps
   * rendering: turning listening off must not cut a reply, so the helper stops
   * capturing now and exits by itself once the playback finishes.
   */
  stop(): void {
    const child = this.child
    if (child === undefined) return
    this.child = undefined
    this.buffer = ''
    this.duplexReady = false
    if (this.playbacks.size > 0) {
      this.draining = child
      child.stdin?.write(`${JSON.stringify({ type: 'stop-listening' })}\n`)
      return
    }
    this.failPlaybacks('speech helper stopped')
    child.stdin?.end()
    try {
      child.kill('SIGTERM')
    } catch {
      // Already dead.
    }
  }

  /** Stop and permanently detach (app quit). */
  dispose(): void {
    this.stop()
    const draining = this.draining
    if (draining === undefined) return
    this.draining = undefined
    this.failPlaybacks('speech helper stopped')
    try {
      draining.kill('SIGTERM')
    } catch (error) {
      console.warn(`[pixies] a draining speech helper could not be signalled: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Play one announcement through the capture process, so its voice processing
   * keeps the microphone signal free of the shell's own voice.
   * @param request - what to play, and where its own events go.
   * @returns a promise that settles when the playback reaches a terminal state.
   */
  playback(request: PixiesPlaybackRequest): Promise<void> {
    const child = this.child
    if (child === undefined || !this.duplexReady) {
      return Promise.reject(new Error('duplex playback is unavailable'))
    }
    this.nextPlaybackId += 1
    const id = `p${String(this.nextPlaybackId)}`
    const line = request.kind === 'text'
      ? { type: 'speak', id, text: request.text, locale: request.locale }
      : { type: 'speak-wav', id, path: request.file }
    return new Promise<void>((resolve, reject) => {
      this.playbacks.set(id, { onEvent: request.onEvent, resolve, reject })
      child.stdin?.write(`${JSON.stringify(line)}\n`)
    })
  }

  /** Cancel the running playback; the helper answers with `cancelled`. */
  cancelSpeech(): void {
    if (this.playbacks.size === 0) return
    this.child?.stdin?.write(`${JSON.stringify({ type: 'cancel-speech' })}\n`)
  }

  private consume(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline < 0) return
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      const event = parseSpeechLine(line)
      if (event === undefined) continue
      if (event.type === 'error') this.sawError = true
      if (event.type === 'playback') {
        this.routePlayback(event.id, event.state)
        continue
      }
      if (event.type === 'playback-error') {
        this.failPlayback(event.id, event.message)
        continue
      }
      // A helper that already stopped capturing only reports its last playback.
      if (this.child === undefined) continue
      if (event.type === 'ready') {
        this.duplexReady = event.duplex
        this.onEvent(event)
        continue
      }
      this.onEvent(event)
    }
  }

  private routePlayback(id: string, state: 'speaking' | 'done' | 'cancelled'): void {
    const entry = this.playbacks.get(id)
    if (entry === undefined) return
    if (state === 'speaking') {
      entry.onEvent?.({ type: 'speaking' })
      return
    }
    this.playbacks.delete(id)
    entry.onEvent?.({ type: state })
    entry.resolve()
  }

  private failPlayback(id: string, message: string): void {
    const entry = this.playbacks.get(id)
    if (entry === undefined) return
    this.playbacks.delete(id)
    entry.onEvent?.({ type: 'error', message })
    entry.reject(new Error(message))
  }

  private failPlaybacks(message: string): void {
    for (const id of [...this.playbacks.keys()]) this.failPlayback(id, message)
  }
}
