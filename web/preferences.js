import { internalStorage, storageAvailable } from './storage.js'
import { hasMethod, nativeCall, ShellError } from './bridge.js'

const windows = new WeakMap()
const configuring = new WeakMap()
const key = 'appshell.preferences'
const themes = ['system', 'dark', 'light']
const invalid = () => new ShellError('INVALID_ARGUMENT', '请提供有效的主题和语言配置')

function current() {
  const state = windows.get(globalThis.window)
  if (!state) throw new ShellError('NOT_CONFIGURED', '请先调用 preferences.configure')
  return state
}

function match(state) {
  if (state.locale !== 'system') return state.locale
  const locales = Object.keys(state.messages)
  const nav = state.w?.navigator
  for (const requested of nav?.languages ?? [nav?.language]) {
    if (!requested) continue
    const exact = locales.find(code => code.toLowerCase() === requested.toLowerCase())
    if (exact) return exact
    const language = requested.toLowerCase().split('-')[0]
    const related = locales.find(code => code.toLowerCase().split('-')[0] === language)
    if (related) return related
  }
  return state.fallback
}

function computeSnapshot(state) {
  const { theme, locale, media } = state
  const resolvedTheme = theme === 'system' ? (media?.matches ? 'dark' : 'light') : theme
  const resolvedLocale = match(state)
  return Object.freeze({ theme, locale, resolvedTheme, resolvedLocale })
}

async function apply(state) {
  const snapshot = computeSnapshot(state)
  const { resolvedTheme, resolvedLocale } = snapshot
  state.value = snapshot
  const root = state.w?.document?.documentElement
  if (root) {
    root.dataset.theme = resolvedTheme
    root.style.colorScheme = resolvedTheme
    root.lang = resolvedLocale
    root.dir = /^(ar|he|fa|ur)(-|$)/i.test(resolvedLocale) ? 'rtl' : 'ltr'
  }
  if (hasMethod('StatusBarTheme', 'setTheme')) {
    // 部分宿主在窗口尚未显示时无法设置状态栏，页面仍可应用主题。
    await nativeCall('StatusBarTheme', 'setTheme', {
      color: state.colors[resolvedTheme], darkIcons: resolvedTheme === 'light',
    }, { timeoutMs: 2000 }).catch(() => {})
  }
  for (const listener of [...state.listeners]) {
    try { Promise.resolve(listener(snapshot)).catch(() => {}) } catch {}
  }
  return snapshot
}

function serialize(state, operation) {
  const task = state.pending.then(operation)
  state.pending = task.catch(() => {})
  return task
}

export const preferences = Object.freeze({
  async configure({ messages, fallback, colors = {} } = {}) {
    if (!messages || typeof messages !== 'object' || !Object.hasOwn(messages, fallback)) throw invalid()
    for (const [locale, entries] of Object.entries(messages)) {
      if (locale === 'system' || !entries || typeof entries !== 'object' || Array.isArray(entries) ||
          Object.values(entries).some(text => typeof text !== 'string')) throw invalid()
      try { Intl.getCanonicalLocales(locale) } catch { throw invalid() }
    }
    const palette = { light: '#ffffff', dark: '#111827', ...colors }
    if (Object.values(palette).some(color => !/^#[\da-f]{6}$/i.test(color))) throw invalid()
    const w = globalThis.window
    if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
    const task = (configuring.get(w) ?? Promise.resolve()).then(async () => {
      const previous = windows.get(w)
      await previous?.pending
      const stored = storageAvailable() ? await internalStorage.get(key).catch(() => previous?.value) : previous?.value
      previous?.detach()
      const media = w.matchMedia?.('(prefers-color-scheme: dark)')
      const state = {
        w, messages, fallback, colors: palette, media, listeners: previous?.listeners ?? new Set(),
        theme: themes.includes(stored?.theme) ? stored.theme : 'system',
        locale: Object.hasOwn(messages, stored?.locale) ? stored.locale : 'system',
        pending: Promise.resolve(),
      }
      state.value = computeSnapshot(state)
      const refresh = () => serialize(state, () => apply(state))
      const onSystemChange = () => { void refresh().catch(() => {}) }
      media?.addEventListener?.('change', onSystemChange)
      w.addEventListener('languagechange', onSystemChange)
      state.detach = () => {
        media?.removeEventListener?.('change', onSystemChange)
        w.removeEventListener('languagechange', onSystemChange)
      }
      windows.set(w, state)
      return refresh()
    })
    configuring.set(w, task.catch(() => {}))
    return task
  },
  async get() { return current().value },
  async set(options) {
    const state = current()
    if (!options || !Object.keys(options).length || Object.keys(options).some(k => !['theme','locale'].includes(k))) throw invalid()
    return serialize(state, async () => {
      const { theme = state.theme, locale = state.locale } = options
      if (!themes.includes(theme) || typeof locale !== 'string' ||
          (locale !== 'system' && !Object.hasOwn(state.messages, locale))) throw invalid()
      if (storageAvailable()) await internalStorage.set(key, { theme, locale })
      Object.assign(state, { theme, locale })
      return apply(state)
    })
  },
  t(name, params) {
    const { messages, fallback, value } = current()
    const lookup = code => Object.hasOwn(messages[code], name) ? messages[code][name] : undefined
    const text = lookup(value.resolvedLocale) ?? lookup(fallback) ?? String(name)
    const map = params && typeof params === 'object' ? params : {}
    return text.replace(/\{(\w+)\}/g, (raw, field) => Object.hasOwn(map, field) ? String(map[field]) : raw)
  },
  async on(event, listener) {
    if (event !== 'change' || typeof listener !== 'function') throw invalid()
    const { listeners } = current()
    listeners.add(listener)
    return async () => { listeners.delete(listener) }
  },
})
