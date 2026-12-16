// 构建器和 Web SDK 共用的校验规则，不依赖宿主或网络模块。
export const permissionNames = Object.freeze(['microphone', 'camera', 'notifications', 'photos', 'location'])

export function httpsUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value) || /[\s\\#]/.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password && url.hostname) return url
  } catch {}
}

export function validSettings(entries, defaults) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return false
  const values = Object.entries(entries)
  if (values.length > 100 || (!defaults && !values.length)) return false
  return values.every(([key, value]) => {
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(key) || key in Object.prototype || key === 'prototype') return false
    if (defaults && (!Object.hasOwn(defaults, key) || typeof defaults[key] !== typeof value)) return false
    return typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && value.length <= 512)
  })
}
