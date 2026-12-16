import { hasMethod, nativeCall, invoke, ShellError } from './bridge.js'

const hosts = new WeakMap()
export function bindAppUpdate(w, host) {
  if (w && host?.appUpdate) hosts.set(w, host)
  else if (w) hosts.delete(w)
}

export function hasAppUpdate(method) {
  return hosts.has(globalThis.window) && (method === undefined ||
    (method === 'check' && typeof window.fetch === 'function') ||
    (method === 'open' && hasMethod('ShellRuntime', 'openUpdate')))
}

function valid(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value)
}

function compare(a, b) {
  const parts = b.split('.').map(BigInt)
  for (const [i, item] of a.split('.').map(BigInt).entries()) {
    if (item !== parts[i]) return item > parts[i] ? 1 : -1
  }
  return 0
}

export function validRelease(version, minimum) {
  return valid(version) && valid(minimum) && compare(minimum, version) <= 0
}

export const appUpdate = Object.freeze({
  async check(_, control) {
    if (!hasAppUpdate('check')) throw new ShellError('UNSUPPORTED', '未配置应用更新')
    const host = hosts.get(window)
    const controller = new AbortController()
    try {
      return await invoke(async () => {
        let response
        try {
          response = await window.fetch(host.appUpdate.manifestUrl, {
            credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
          })
        } catch (error) { throw new ShellError('NETWORK_ERROR', '无法获取应用版本', error) }
        if (!response.ok) throw new ShellError('HTTP_ERROR', '检查应用版本失败 HTTP ' + response.status)
        const release = await response.json().catch(() => null)
        if (release?.schemaVersion !== 1 || !valid(host.version) ||
            !validRelease(release.version, release.minimumVersion) ||
            ['appId', 'environment', 'platform'].some(key => release[key] !== host[key]) ||
            (release.notes !== undefined && typeof release.notes !== 'string')) {
          throw new ShellError('INVALID_MANIFEST', '应用更新描述与当前宿主不匹配')
        }
        const status = compare(host.version, release.minimumVersion) < 0 ? 'required'
          : compare(host.version, release.version) < 0 ? 'optional' : 'current'
        return { status, currentVersion: host.version, version: release.version,
          minimumVersion: release.minimumVersion, notes: release.notes ?? '' }
      }, { timeoutMs: 15000, ...control })
    } finally { controller.abort() }
  },
  async open(_, control) {
    if (!hasAppUpdate('open')) throw new ShellError('UNSUPPORTED', '未配置应用更新入口')
    return nativeCall('ShellRuntime', 'openUpdate', {}, control)
  },
})
