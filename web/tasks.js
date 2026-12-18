import { ShellError } from './bridge.js'
import { networkStatus, onActivity, onNetwork } from './events.js'

const registries = new WeakMap()

function registry() {
  const w = globalThis.window
  if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
  if (!registries.has(w)) registries.set(w, new Map())
  return registries.get(w)
}

function createTask({ id, intervalMs, onlineOnly = false, immediate = true, run }) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || typeof run !== 'function' ||
      typeof onlineOnly !== 'boolean' || typeof immediate !== 'boolean' ||
      !Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > 2147483647) {
    throw new ShellError('INVALID_ARGUMENT', '需要任务 ID、回调和至少一秒的执行间隔')
  }
  const stops = []
  let active = globalThis.window?.document?.visibilityState !== 'hidden'
  let online = !onlineOnly
  let started = false, cancelled = false, failed = false, revision = 0
  let timer, current, pending
  const enabled = () => started && !cancelled && active && online

  function wait() {
    if (enabled()) timer = setTimeout(() => execute('interval'), intervalMs)
  }

  async function execute(reason) {
    if (!enabled()) return
    clearTimeout(timer)
    if (current) {
      if (current.signal.aborted) pending = reason
      return
    }
    current = new AbortController()
    failed = false
    try { await run({ id, reason, signal: current.signal }) }
    catch { failed = !current.signal.aborted }
    finally {
      current = null
      const next = pending
      pending = null
      if (next) void execute(next)
      else wait()
    }
  }

  function suspend() {
    clearTimeout(timer)
    pending = null
    current?.abort()
  }

  function network(connected, reason) {
    const before = online
    online = connected === true
    if (!online) suspend()
    else if (!before) void execute(reason)
  }

  async function refresh() {
    const token = ++revision
    const status = await networkStatus().catch(() => null)
    if (token === revision && !cancelled) network(status?.connected, 'resume')
  }

  async function attach(subscription) {
    const remove = await subscription
    if (cancelled) await remove()
    else stops.push(remove)
  }

  return {
    async start() {
      await attach(onActivity(visible => {
        active = visible
        if (!visible) suspend()
        else if (onlineOnly) { online = false; void refresh() }
        else void execute('resume')
      }))
      if (onlineOnly && !cancelled) {
        await attach(onNetwork('change', status => {
          revision++
          if (!cancelled) network(status.connected, 'reconnect')
        }))
        if (!revision && !cancelled) await refresh()
      }
      started = true
      if (immediate) void execute('start')
      else wait()
    },
    async stop() {
      cancelled = true
      suspend()
      await Promise.all(stops.splice(0).map(remove => remove()))
    },
    snapshot() {
      const state = !enabled() ? 'paused' : current ? 'running' : failed ? 'failed' : 'waiting'
      return { id, intervalMs, onlineOnly, state }
    },
  }
}

export const tasks = Object.freeze({
  async schedule(options) {
    const entries = registry()
    const task = createTask(options ?? {})
    const { id } = options
    if (entries.has(id)) throw new ShellError('BUSY', '任务已登记')
    entries.set(id, task)
    try { await task.start() }
    catch (error) {
      if (entries.get(id) === task) entries.delete(id)
      await task.stop()
      throw error
    }
  },
  async cancel({ id } = {}) {
    const entries = registry()
    const task = entries.get(id)
    if (!task) return false
    entries.delete(id)
    await task.stop()
    return true
  },
  async list() { return Array.from(registry().values(), task => task.snapshot()) },
})
