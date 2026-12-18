import { hasMethod, listenAll, nativeCall, ShellError } from './bridge.js'

function listen(target, names, listener) {
  if (!target?.addEventListener) throw new ShellError('UNSUPPORTED', '事件源不可用')
  for (const name of names) target.addEventListener(name, listener)
  return async () => { for (const name of names) target.removeEventListener(name, listener) }
}

export function networkStatus() {
  if (hasMethod('ShellRuntime', 'getNetwork')) return nativeCall('ShellRuntime', 'getNetwork')
  const nav = globalThis.window?.navigator
  return Promise.resolve({ connected: nav?.onLine ?? null, type: nav?.connection?.type ?? 'unknown' })
}

export async function onNetwork(event, callback) {
  if (event !== 'change' || typeof callback !== 'function') throw new ShellError('INVALID_ARGUMENT', '未知网络事件')
  if (hasMethod('ShellRuntime', 'getNetwork') && hasMethod('ShellRuntime', 'addListener')) {
    return listenAll('ShellRuntime', { network: callback })
  }
  const w = globalThis.window
  const update = () => {
    void networkStatus().then(status => {
      try { callback(status) } catch (error) { console.error('[appshell] network', error) }
    }).catch(() => {})
  }
  const stop = listen(w, ['online', 'offline'], update)
  const connection = w.navigator?.connection
  connection?.addEventListener?.('change', update)
  return async () => { await stop(); connection?.removeEventListener?.('change', update) }
}

// 先订阅，再排空原生队列。信号只触发读取，不重复投递信号携带的 URL。
const launches = new WeakMap()
const deliveredTaps = new WeakMap()
async function subscribeLaunch(callback) {
  if (typeof callback !== 'function') throw new ShellError('INVALID_ARGUMENT', '无效的事件回调')
  const w = globalThis.window
  if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
  let channel = launches.get(w)
  if (!channel) {
    const listeners = new Set()
    const stops = []
    const emit = event => {
      for (const listener of [...listeners]) {
        try { listener(event) } catch (error) { console.error('[appshell] launch', error) }
      }
    }
    const mobile = hasMethod('ShellRuntime', 'takeLaunches')
    const desktop = hasMethod('App', 'takeUrls') && (!w.appshell?.windowId || w.appshell.windowId === 'main')
    const push = hasMethod('Push', 'getLaunchNotification')
    let pending = Promise.resolve()
    const drain = async () => {
      if (!listeners.size) return
      if (mobile) {
        const result = await nativeCall('ShellRuntime', 'takeLaunches')
        for (const item of result?.launches ?? []) emit(item)
      } else if (desktop) {
        const result = await nativeCall('App', 'takeUrls')
        for (const url of result?.urls ?? []) emit({ source: 'deeplink', url })
      }
    }
    const signal = () => {
      pending = pending.then(drain).catch(error => console.error('[appshell] launch', error))
    }
    const notifications = deliveredTaps.get(w) ?? new Set()
    deliveredTaps.set(w, notifications)
    const opened = notification => {
      if (!notification) return
      const id = notification.openId || notification.id
      if (id && notifications.has(id)) return
      if (id) notifications.add(id)
      if (notifications.size > 64) notifications.delete(notifications.values().next().value)
      emit({ source: 'notification', notification })
    }
    const start = async () => {
      if (mobile) stops.push(await listenAll('ShellRuntime', { launch: signal }))
      else if (desktop) stops.push(await listenAll('App', { url: signal }))
      if (push && hasMethod('Push', 'addListener')) stops.push(await listenAll('Push', { opened }))
      await drain()
      if (push) opened((await nativeCall('Push', 'getLaunchNotification'))?.notification)
    }
    channel = { listeners, stops, started: Promise.resolve().then(start) }
    launches.set(w, channel)
  }
  const listener = event => callback(event)
  channel.listeners.add(listener)
  const stop = async () => {
    if (!channel.listeners.delete(listener) || channel.listeners.size) return
    launches.delete(w)
    await Promise.all(channel.stops.splice(0).map(remove => remove()))
  }
  try { await channel.started } catch (error) { await stop(); throw error }
  return stop
}

export async function onApp(event, callback) {
  if (typeof callback !== 'function') throw new ShellError('INVALID_ARGUMENT', '无效的生命周期回调')
  if (event === 'launch') return subscribeLaunch(callback)
  if (!['pause', 'resume'].includes(event)) throw new ShellError('INVALID_ARGUMENT', '未知生命周期事件')
  return onActivity(active => { if (active === (event === 'resume')) callback() })
}

export async function onActivity(callback) {
  if (typeof callback !== 'function') throw new ShellError('INVALID_ARGUMENT', '无效的活动回调')
  const doc = globalThis.window?.document
  let active = doc?.visibilityState !== 'hidden'
  const change = next => {
    if (next === active) return
    active = next
    callback(active)
  }
  if (hasMethod('ShellRuntime', 'addListener')) {
    return listenAll('ShellRuntime', { state: state => change(state.active) })
  }
  return listen(doc, ['visibilitychange'], () => change(doc.visibilityState !== 'hidden'))
}
