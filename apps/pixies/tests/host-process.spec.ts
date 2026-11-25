/** Startup handshake between the Pixies shell and the shared Desktop Host. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopHostProcess } from '../src/host-process.ts'

const projects: string[] = []

function projectWithHost(source: string): string {
  const project = mkdtempSync(join(tmpdir(), 'pixies-host-process-'))
  projects.push(project)
  const entry = join(project, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, source)
  return project
}

afterEach(() => {
  for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true })
})

const STARTING = "process.send({ type: 'starting', runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8' })"

describe('DesktopHostProcess startup handshake', () => {
  it('delivers the private credential and synthesizes the readiness cookie', async () => {
    const project = projectWithHost(`
${STARTING}
process.on('message', (message) => {
  if (message.type === 'desktop-auth') {
    process.send({ type: 'plugin-operation', record: {} })
    process.send({ type: 'platform-session', session: null })
    process.send({ type: 'ready', url: 'http://127.0.0.1:19387/' })
  }
  if (message.type === 'shutdown') {
    process.send({ type: 'shutdown-complete' })
    process.disconnect()
  }
})
`)
    const host = new DesktopHostProcess(process.execPath, project)
    const ready = await host.start()
    expect(ready.url).toBe('http://127.0.0.1:19387/')
    expect(ready.authenticationCookie).toMatch(/^dsh-desktop-session=[A-Za-z0-9_-]{43}$/u)
    await host.stop()
  })

  it('rejects readiness before the credential handoff', async () => {
    const project = projectWithHost(`
process.send({ type: 'ready', url: 'http://127.0.0.1:19387/' })
process.on('message', (message) => { if (message.type === 'shutdown') process.exit(0) })
`)
    const host = new DesktopHostProcess(process.execPath, project)
    await expect(host.start()).rejects.toThrow('became ready before the authentication handoff')
    await host.stop()
  })
})
