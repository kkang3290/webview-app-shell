import { invoke, ShellError } from './bridge.js'

const windows = new WeakMap()
const expired = user => user.expiresAt != null && user.expiresAt <= Date.now()
const required = () => new ShellError('AUTH_REQUIRED', '请先登录')
export const cancelled = () => new ShellError('CANCELLED', '当前操作已停止')
export const invalid = () => new ShellError('INVALID_ARGUMENT', '账号或数据参数无效')
export const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_@.:-]{1,96}$/.test(value)
const validScopes = values => Array.isArray(values) && values.every(identifier)

function profile(input) {
  const { id, displayName = '', scopes = [], expiresAt = null } = input ?? {}
  if (!identifier(id) || typeof displayName !== 'string' || !validScopes(scopes) ||
      (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= 0))) {
    throw new ShellError('INVALID_RESULT', '身份服务返回了无效用户')
  }
  // 只向页面返回展示及授权信息。凭据的生命周期由身份服务管理。
  return Object.freeze({ id, displayName, scopes: Object.freeze([...new Set(scopes)]), expiresAt })
}

export function bindAccount(w, environment) {
  if (!w) return
  const previous = windows.get(w)
  if (previous && previous.environment === environment) return
  previous?.controller.abort()
  windows.set(w, { environment, listeners: new Set(), controller: new AbortController(), tail: Promise.resolve() })
}

function state() {
  const value = windows.get(globalThis.window)
  if (!value?.provider) throw new ShellError('NOT_CONFIGURED', '请先调用 ready 和 auth.configure')
  return value
}

export function subscribe(listeners, event, listener) {
  if (event !== 'change' || typeof listener !== 'function') throw invalid()
  listeners.add(listener)
  return async () => { listeners.delete(listener) }
}

export function emit(listeners, value) {
  for (const listener of [...listeners]) {
    try { Promise.resolve(listener(value)).catch(() => {}) } catch { /* 各订阅互不影响 */ }
  }
}

function revoke(s) {
  s.controller.abort()
  s.controller = new AbortController()
  s.pending = null
  s.owner = null
  emit(s.listeners, null)
}

function authenticate(s, operation, options) {
  if (s.pending) {
    if (s.pending.operation === operation && operation === 'refresh') return s.pending.promise
    throw new ShellError('BUSY', '身份操作尚未结束')
  }
  const { signal } = s.controller
  const user = s.owner?.user
  const task = { operation }
  s.pending = task
  task.promise = invoke(() => s.provider[operation]({ signal, user, method: options?.method }), { signal }).then(result => {
    if (signal.aborted) throw cancelled()
    if (result === null && operation !== 'signIn') {
      revoke(s)
      return null
    }
    const value = profile(result)
    if ((operation === 'refresh' && user.id !== value.id) || (operation !== 'restore' && expired(value))) {
      throw new ShellError('INVALID_RESULT', '身份服务返回的用户不匹配或已过期')
    }
    if (operation === 'restore' && expired(value) && !s.provider.refresh) {
      revoke(s)
      return null
    }
    s.owner ??= { state: s, signal, inbox: new Set(), sync: new Set(), snapshot: new Set() }
    s.owner.user = value
    const visible = expired(value) ? null : value
    emit(s.listeners, visible)
    return visible
  }).finally(() => { if (s.pending === task) s.pending = null })
  return task.promise
}

export const auth = Object.freeze({
  async configure(provider) {
    const s = windows.get(globalThis.window)
    if (!s) throw new ShellError('NOT_CONFIGURED', '请先调用 shell.ready')
    if (s.owner || s.pending || s.signingOut) throw new ShellError('BUSY', '请先退出当前账号')
    if (typeof provider?.signIn !== 'function' ||
        ['restore', 'refresh', 'signOut'].some(k => provider[k] !== undefined && typeof provider[k] !== 'function')) throw invalid()
    s.provider = provider
    return provider.restore ? authenticate(s, 'restore') : null
  },
  async signIn(options) {
    const s = state()
    if (s.owner && expired(s.owner.user) && !s.pending) revoke(s)
    if (s.owner || s.signingOut) throw new ShellError('BUSY', '请先退出当前账号')
    if (options?.method !== undefined && !identifier(options.method)) throw invalid()
    return authenticate(s, 'signIn', options)
  },
  async current() {
    const s = state()
    const user = s.owner?.user
    if (!user) return null
    if (expired(user)) {
      if (!s.provider.refresh && !s.pending) revoke(s)
      return null
    }
    return user
  },
  async refresh() {
    const s = state()
    if (!s.owner) throw required()
    if (!s.provider.refresh) throw new ShellError('UNSUPPORTED', '未配置身份刷新')
    return authenticate(s, 'refresh')
  },
  async require({ scopes = [] } = {}) {
    if (!validScopes(scopes)) throw invalid()
    const owner = await account()
    if (scopes.some(scope => !owner.user.scopes.includes(scope))) throw new ShellError('FORBIDDEN', '当前用户缺少所需授权')
    return owner.user
  },
  async signOut() {
    const s = state()
    if (s.signingOut) throw new ShellError('BUSY', '正在退出账号')
    const user = s.owner?.user
    s.signingOut = true
    revoke(s)
    try { await invoke(() => s.provider.signOut?.({ user })) }
    finally { s.signingOut = false }
  },
  async on(event, listener) { return subscribe(state().listeners, event, listener) },
})

export function activeOwner() {
  return windows.get(globalThis.window)?.owner ?? null
}

export async function account() {
  const s = state()
  const owner = s.owner
  if (!owner) throw required()
  if (expired(owner.user)) {
    if (!s.provider.refresh) {
      revoke(s)
      throw required()
    }
    if (!await auth.refresh()) throw required()
  }
  if (owner.signal.aborted) throw cancelled()
  return owner
}
