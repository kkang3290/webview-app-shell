import { hasMethod, nativeCall, ShellError, invoke } from './bridge.js'

const publicWebPrefix = 'appshell:kv:'
const internalWebPrefix = 'appshell:sys:'
const internalNativePrefix = '__appshell_sys__:'

export function storageAvailable() {
  if (hasMethod('ShellRuntime', 'storage')) return true
  try { return Boolean(globalThis.window?.localStorage) } catch { return false }
}

function createStore({ webPrefix, nativePrefix, reservedPrefix }) {
  const maxKeyLength = 256 - nativePrefix.length

  async function execute(action, key, value) {
    if (!['keys', 'clear'].includes(action)) {
      if (typeof key !== 'string' || !key || key.length > maxKeyLength) {
        throw new ShellError('INVALID_ARGUMENT', '键长度必须为 1 到 ' + maxKeyLength + ' 个字符')
      }
      if (reservedPrefix && key.startsWith(reservedPrefix)) {
        throw new ShellError('INVALID_ARGUMENT', '存储键不能使用保留前缀')
      }
    }
    if (hasMethod('ShellRuntime', 'storage')) {
      if (action === 'keys') {
        const result = await nativeCall('ShellRuntime', 'storage', { action: 'keys' })
        const raw = Array.isArray(result?.keys) ? result.keys : []
        const keys = nativePrefix
          ? raw.filter(name => typeof name === 'string' && name.startsWith(nativePrefix)).map(name => name.slice(nativePrefix.length))
          : raw.filter(name => typeof name === 'string' && (!reservedPrefix || !name.startsWith(reservedPrefix)))
        return { keys }
      }
      if (action === 'clear') {
        const { keys } = await execute('keys')
        for (const name of keys) {
          await nativeCall('ShellRuntime', 'storage', { action: 'remove', key: nativePrefix + name })
        }
        return
      }
      return nativeCall('ShellRuntime', 'storage', { action, key: nativePrefix + key, value })
    }
    return invoke(() => {
      if (!storageAvailable()) throw new ShellError('UNSUPPORTED', '存储不可用')
      const store = globalThis.window.localStorage
      if (action === 'get') return { value: store.getItem(webPrefix + key) }
      if (action === 'set') return store.setItem(webPrefix + key, value)
      if (action === 'remove') return store.removeItem(webPrefix + key)
      const keys = Array.from({ length: store.length }, (_, i) => store.key(i))
        .filter(name => name?.startsWith(webPrefix))
      if (action === 'keys') return { keys: keys.map(name => name.slice(webPrefix.length)) }
      for (const name of keys) store.removeItem(name)
    })
  }

  return Object.freeze({
    async get(key) {
      const result = await execute('get', key)
      const value = result?.value
      if (value == null) return null
      if (typeof value !== 'string') throw new ShellError('INVALID_RESULT', '存储数据格式无效')
      try { return JSON.parse(value) }
      catch (error) { throw new ShellError('INVALID_RESULT', '存储数据不是有效的 JSON', error) }
    },
    async set(key, value) {
      let data
      try { data = JSON.stringify(value) } catch {}
      if (data === undefined) throw new ShellError('INVALID_ARGUMENT', '只能存储 JSON 数据')
      await execute('set', key, data)
    },
    async keys() { return (await execute('keys')).keys.sort() },
    async remove(key) { await execute('remove', key) },
    async clear() { await execute('clear') },
  })
}

export const storage = createStore({
  webPrefix: publicWebPrefix,
  nativePrefix: '',
  reservedPrefix: internalNativePrefix,
})

export const internalStorage = createStore({
  webPrefix: internalWebPrefix,
  nativePrefix: internalNativePrefix,
  reservedPrefix: '',
})
