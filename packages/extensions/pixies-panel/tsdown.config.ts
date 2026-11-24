import { defineConfig } from 'tsdown'

/**
 * Pixies owns this package's bundle. The shared workspace pass sets
 * DSH_BUILD_FACE and skips it; the standalone `bundle` script emits the
 * Host plugin entry from the declarations produced by the pixies build.
 */
export default defineConfig(({ env }) => env?.DSH_BUILD_FACE !== undefined
  ? [{ entry: '' }]
  : [{
      entry: ['lib/types/index.js'],
      outDir: 'lib',
      format: ['esm'],
      platform: 'node',
      target: 'es2024',
      fixedExtension: false,
      dts: false,
      clean: false,
    }])
