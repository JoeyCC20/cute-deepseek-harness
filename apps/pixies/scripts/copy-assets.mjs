/** Copy non-TypeScript runtime assets into lib/ so clean builds stay complete. */

import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
copyFileSync(join(root, 'src', 'pixies-keychain.cjs'), join(root, 'lib', 'pixies-keychain.cjs'))
// The voice contract ships with the app: a packaged build reads it from lib/config.
mkdirSync(join(root, 'lib', 'config'), { recursive: true })
copyFileSync(join(root, 'config', 'voice-contract.json'), join(root, 'lib', 'config', 'voice-contract.json'))
