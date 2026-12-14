/**
 * Node-backed faces for the local Piper tier: real file-system access, HTTP
 * downloads and `tar` extraction.
 * @module @deepseek-ai/dsh-pixies-app/voice/local-tts-node
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import type { AssetDownloader, AssetExtractor, AssetFileSystem } from './local-tts-assets.ts'

/** macOS system archiver; bsdtar reads the `.tar.bz2` release archives. */
export const TAR_BINARY = '/usr/bin/tar'

/** Real file-system face for weight provisioning and temp files. */
export const nodeAssetFileSystem: AssetFileSystem = {
  exists: path => existsSync(path),
  readdir: directory => readdirSync(directory),
  mkdir: async (directory) => { await mkdir(directory, { recursive: true }) },
  writeFile: async (path, data) => { await writeFile(path, data) },
  rename: async (from, to) => { await rename(from, to) },
  remove: async (path) => { await rm(path, { force: true }) },
}

/** Download one archive into memory; a non-success response rejects. */
export const fetchAsset: AssetDownloader = async (url) => {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`local tts: download failed (${String(response.status)}) for ${url}`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Build an extractor backed by the system `tar`.
 * @param binary - archiver to run.
 * @returns the extractor face.
 */
export function tarAssetExtractor(binary: string = TAR_BINARY): AssetExtractor {
  return (archive, destination, stripComponents) => new Promise<void>((resolve, reject) => {
    const child = spawn(
      binary,
      ['-xjf', archive, '-C', destination, `--strip-components=${String(stripComponents)}`],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-2048) })
    child.once('error', (error: Error) => {
      reject(new Error(`local tts: tar could not start: ${error.message}`))
    })
    child.once('exit', (code) => {
      if (code === 0) {
        resolve()
        return
      }
      const detail = stderr.trim().slice(0, 300)
      reject(new Error(`local tts: tar exited (code ${String(code)})${detail === '' ? '' : `: ${detail}`}`))
    })
  })
}
