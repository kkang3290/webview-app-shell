import { invoke, ShellError, hasMethod } from './bridge.js'
import { networkStatus, onNetwork as subscribeChanges, onApp } from './events.js'

// 先订阅后取快照。若快照期间有事件到达，只接受较新的事件。
function watch(accept) {
  let revision = 0
  let active = true
  const stops = []
  const stop = async () => {
    active = false
    await Promise.all(stops.splice(0).map(remove => remove()))
  }
  const changed = status => {
    revision++
    if (active) accept(status)
  }
  const refresh = async () => {
    const start = ++revision
    const status = await networkStatus()
    if (revision === start && active) accept(status)
  }
  const attach = async subscription => {
    const remove = await subscription
    if (active) stops.push(remove)
    else await remove()
  }
  const start = async () => {
    await attach(subscribeChanges('change', changed))
    if (!active) return
    if (globalThis.window?.document?.addEventListener || hasMethod('ShellRuntime', 'addListener')) {
      await attach(onApp('resume', () => refresh().catch(() => {})))
    }
    if (active && !revision) await refresh()
  }
  return { stop, ready: start() }
}

export async function onNetwork(event, callback) {
  if (event !== 'reconnect') return subscribeChanges(event, callback)
  if (typeof callback !== 'function') throw new ShellError('INVALID_ARGUMENT', '无效的网络监听回调')
  let offline = false
  const watcher = watch(status => {
    if (status.connected === false) offline = true
    else if (status.connected && offline) {
      offline = false
      callback(status)
    }
  })
  try { await watcher.ready } catch (error) { await watcher.stop(); throw error }
  return watcher.stop
}

export async function waitUntilOnline(control) {
  let subscription
  try {
    return await invoke(() => new Promise((resolve, reject) => {
      subscription = watch(status => {
        if (status.connected === true) resolve(status)
        if (status.connected == null) reject(new ShellError('UNAVAILABLE', '无法判断设备网络状态'))
      })
      subscription.ready.catch(reject)
    }), control)
  } finally {
    // 超时也要移除可能仍在异步注册的原生监听。
    await subscription?.stop()
  }
}
