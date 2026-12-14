/** Shared in-memory fakes for the local Piper tier specs. */
import { join, sep } from 'node:path'
import type { AssetFileSystem } from '../src/voice/local-tts-assets.ts'
import type { LocalTtsChild } from '../src/voice/local-tts-process.ts'

/** In-memory {@link AssetFileSystem} with observable writes and removals. */
export interface MemoryFs extends AssetFileSystem {
  readonly files: Map<string, Uint8Array>
  readonly dirs: Set<string>
  readonly removed: string[]
}

/** Build one empty in-memory file system. */
export function memoryFs(): MemoryFs {
  const files = new Map<string, Uint8Array>()
  const dirs = new Set<string>()
  const removed: string[] = []
  return {
    files,
    dirs,
    removed,
    exists: path => files.has(path) || dirs.has(path),
    readdir: (directory) => {
      const prefix = directory.endsWith(sep) ? directory : `${directory}${sep}`
      const names = new Set<string>()
      for (const key of [...files.keys(), ...dirs]) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (rest !== '') names.add(rest.split(sep)[0] ?? rest)
      }
      return [...names]
    },
    mkdir: async (directory) => { dirs.add(directory) },
    writeFile: async (path, data) => { files.set(path, data) },
    rename: async (from, to) => {
      const data = files.get(from)
      if (data === undefined) throw new Error(`missing ${from}`)
      files.set(to, data)
      files.delete(from)
    },
    remove: async (path) => {
      files.delete(path)
      removed.push(path)
    },
  }
}

/** One fake child process whose events the spec drives by hand. */
export interface FakeChild extends LocalTtsChild {
  /** How often the owner killed it. */
  kills: number
  /** Emit one stdout chunk. */
  stdout(text: string): void
  /** Emit one stderr chunk. */
  stderr(text: string): void
  /** Report termination. */
  exit(code: number | null, signal?: string | null): void
  /** Report a process-level failure. */
  fail(message: string): void
}

/** Build one fake child process. */
export function fakeChild(): FakeChild {
  const stdoutListeners: Array<(chunk: string) => void> = []
  const stderrListeners: Array<(chunk: string) => void> = []
  const exitListeners: Array<(code: number | null, signal: string | null) => void> = []
  const errorListeners: Array<(error: Error) => void> = []
  const child: FakeChild = {
    kills: 0,
    onStdout: (listener) => { stdoutListeners.push(listener) },
    onStderr: (listener) => { stderrListeners.push(listener) },
    onExit: (listener) => { exitListeners.push(listener) },
    onError: (listener) => { errorListeners.push(listener) },
    kill: () => { child.kills += 1 },
    stdout: (text) => { for (const listener of [...stdoutListeners]) listener(text) },
    stderr: (text) => { for (const listener of [...stderrListeners]) listener(text) },
    exit: (code, signal = null) => {
      for (const listener of [...exitListeners]) listener(code, signal)
    },
    fail: (message) => { for (const listener of [...errorListeners]) listener(new Error(message)) },
  }
  return child
}

/** Seed one extracted voice package into an in-memory file system. */
export function seedVoice(fs: MemoryFs, modelDir: string, models: readonly string[] = ['zh_CN-huayan-medium.onnx']): void {
  fs.dirs.add(modelDir)
  fs.dirs.add(join(modelDir, 'espeak-ng-data'))
  fs.files.set(join(modelDir, 'tokens.txt'), new Uint8Array([1]))
  for (const model of models) fs.files.set(join(modelDir, model), new Uint8Array([2]))
}
