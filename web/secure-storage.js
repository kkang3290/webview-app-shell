import { ShellError } from './bridge.js'

const scopes = new WeakMap()
function validScope(env) {
  return typeof env === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(env) && !env.includes('..') ? env : 'default'
}

export function bindSecureStorage(w, env) {
  if (w) scopes.set(w, validScope(env))
}

function name(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_.-]{1,96}$/.test(key)) {
    throw new ShellError('INVALID_ARGUMENT', '无效的安全存储键名')
  }
  return (scopes.get(globalThis.window) ?? 'default') + ':' + key
}

export function createSecureStorage(call) {
  return {
    async isAvailable(_, control) {
      const result = await call('ShellSecureStorage.isAvailable', {}, control)
      if (typeof result?.available !== 'boolean') throw new ShellError('INVALID_RESULT', '安全存储响应异常')
      return result
    },
    async get(key, control) {
      const result = await call('ShellSecureStorage.get', { key: name(key) }, control)
      if (!result || typeof result !== 'object') throw new ShellError('INVALID_RESULT', '安全存储响应异常')
      const { value } = result
      if (value !== null && typeof value !== 'string') throw new ShellError('INVALID_RESULT', '安全存储响应异常')
      return value
    },
    async set(key, value, control) {
      if (typeof value !== 'string') throw new ShellError('INVALID_ARGUMENT', '安全存储只接受文本')
      if (new TextEncoder().encode(value).length > 4096) throw new ShellError('TOO_LARGE', '最多保存 4096 字节')
      await call('ShellSecureStorage.set', { key: name(key), value }, control)
    },
    async remove(key, control) { await call('ShellSecureStorage.remove', { key: name(key) }, control) },
  }
}
