'use strict'

const { safeStorage } = require('electron')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const path = require('node:path')

async function available() {
  try {
    if (!await safeStorage.isAsyncEncryptionAvailable()) return false
    return process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
  } catch { return false }
}

let pending = Promise.resolve()
function operation(action) {
  return (input, ctx) => {
    const run = pending.then(async () => {
      const { key, value } = input
      if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,256}$/.test(key)) throw new Error('INVALID_ARGUMENT')
      if (action === 'set') {
        if (typeof value !== 'string') throw new Error('INVALID_ARGUMENT')
        if (Buffer.byteLength(value) > 4096) throw new Error('TOO_LARGE')
      }
      if (action !== 'remove' && !await available()) throw new Error('UNAVAILABLE')
      const dir = path.join(ctx.userData, 'appshell-secure')
      const file = path.join(dir, createHash('sha256').update(key).digest('hex'))
      async function write(text) {
        const encrypted = await safeStorage.encryptStringAsync(text)
        await fs.mkdir(dir, { recursive: true, mode: 0o700 })
        await fs.writeFile(file + '.tmp', encrypted, { mode: 0o600 })
        await fs.rename(file + '.tmp', file)
      }
      try {
        if (action === 'remove') {
          await fs.rm(file + '.tmp', { force: true })
          return await fs.rm(file, { force: true })
        }
        if (action === 'set') return await write(JSON.stringify({ key, value }))
        const encrypted = await fs.readFile(file).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
        if (!encrypted) return { value: null }
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted)
        const record = JSON.parse(result)
        if (record.key !== key || typeof record.value !== 'string') throw new Error()
        if (shouldReEncrypt) await write(result)
        return { value: record.value }
      } catch { throw new Error('STORAGE_ERROR') }
    })
    pending = run.catch(() => {})
    return run
  }
}

exports.isAvailable = async () => ({ available: await available() })
exports.set = operation('set')
exports.get = operation('get')
exports.remove = operation('remove')
