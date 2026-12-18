import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const roots = ['bin', 'src', 'web', 'templates/desktop', 'templates/plugins', 'templates/miniprogram']
const exts = new Set(['.js', '.mjs', '.cjs'])
const files = []

function walk(dir) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.appshell') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (exts.has(path.extname(entry.name))) files.push(full)
  }
}

for (const dir of roots) walk(path.join(root, dir))
files.sort()

let failed = 0
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    process.stderr.write(`Syntax error in ${path.relative(root, file)}:\n${result.stderr}\n`)
    failed++
  }
}

if (failed > 0) process.exit(1)
process.stdout.write(`Syntax check passed for ${files.length} JS/MJS/CJS files.\n`)
