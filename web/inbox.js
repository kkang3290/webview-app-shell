import { hasMethod, listenAll, ShellError } from './bridge.js'
import { account, identifier, invalid, subscribe } from './auth.js'
import { records } from './account-store.js'

function write(owner, input, opened = false) {
  const { id, title, body = '', createdAt } = input ?? {}
  if (!identifier(id) || typeof title !== 'string' || typeof body !== 'string' || !(title || body) ||
      (createdAt !== undefined && (!Number.isSafeInteger(createdAt) || createdAt < 0))) throw invalid()
  return records(owner, 'inbox', rows => {
    const previous = rows.find(row => row.id === id)
    const item = { id, title, body, createdAt: createdAt ?? previous?.createdAt ?? Date.now(),
      readAt: previous?.readAt ?? (opened ? Date.now() : null) }
    return [item, ...rows.filter(row => row.id !== id)].sort((a, b) => b.createdAt - a.createdAt)
  })
}

async function receive(owner, event) {
  const note = event?.notification
  if (note?.data?.accountId !== owner.user.id) return false
  await write(owner, { id: note.id, title: note.title, body: note.body }, event.opened === true)
  return true
}

function change(owner, id, update) {
  if (!identifier(id)) throw invalid()
  return records(owner, 'inbox', rows => {
    const index = rows.findIndex(row => row.id === id)
    if (index < 0) throw new ShellError('NOT_FOUND', '消息不存在')
    if (update) rows[index] = update(rows[index])
    else rows.splice(index, 1)
    return rows
  })
}

const read = item => item.readAt === null ? { ...item, readAt: Date.now() } : item
export const inbox = Object.freeze({
  async list({ unreadOnly = false } = {}) {
    const rows = await records(await account(), 'inbox')
    return unreadOnly ? rows.filter(item => item.readAt === null) : rows
  },
  async add(input) { await write(await account(), input) },
  async markRead(input) { await change(await account(), input?.id, read) },
  async remove(input) { await change(await account(), input?.id) },
  async markAllRead() { await records(await account(), 'inbox', rows => rows.map(read)) },
  async clear() { await records(await account(), 'inbox', () => []) },
  async receive(input) { return receive(await account(), input) },
  async watchPush() {
    const owner = await account()
    if (!hasMethod('Push', 'addListener')) throw new ShellError('UNSUPPORTED', '推送不可用')
    const forward = opened => notification => {
      receive(owner, { notification, opened }).catch(error => {
        if (!owner.signal.aborted) console.warn('[appshell] inbox', error.code)
      })
    }
    const remove = await listenAll('Push', { received: forward(false), message: forward(false), opened: forward(true) })
    let stopped = false
    const onAbort = () => { void stop().catch(() => {}) }
    const stop = async () => {
      if (stopped) return
      stopped = true
      owner.signal.removeEventListener('abort', onAbort)
      await remove()
    }
    if (owner.signal.aborted) await stop()
    else owner.signal.addEventListener('abort', onAbort, { once: true })
    return stop
  },
  async on(event, listener) { return subscribe((await account()).inbox, event, listener) },
})
