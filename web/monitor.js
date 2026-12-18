import { hasMethod, nativeCall, ShellError } from './bridge.js'
import { internalStorage, storageAvailable } from './storage.js'

const states = new WeakMap()
const kinds = new Set(['js_error', 'rejection', 'dom_ready', 'load', 'first_contentful_paint',
  'largest_contentful_paint', 'long_task', 'http_ok', 'http_error'])
const nativeKinds = new Set(['navigation', 'loaded', 'ready', 'content', 'timeout', 'blank', 'unresponsive',
  'inconclusive', 'renderer_gone', 'load_failed', 'retry', 'wait', 'native_crash', 'native_hang', 'renderer_crash'])

export function bindMonitor(w, host) {
  if (!w) return
  const key = 'appshell.monitor.' + (host?.environment ?? 'default')
  const previous = states.get(w)
  if (previous?.key === key) return
  previous?.detach?.()
  states.set(w, { key, events: [], writes: Promise.resolve() })
}

async function state() {
  const value = states.get(globalThis.window)
  if (!value) throw new ShellError('NOT_CONFIGURED', '请先调用 shell.ready')
  value.loaded ??= (async () => {
    if (!storageAvailable()) return
    const rows = await internalStorage.get(value.key).catch(() => null)
    if (Array.isArray(rows)) value.events = rows.slice(-64)
      .filter(row => kinds.has(row?.event) && Number.isSafeInteger(row.at) && Number.isSafeInteger(row.durationMs))
      .map(({ event, at, durationMs }) => ({ event, at, durationMs }))
  })()
  await value.loaded
  return value
}

function save(s) {
  if (!storageAvailable() || s.scheduled) return
  s.scheduled = true
  s.writes = s.writes.catch(() => {}).then(async () => {
    s.scheduled = false
    try {
      if (s.events.length) await internalStorage.set(s.key, s.events.slice())
      else await internalStorage.remove(s.key)
    } catch { /* 存储写入失败不影响监控状态与上报 */ }
  })
}

function record(s, event, durationMs = 0) {
  if (!s?.detach || !Number.isFinite(durationMs)) return
  s.events.push({ event, at: Date.now(), durationMs: Math.max(0, Math.round(durationMs)) })
  if (s.events.length > 64) s.events.shift()
  save(s)
}

export function measureRequest(w, ok, elapsed) {
  record(states.get(w), ok ? 'http_ok' : 'http_error', elapsed)
}

async function nativeEvents() {
  if (!hasMethod('ShellDiagnostics', 'getReport')) return []
  const report = await nativeCall('ShellDiagnostics', 'getReport', {}, { timeoutMs: 3000 }).catch(() => null)
  if (!Array.isArray(report?.events)) return []
  return report.events.slice(-64).filter(e => nativeKinds.has(e?.event) && Number.isSafeInteger(e.at) &&
    Number.isSafeInteger(e.elapsedMs)).map(({ event, at, elapsedMs }) => ({ event, at, elapsedMs }))
}

function summarize(events, native) {
  const times = events.filter(e => e.event === 'http_ok' || e.event === 'http_error')
    .map(e => e.durationMs).sort((a, b) => a - b)
  const count = name => native.filter(e => e.event === name).length
  return {
    requests: times.length, requestFailures: events.filter(e => e.event === 'http_error').length,
    requestP95Ms: times.length ? times[Math.ceil(times.length * 0.95) - 1] : null,
    pageErrors: events.filter(e => e.event === 'js_error' || e.event === 'rejection').length,
    nativeCrashes: count('native_crash'), rendererCrashes: count('renderer_crash'), hangs: count('native_hang'),
  }
}

export const monitor = Object.freeze({
  async start() {
    const w = globalThis.window
    const s = await state()
    if (states.get(w) !== s || s.detach) return
    const stops = []
    s.detach = () => {
      s.detach = null
      for (const stop of stops) stop()
    }
    function listen(name, callback) {
      w.addEventListener(name, callback)
      stops.push(() => w.removeEventListener(name, callback))
    }
    listen('error', () => record(s, 'js_error'))
    listen('unhandledrejection', () => record(s, 'rejection'))
    const navigation = () => {
      const page = w.performance?.getEntriesByType?.('navigation')?.[0]
      if (page?.domContentLoadedEventEnd > 0) record(s, 'dom_ready', page.domContentLoadedEventEnd)
      if (page?.loadEventEnd > 0) record(s, 'load', page.loadEventEnd)
    }
    if (w.document?.readyState && w.document.readyState !== 'complete') {
      let timer
      listen('load', () => { timer = setTimeout(navigation, 0) })
      stops.push(() => clearTimeout(timer))
    } else navigation()
    for (const type of ['paint', 'largest-contentful-paint', 'longtask']) {
      if (!w.PerformanceObserver?.supportedEntryTypes?.includes(type)) continue
      const observer = new w.PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (type === 'longtask') record(s, 'long_task', entry.duration)
          else if (type === 'largest-contentful-paint') record(s, 'largest_contentful_paint', entry.startTime)
          else if (entry.name === 'first-contentful-paint') record(s, 'first_contentful_paint', entry.startTime)
        }
      })
      try { observer.observe({ type, buffered: true }); stops.push(() => observer.disconnect()) }
      catch { observer.disconnect() }
    }
  },
  async stop() {
    const s = await state()
    s.detach?.()
    await s.writes.catch(() => {})
  },
  async getReport() {
    const s = await state()
    await s.writes.catch(() => {})
    const native = await nativeEvents()
    const events = s.events.map(e => ({ ...e }))
    return { schemaVersion: 1, active: !!s.detach, events, nativeEvents: native, summary: summarize(events, native) }
  },
  async exportReport() {
    return new Blob([JSON.stringify(await monitor.getReport(), null, 2)], { type: 'application/json' })
  },
  async clear() {
    const s = await state()
    s.events = []
    save(s)
    await s.writes.catch(() => {})
  },
})
