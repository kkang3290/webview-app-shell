import { hasMethod, invoke, ShellError } from './bridge.js'
import { onApp, networkStatus } from './events.js'
import { onNetwork } from './connectivity.js'
import { account, activeOwner, cancelled, identifier, invalid, subscribe } from './auth.js'
import { records, snapshot } from './account-store.js'

const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype'])

function copyPayload(payload) {
  try {
    return JSON.parse(JSON.stringify(payload, function (key, value) {
      if (key && forbiddenKeys.has(key)) throw invalid()
      const original = this[key]
      if (original && typeof original === 'object' && !Array.isArray(original)) {
        const prototype = Object.getPrototypeOf(original)
        if ((prototype && Object.getPrototypeOf(prototype) !== null) || original !== value) throw invalid()
        for (const ownKey of Object.keys(original)) {
          if (forbiddenKeys.has(ownKey)) throw invalid()
        }
      }
      if (['undefined', 'bigint', 'symbol', 'function'].includes(typeof value) ||
          (typeof value === 'number' && !Number.isFinite(value))) throw invalid()
      return value
    }))
  } catch { throw invalid() }
}

function active(worker) {
  if (worker.controller.signal.aborted || worker.owner.signal.aborted) throw cancelled()
}

function merge(current, delta) {
  try {
    if (typeof delta?.cursor !== 'string' || !delta.cursor || !Array.isArray(delta.changes)) throw invalid()
    const items = new Map(current.items.map(row => [row.id, row]))
    for (const change of delta.changes) {
      if (!identifier(change?.id)) throw invalid()
      const { id } = change
      if (change.deleted === true && !Object.hasOwn(change, 'value')) items.delete(id)
      else if (change.deleted === undefined && Object.hasOwn(change, 'value')) {
        items.set(id, { id, value: copyPayload(change.value) })
      } else throw invalid()
    }
    return { cursor: delta.cursor, items: [...items.values()] }
  } catch { throw new ShellError('INVALID_RESULT', '增量数据格式无效') }
}

async function pullChanges(worker) {
  const { owner, controller, pull } = worker
  const { cursor } = await snapshot(owner)
  active(worker)
  let delta
  try {
    const { signal } = controller
    delta = await invoke(() => pull({ user: owner.user, cursor, signal }), { signal })
  } catch {
    active(worker)
    return { status: 'retry' }
  }
  active(worker)
  // 游标与数据一起保存。写入被拒绝时下次仍请求原来的游标。
  await snapshot(owner, current => {
    active(worker)
    if (current.cursor !== cursor) throw cancelled()
    return merge(current, delta)
  })
  return { status: 'idle' }
}

async function drain(worker) {
  const { owner, controller, send } = worker
  while (true) {
    active(worker)
    const [item] = await records(owner, 'sync')
    if (!item && !worker.pull) return { status: 'idle' }
    if (item?.state === 'conflict') return { status: 'conflict' }
    if ((await networkStatus()).connected === false) return { status: 'offline' }
    active(worker)
    if (await account() !== owner) throw cancelled()
    if (!item) return pullChanges(worker)
    const id = item.id
    let status
    try {
      const result = await invoke(() => send(item, { user: owner.user, signal: controller.signal }), { signal: controller.signal })
      status = result?.status
    } catch {
      active(worker)
      status = 'retry'
    }
    active(worker)
    if (!['accepted', 'conflict', 'retry'].includes(status)) throw new ShellError('INVALID_RESULT', '同步服务未确认操作')
    await records(owner, 'sync', rows => {
      active(worker)
      if (rows[0]?.id !== id) throw cancelled()
      if (status === 'accepted') return rows.slice(1)
      rows[0].state = status
      rows[0].attempts++
      return rows
    })
    if (status !== 'accepted') return { status }
  }
}

// 一个账号只有一个发送循环。入队可与网络请求并行，回执只提交队首的同一条变更。
function flush(worker) {
  if (!worker) throw new ShellError('NOT_CONFIGURED', '请先调用 sync.start')
  if (!worker.running) {
    worker.dirty = false
    worker.reconnected = false
    worker.resolved = false
    worker.running = drain(worker).finally(() => { worker.running = null })
  }
  return worker.running
}

function schedule(worker, reason) {
  if (!worker?.auto || worker.controller.signal.aborted) return
  if (worker.running) {
    worker.dirty = true
    if (reason === 'reconnect') worker.reconnected = true
    if (reason === 'resolve') worker.resolved = true
    const pending = worker.running
    if (worker.scheduled === pending) return
    worker.scheduled = pending
    pending.then(result => {
      if (!worker.dirty || worker.controller.signal.aborted) return
      const status = result?.status
      if (status === 'conflict' && !worker.resolved) return
      if (status === 'offline' && !worker.reconnected) return
      worker.dirty = false
      worker.reconnected = false
      worker.resolved = false
      schedule(worker)
    }, () => {})
    return
  }
  flush(worker).catch(error => {
    if (!worker.controller.signal.aborted) console.warn('[appshell] sync', error.code)
  })
}

async function stop(worker) {
  if (!worker) return
  worker.dirty = false
  worker.reconnected = false
  worker.resolved = false
  worker.controller.abort()
  worker.owner.signal.removeEventListener('abort', worker.dispose)
  if (worker.owner.worker === worker) delete worker.owner.worker
  await Promise.all(worker.stops.splice(0).map(remove => remove()))
}

export const sync = Object.freeze({
  async start({ send, pull, auto = true } = {}) {
    if (typeof send !== 'function' || typeof auto !== 'boolean' || (pull !== undefined && typeof pull !== 'function')) throw invalid()
    const owner = await account()
    if (owner.worker) throw new ShellError('BUSY', '同步服务已启动')
    const worker = { owner, send, pull, auto, stops: [], controller: new AbortController(), dirty: false, reconnected: false, resolved: false }
    worker.dispose = () => { void stop(worker).catch(() => {}) }
    owner.worker = worker
    owner.signal.addEventListener('abort', worker.dispose, { once: true })
    try {
      active(worker)
      if (auto) {
        worker.stops.push(await onNetwork('reconnect', () => schedule(worker, 'reconnect')))
        active(worker)
        if (globalThis.window?.document?.addEventListener || hasMethod('ShellRuntime', 'addListener')) {
          worker.stops.push(await onApp('resume', () => schedule(worker, 'resume')))
          active(worker)
        }
        schedule(worker, 'start')
      }
    } catch (error) { await stop(worker); throw error }
  },
  async stop() { await stop(activeOwner()?.worker) },
  async list() { return records(await account(), 'sync') },
  async snapshot() { return snapshot(await account()) },
  async enqueue(input) {
    if (!identifier(input?.id) || !identifier(input.kind)) throw invalid()
    const item = { id: input.id, kind: input.kind, payload: copyPayload(input.payload),
      createdAt: Date.now(), state: 'pending', attempts: 0 }
    const owner = await account()
    await records(owner, 'sync', rows => {
      if (rows.some(row => row.id === item.id)) throw new ShellError('ALREADY_EXISTS', '操作已入队')
      return [...rows, item]
    })
    schedule(owner.worker, 'enqueue')
    return item
  },
  async flush() { return flush((await account()).worker) },
  async resolve(input) {
    if (!identifier(input?.id) || !['retry', 'discard'].includes(input.action)) throw invalid()
    const owner = await account()
    await records(owner, 'sync', rows => {
      if (rows[0]?.id !== input.id || rows[0].state !== 'conflict') throw new ShellError('INVALID_STATE', '没有对应的冲突')
      if (input.action === 'discard') return rows.slice(1)
      rows[0].state = 'pending'
      return rows
    })
    schedule(owner.worker, 'resolve')
  },
  async on(event, listener) {
    const owner = await account()
    if (event === 'snapshot') return subscribe(owner.snapshot, 'change', listener)
    return subscribe(owner.sync, event, listener)
  },
})
