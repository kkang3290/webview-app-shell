import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const sdk = process.env.APPSHELL_EXAMPLE_SDK ?? fileURLToPath(new URL('../../web/', import.meta.url))
fs.mkdirSync('dist', { recursive: true })
fs.cpSync(path.resolve(sdk), 'dist/sdk', { recursive: true })
for (const file of ['index.html', 'kit.js', 'workspace.js', 'ui.js', 'account.js', 'services.js',
  'workflows.js', 'platform.js', 'panel.html']) {
  fs.copyFileSync(file, 'dist/' + file)
}
