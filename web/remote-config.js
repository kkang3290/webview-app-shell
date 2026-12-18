import { requestJson } from './http.js'
import { internalStorage, storageAvailable } from './storage.js'
import { invoke, ShellError } from './bridge.js'
import { validSettings } from './config-schema.js'

const states = new WeakMap()
const invalid = () => new ShellError('INVALID_MANIFEST', '远程配置与应用或配置版本不匹配')
const unsupported = () => new ShellError('UNSUPPORTED', '当前环境未启用远程配置')

export function bindRemoteConfig(w, host) {
  if (!w) return
  const settings = host?.remoteConfig
  if (!settings) { states.delete(w); return }
  const { appId, environment, platform } = host
  const target = { appId, environment, platform }
  const signature = JSON.stringify([target, settings])
  const previous = states.get(w)
  if (previous?.signature === signature) return
  const { url, ttlSeconds, defaults } = settings
  states.set(w, {
    target, signature, url, defaults: Object.freeze({ ...defaults }), ttlMs: ttlSeconds * 1000,
    key: 'appshell.flags.' + platform + '.' + environment, listeners: previous?.listeners ?? new Set(),
  })
}

export function supportsRemote(method) {
  const w = globalThis.window
  const s = states.get(w)
  return !!s && (method === undefined || (Object.hasOwn(remoteConfig, method) &&
    (method !== 'refresh' || !!s.url && typeof w?.fetch === 'function')))
}

function validate(s, data) {
  if (data?.schemaVersion !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
      !Object.entries(s.target).every(([key, value]) => data[key] === value) || !validSettings(data.values, s.defaults)) throw invalid()
  return { schemaVersion: 1, ...s.target, revision: data.revision, values: { ...data.values } }
}

async function state() {
  const s = states.get(globalThis.window)
  if (!s) throw unsupported()
  s.loaded ??= (async () => {
    if (!storageAvailable()) return
    const saved = await internalStorage.get(s.key).catch(() => null)
    if (!saved || saved.url !== s.url || !Number.isSafeInteger(saved.at)) return
    try {
      s.release = validate(s, saved.release)
      s.at = saved.at
      s.source = 'cache'
    } catch { /* 旧版本字段不兼容时使用内置值。 */ }
  })()
  await s.loaded
  return s
}

function snapshot(s) {
  const age = Date.now() - s.at
  const fresh = s.release && age >= 0 && age < s.ttlMs
  return Object.freeze({
    source: fresh ? s.source : 'defaults', revision: fresh ? s.release.revision : 0,
    values: fresh ? Object.freeze({ ...s.defaults, ...s.release.values }) : s.defaults,
  })
}

async function refresh(s, control) {
  const { data } = await requestJson(s.url, { limit: 65536 }, control)
  const release = validate(s, data)
  const previous = s.release
  if (previous && (release.revision < previous.revision ||
      (release.revision === previous.revision && (Object.keys(release.values).length !== Object.keys(previous.values).length ||
        Object.entries(previous.values).some(([key, value]) => release.values[key] !== value))))) throw invalid()
  const at = Date.now()
  if (storageAvailable()) await internalStorage.set(s.key, { at, url: s.url, release }).catch(() => {})
  s.release = release
  s.at = at
  s.source = 'remote'
  const result = snapshot(s)
  for (const listener of [...s.listeners]) {
    try { Promise.resolve(listener(result)).catch(() => {}) } catch { /* 忽略单个订阅者的异常。 */ }
  }
  return result
}

export const remoteConfig = Object.freeze({
  async snapshot() { return snapshot(await state()) },
  async get(key) {
    const { values } = await remoteConfig.snapshot()
    if (typeof key !== 'string' || !Object.hasOwn(values, key)) throw new ShellError('INVALID_ARGUMENT', '未声明的配置项')
    return values[key]
  },
  async enabled(key) {
    const value = await remoteConfig.get(key)
    if (typeof value !== 'boolean') throw new ShellError('INVALID_ARGUMENT', '功能开关必须为布尔值')
    return value
  },
  async refresh(control) {
    const s = await state()
    if (!s.url) throw unsupported()
    if (!s.pending) {
      const task = refresh(s, control).finally(() => { if (s.pending === task) s.pending = null })
      s.pending = task
      return task
    }
    return control?.signal || control?.timeoutMs ? invoke(() => s.pending, control) : s.pending
  },
  async on(event, listener) {
    if (event !== 'change' || typeof listener !== 'function') throw new ShellError('INVALID_ARGUMENT', '无效的配置监听器')
    const { listeners } = await state()
    listeners.add(listener)
    return async () => { listeners.delete(listener) }
  },
})
