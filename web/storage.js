import { hasMethod, nativeCall, ShellError, invoke } from './bridge.js'

const prefix = 'appshell:kv:'
export function storageAvailable() {
  if (hasMethod('ShellRuntime', 'storage')) return true
  try { return Boolean(globalThis.window?.localStorage) } catch { return false }
}

async function execute(action, key, value) {
  if (!['keys', 'clear'].includes(action) && (typeof key !== 'string' || !key || key.length > 256)) {
    throw new ShellError('INVALID_ARGUMENT', '键长度必须为 1 到 256 个字符')
  }
  if (hasMethod('ShellRuntime', 'storage')) {
    return nativeCall('ShellRuntime', 'storage', { action, key, value })
  }
  return invoke(() => {
    if (!storageAvailable()) throw new ShellError('UNSUPPORTED', '存储不可用')
    const store = globalThis.window.localStorage
    if (action === 'get') return { value: store.getItem(prefix + key) }
    if (action === 'set') return store.setItem(prefix + key, value)
    if (action === 'remove') return store.removeItem(prefix + key)
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i))
      .filter(name => name?.startsWith(prefix))
    if (action === 'keys') return { keys: keys.map(name => name.slice(prefix.length)) }
    for (const name of keys) store.removeItem(name)
  })
}

export const storage = {
  async get(key) {
    const { value } = await execute('get', key)
    return value == null ? null : JSON.parse(value)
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
}
