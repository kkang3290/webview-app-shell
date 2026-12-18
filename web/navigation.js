import { hasMethod, nativeCall, ShellError } from './bridge.js'

const settings = new WeakMap()

export function configureNavigation(w, config) {
  if (w) settings.set(w, config ?? {})
}

function backEvent() {
  return settings.get(globalThis.window)?.nativeBackEvent ?? 'appshell:back'
}

function isRoot() {
  const w = globalThis.window
  const rule = settings.get(w)?.rootPages?.find(page => page.path === w?.location?.pathname)
  if (!rule) return false
  const params = new URLSearchParams(w.location.search)
  return !(rule.childQuery ?? []).some(query => {
    const i = query.indexOf('=')
    return i < 0 ? params.has(query) : params.getAll(query.slice(0, i)).includes(query.slice(i + 1))
  })
}

function navigate(action, control) {
  return nativeCall('ShellRuntime', 'navigation', { action }, control)
}

async function route(method, options, control) {
  if (!hasMethod('ShellRuntime', 'navigation')) throw new ShellError('UNSUPPORTED', '原生导航不可用')
  if (control?.signal?.aborted) throw new ShellError('CANCELLED', '调用已取消')
  const { path } = options ?? {}
  const w = globalThis.window
  if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
  if (typeof path !== 'string' || !/^\/(?!\/)/.test(path) || /[\\\x00-\x1f]/.test(path)) {
    throw new ShellError('INVALID_ARGUMENT', '需要以单个 / 开头的应用路径')
  }
  const target = new URL(path, w.location.href)
  if (target.host !== w.location.host || target.protocol !== w.location.protocol) {
    throw new ShellError('INVALID_ARGUMENT', '仅支持应用内路径')
  }
  w.history[method](null, '', path)
  const PopState = w.PopStateEvent ?? globalThis.PopStateEvent ?? globalThis.Event
  w.dispatchEvent(new PopState('popstate', { state: null }))
}

export const navigation = Object.freeze({
  async getState(_, control) {
    const state = await navigate('state', control)
    return { canGoBack: state.canGoBack && !isRoot(), canGoForward: state.canGoForward }
  },
  async back(_, control) {
    if (!hasMethod('ShellRuntime', 'navigation')) throw new ShellError('UNSUPPORTED', '原生导航不可用')
    if (control?.signal?.aborted) throw new ShellError('CANCELLED', '调用已取消')
    const w = globalThis.window
    const EventCtor = w?.Event ?? globalThis.Event
    if (!w.dispatchEvent(new EventCtor(backEvent(), { cancelable: true })) || isRoot()) return { performed: false }
    return navigate('back', control)
  },
  forward: (_, control) => navigate('forward', control),
  reload: (_, control) => navigate('reload', control),
  push: (options, control) => route('pushState', options, control),
  replace: (options, control) => route('replaceState', options, control),
  async on(event, listener) {
    if (event !== 'back' || typeof listener !== 'function') throw new ShellError('INVALID_ARGUMENT', '未知导航事件')
    if (!hasMethod('ShellRuntime', 'navigation')) throw new ShellError('UNSUPPORTED', '原生导航不可用')
    const w = globalThis.window
    const type = backEvent()
    w.addEventListener(type, listener)
    return async () => w.removeEventListener(type, listener)
  },
})
