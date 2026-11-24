import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsdown'
import { clientBundle } from '../../client/tsdown.client.ts'

/**
 * Pixies owns this package's bundle. The repository workspace passes set
 * DSH_BUILD_FACE and skip it; the standalone `bundle` script emits the Node
 * half (lib/index.js) and the browser client half (lib/client.js).
 */
const preset = clientBundle(import.meta.dirname, ['lib/types/index.js'])

/** Pure value contract shared with the pixies-panel plugin, emitted by the pixies build. */
const panelWire = fileURLToPath(new URL('../pixies-panel/lib/types/types.js', import.meta.url))

/** Inline the panel wire layer here instead of widening the shared purity whitelist. */
const inlinePanelWire = {
  name: 'pixies-panel-wire-inline',
  resolveId(source: string) {
    return source === '@deepseek-ai/dsh-pixies-panel/types' ? panelWire : null
  },
}

export default defineConfig(({ env }) => {
  if (env?.DSH_BUILD_FACE !== undefined) return [{ entry: '' }]
  return preset({ env }).map(config => ({
    ...config,
    plugins: [inlinePanelWire, ...(Array.isArray(config.plugins) ? config.plugins : [])],
  }))
})
