import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { shell } from '../web/index.js'

const user = { id: 'a', displayName: 'Alice', scopes: ['notes.read'] }
const message = { id: 'one', title: 'Ready', body: 'Uploaded', createdAt: 1234 }
const edit = { id: 'edit1', kind: 'note.update', payload: { title: 'one' } }
async function host(t, { data = new Map(), environment = 'test', push } = {}) {
  const w = new EventTarget()
  w.document = new EventTarget()
  w.navigator = { onLine: true }
  w.localStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  }
  w.Capacitor = { getPlatform: () => 'ios', Plugins: {
    ShellRuntime: { getInfo: () => ({ bridgeVersion: 1, appId: 'example', environment }) },
    ...(push && { Push: push }),
  } }
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  await shell.ready()
  return { w, data }
}
const setup = async (who = user) => {
  assert.ok(shell.auth, 'auth namespace')
  return shell.auth.configure({ signIn: () => who, restore: () => who })
}
async function until(check) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await new Promise(done => setTimeout(done, 5))
  }
  assert.fail('expected transition')
}

test('auth restores only public identity, checks scopes, emits changes and never persists provider data', async t => {
  const { data } = await host(t)
  assert.ok(shell.supports('auth.signIn'))
  await assert.rejects(shell.auth.current(), { code: 'NOT_CONFIGURED' })
  let signedOut = 0
  const values = []
  await shell.auth.configure({
    restore: async () => null,
    signIn: ({ method }) => {
      assert.equal(method, 'company')
      return { ...user, privateState: 'private' }
    },
    signOut: () => { signedOut++ },
  })
  const stop = await shell.on('auth', 'change', value => values.push(value?.id ?? null))
  assert.equal(await shell.auth.current(), null)
  await assert.rejects(shell.auth.require(), { code: 'AUTH_REQUIRED' })
  const profile = await shell.call('auth.signIn', { method: 'company' })
  assert.equal(profile.id, 'a')
  assert.equal(profile.privateState, undefined)
  assert.equal((await shell.auth.require({ scopes: ['notes.read'] })).id, user.id)
  await assert.rejects(shell.auth.require({ scopes: ['notes.write'] }), { code: 'FORBIDDEN' })
  await shell.auth.signOut()
  await stop()
  assert.deepEqual(values, ['a', null])
  assert.equal(signedOut, 1)
  assert.equal(data.size, 0)
})

test('concurrent refresh is shared and a late provider response cannot reopen a signed-out account', async t => {
  await host(t)
  assert.ok(shell.auth)
  let count = 0
  const late = Promise.withResolvers()
  let signal
  await shell.auth.configure({ signIn: () => user, refresh: async ctx => {
    signal = ctx.signal
    count++
    return late.promise
  } })
  await shell.auth.signIn()
  const results = Promise.allSettled([shell.auth.refresh(), shell.auth.refresh()])
  await until(() => count > 0)
  assert.equal(count, 1)
  await shell.auth.signOut()
  assert.ok(signal.aborted)
  late.resolve(user)
  assert.ok((await results).every(value => value.reason?.code === 'CANCELLED'))
  assert.equal(await shell.auth.current(), null)
})

test('expired profiles need renewal, invalid refresh identity and malformed scopes are rejected', async t => {
  await host(t)
  assert.ok(shell.auth)
  let result = user
  await shell.auth.configure({ restore: () => ({ ...user, expiresAt: 1 }), signIn: () => user, refresh: () => result })
  assert.equal(await shell.auth.current(), null)
  assert.equal((await shell.auth.require()).id, user.id)
  result = { ...user, id: 'other' }
  await assert.rejects(shell.auth.refresh(), { code: 'INVALID_RESULT' })
  await assert.rejects(shell.auth.require({ scopes: 'write' }), { code: 'INVALID_ARGUMENT' })
  await shell.auth.signOut()
  await assert.rejects(setup({ id: '', scopes: [] }), { code: 'INVALID_RESULT' })
})

test('inbox serializes concurrent writes, preserves reads, isolates environments and accounts across restart', async t => {
  const { data } = await host(t)
  assert.ok(shell.inbox)
  await setup()
  const changes = []
  const stop = await shell.inbox.on('change', info => changes.push(info.unread))
  await Promise.all([shell.inbox.add(message), shell.call('inbox.add', { ...message, id: 'two', createdAt: 2345 })])
  assert.deepEqual((await shell.inbox.list()).map(m => m.id), ['two','one'])
  await shell.inbox.markRead({ id: 'two' })
  await shell.inbox.add({ ...message, id: 'two', title: 'Updated' })
  assert.deepEqual((await shell.inbox.list({ unreadOnly: true })).map(m => m.id), ['one'])
  assert.equal(changes.at(-1), 1)
  await stop()
  await shell.auth.signOut()
  await assert.rejects(shell.inbox.list(), { code: 'AUTH_REQUIRED' })
  await setup({ ...user, id: 'b' })
  assert.deepEqual(await shell.inbox.list(), [])
  await host(t, { data, environment: 'prod' })
  await setup()
  assert.deepEqual(await shell.inbox.list(), [])
  await host(t, { data })
  await setup()
  assert.equal((await shell.inbox.list()).length, 2)
  await shell.inbox.markAllRead()
  assert.equal((await shell.inbox.list({ unreadOnly: true })).length, 0)
  await shell.inbox.remove({ id: 'one' })
  assert.equal((await shell.inbox.list()).length, 1)
  await shell.inbox.clear()
  assert.deepEqual(await shell.inbox.list(), [])
})

test('push opt-in checks intended recipient and drops unrelated fields, opened notifications become read', async t => {
  const listeners = new Map()
  const { data } = await host(t, { push: { addListener(event, fn) {
    listeners.set(event, fn)
    return { remove: async () => listeners.delete(event) }
  } } })
  assert.ok(shell.inbox)
  await setup()
  const stop = await shell.inbox.watchPush()
  const event = { ...message, data: { accountId: 'a', internal: 'omit-this' } }
  listeners.get('received')({ ...message, data: { accountId: 'b' } })
  listeners.get('message')({ ...message, id: 'other', data: {} })
  listeners.get('received')(event)
  await until(async () => (await shell.inbox.list()).length === 1)
  assert.equal((await shell.inbox.list())[0].readAt, null)
  await shell.inbox.receive({ notification: event, opened: true })
  assert.ok((await shell.inbox.list())[0].readAt)
  assert.ok(!JSON.stringify([...data]).includes('omit-this'))
  await shell.auth.signOut()
  await until(() => listeners.size === 0)
  await stop()
})

test('offline changes survive reload, drain on reconnect and serialize simultaneous flushes', async t => {
  const { data, w } = await host(t)
  assert.ok(shell.sync)
  await setup()
  w.navigator.onLine = false
  const sent = []
  const send = async item => { sent.push(item.id); return { status: 'accepted' } }
  await shell.sync.start({ send })
  await shell.sync.enqueue(edit)
  await shell.sync.enqueue({ ...edit, id: 'edit2' })
  assert.equal((await shell.sync.flush()).status, 'offline')
  await assert.rejects(shell.sync.enqueue(edit), { code: 'ALREADY_EXISTS' })
  assert.deepEqual(sent, [])
  await shell.sync.stop()
  const next = await host(t, { data })
  next.w.navigator.onLine = false
  await setup()
  await shell.sync.start({ send })
  assert.equal((await shell.sync.list()).length, 2)
  next.w.navigator.onLine = true
  next.w.dispatchEvent(new Event('online'))
  await until(() => sent.length === 2)
  await Promise.all([shell.sync.flush(), shell.sync.flush()])
  assert.deepEqual(sent, ['edit1', 'edit2'])
  assert.deepEqual(await shell.sync.list(), [])
  await shell.sync.stop()
})

test('sync preserves order across retries and conflicts, accepts explicit resolution and never stores error details', async t => {
  const { data } = await host(t)
  assert.ok(shell.sync)
  await setup()
  const sent = []
  const events = []
  const stop = await shell.on('sync', 'change', value => events.push(value.pending))
  await shell.sync.start({ auto: false, send: async item => {
    sent.push(item.id)
    if (sent.length === 1) throw new Error('sensitive details')
    return { status: sent.length === 2 ? 'conflict' : 'accepted' }
  } })
  await shell.sync.enqueue(edit)
  await shell.sync.enqueue({ ...edit, id: 'edit2' })
  const [a,b] = await Promise.all([shell.sync.flush(), shell.sync.flush()])
  assert.equal(a.status, 'retry')
  assert.deepEqual(a,b)
  assert.equal((await shell.sync.list())[0].attempts, 1)
  assert.ok(!JSON.stringify([...data]).includes('sensitive details'))
  assert.equal((await shell.sync.flush()).status, 'conflict')
  assert.equal((await shell.sync.flush()).status, 'conflict')
  assert.deepEqual(sent, ['edit1','edit1'])
  await shell.sync.resolve({ id: edit.id, action: 'discard' })
  assert.equal((await shell.sync.flush()).status, 'idle')
  assert.deepEqual(sent, ['edit1','edit1','edit2'])
  assert.equal(events.at(-1), 0)
  await stop()
  await shell.sync.stop()
})

test('an interrupted sync cannot acknowledge another account or erase an outstanding change', async t => {
  await host(t)
  assert.ok(shell.sync)
  await setup()
  const delayed = Promise.withResolvers()
  let signal
  await shell.sync.start({ auto: false, send: async (_, ctx) => { signal = ctx.signal; return delayed.promise } })
  await shell.sync.enqueue(edit)
  const run = shell.sync.flush()
  await until(() => signal)
  await shell.auth.signOut()
  assert.ok(signal.aborted)
  await setup({ ...user, id: 'b' })
  await shell.sync.enqueue(edit)
  delayed.resolve({ status: 'accepted' })
  await assert.rejects(run, { code: 'CANCELLED' })
  assert.equal((await shell.sync.list()).length, 1)
  await shell.auth.signOut()
  await setup()
  assert.equal((await shell.sync.list()).length, 1)
})

test('sync rejects non-JSON and oversized payloads, exposes no live references and retries a resolved conflict', async t => {
  await host(t)
  assert.ok(shell.sync)
  await setup()
  const cycle = {}
  cycle.parent = cycle
  for (const payload of [cycle, undefined, { bad: BigInt(1) }, { omitted: undefined }, { n: NaN }]) {
    await assert.rejects(shell.sync.enqueue({ ...edit, payload }), { code: 'INVALID_ARGUMENT' })
  }
  await assert.rejects(shell.sync.enqueue({ ...edit, payload: 'x'.repeat(300000) }), { code: 'TOO_LARGE' })
  await shell.sync.start({ auto: false, send: async item => {
    assert.equal(item.payload.title,'one')
    item.payload.title = 'changed'
    return { status: item.attempts ? 'accepted' : 'conflict' }
  } })
  await shell.sync.enqueue(edit)
  await shell.sync.flush()
  assert.equal((await shell.sync.list())[0].payload.title, 'one')
  await shell.sync.resolve({ id: edit.id, action: 'retry' })
  assert.equal((await shell.sync.flush()).status, 'idle')
  await shell.sync.stop()
})

test('incremental pull persists cursor and rows atomically, including deletions, and survives offline restart', async t => {
  const { data } = await host(t)
  await setup()
  assert.equal(typeof shell.sync.snapshot, 'function')
  const cursors = []
  const seen = []
  const stop = await shell.sync.on('snapshot', snapshot => seen.push(snapshot.cursor))
  const send = async () => ({ status: 'accepted' })
  const pull = async ({ cursor, user }) => {
    cursors.push(cursor)
    assert.equal(user.id, 'a')
    if (cursor === null) return { cursor: 'c1', changes: [{ id: 'n1', value: 1 }, { id: 'n2', value: 2 }] }
    if (cursors.length === 2) throw new Error('temporary failure')
    return { cursor: 'c2', changes: [{ id: 'n1', deleted: true }, { id: 'n2', value: 3 }] }
  }
  await shell.sync.start({ auto: false, send, pull })
  assert.equal((await shell.sync.flush()).status, 'idle')
  assert.equal((await shell.sync.flush()).status, 'retry')
  assert.equal((await shell.sync.snapshot()).cursor, 'c1')
  assert.deepEqual(seen, ['c1'])
  await stop()
  await shell.sync.stop()
  const { w } = await host(t, { data })
  await setup()
  w.navigator.onLine = false
  await shell.sync.start({ auto: false, send, pull })
  assert.equal((await shell.sync.flush()).status, 'offline')
  assert.equal((await shell.sync.snapshot()).items.length, 2)
  w.navigator.onLine = true
  await shell.sync.flush()
  assert.deepEqual(await shell.sync.snapshot(), { cursor: 'c2', items: [{ id: 'n2', value: 3 }] })
  assert.deepEqual(cursors, [null, 'c1', 'c1'])
  await shell.auth.signOut()
  await setup({ ...user, id: 'other' })
  assert.deepEqual(await shell.sync.snapshot(), { cursor: null, items: [] })
})

test('pull never advances its cursor on invalid data, failed local commit, conflict or logout', async t => {
  const { w } = await host(t)
  await setup()
  assert.equal(typeof shell.sync.snapshot, 'function')
  let next = { cursor: 'c1', changes: [{ id: 'bad' }] }
  let calls = 0
  await shell.sync.start({ auto: false, send: () => ({ status: 'conflict' }), pull: () => { calls++; return next } })
  await assert.rejects(shell.sync.flush(), { code: 'INVALID_RESULT' })
  assert.equal((await shell.sync.snapshot()).cursor, null)
  next = { cursor: 'c1', changes: [{ id: 'a', value: 2 }] }
  const write = w.localStorage.setItem
  w.localStorage.setItem = () => { throw new Error('disk full') }
  await assert.rejects(shell.sync.flush(), /disk full/)
  w.localStorage.setItem = write
  assert.equal((await shell.sync.snapshot()).cursor, null)
  await shell.sync.enqueue(edit)
  assert.equal((await shell.sync.flush()).status, 'conflict')
  assert.equal(calls, 2)
  await shell.sync.resolve({ id: edit.id, action: 'discard' })
  const pending = Promise.withResolvers()
  next = pending.promise
  const run = assert.rejects(shell.sync.flush(), { code: 'CANCELLED' })
  await until(() => calls === 3)
  await shell.auth.signOut()
  pending.resolve({ cursor: 'late', changes: [] })
  await run
  await setup()
  assert.equal((await shell.sync.snapshot()).cursor, null)
})

test('an auto worker sends edits queued during an active pull and stop detaches future retries', async t => {
  const { w } = await host(t)
  await setup()
  assert.equal(typeof shell.sync.snapshot, 'function')
  const first = Promise.withResolvers()
  let pulls = 0
  let sends = 0
  await shell.sync.start({
    send: () => { sends++; return { status: 'accepted' } },
    pull: () => ++pulls === 1 ? first.promise : { cursor: 'after', changes: [] },
  })
  await until(() => pulls === 1)
  await shell.sync.enqueue(edit)
  first.resolve({ cursor: 'start', changes: [] })
  await until(async () => (await shell.sync.snapshot()).cursor === 'after')
  await shell.sync.stop()
  await shell.sync.enqueue(edit)
  w.navigator.onLine = false
  w.dispatchEvent(new Event('offline'))
  w.navigator.onLine = true
  w.dispatchEvent(new Event('online'))
  await new Promise(done => setTimeout(done, 20))
  assert.equal(sends, 1)
  assert.equal(pulls, 2)
})

test('queue rejects values that would silently lose content during JSON encoding', async t => {
  await host(t)
  await setup()
  for (const payload of [new Map([['a',1]]), new Blob(['lost']), { date: new Date() }]) {
    await assert.rejects(shell.sync.enqueue({ ...edit, payload }), { code: 'INVALID_ARGUMENT' })
  }
  assert.deepEqual(await shell.sync.list(), [])
})

test('a lost HTTP acknowledgement replays the same ID after restart and the server applies the edit once', async t => {
  const notes = new Map()
  const attempts = []
  const server = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.method === 'POST') {
      let data = ''
      for await (const chunk of req) data += chunk
      const item = JSON.parse(data)
      attempts.push(item.id)
      if (!notes.has(item.id)) notes.set(item.id, item.payload)
      if (attempts.length === 1) return req.socket.destroy()
      return res.end(JSON.stringify({ status: 'accepted' }))
    }
    const changes = [...notes].map(([id, value]) => ({ id, value }))
    res.end(JSON.stringify({ cursor: 'v1', changes }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const endpoint = 'http://127.0.0.1:' + server.address().port
  async function start(data) {
    await host(t, { data })
    await setup()
    await shell.sync.start({
      auto: false,
      send: async (item, { signal }) => (await fetch(endpoint, { method: 'POST', body: JSON.stringify(item), signal })).json(),
      pull: async ({ signal }) => (await fetch(endpoint, { signal })).json(),
    })
  }
  const data = new Map()
  await start(data)
  await shell.sync.enqueue(edit)
  assert.equal((await shell.sync.flush()).status, 'retry')
  await shell.auth.signOut()
  await start(data)
  assert.equal((await shell.sync.flush()).status, 'idle')
  assert.deepEqual(attempts, [edit.id, edit.id])
  assert.deepEqual((await shell.sync.snapshot()).items, [{ id: edit.id, value: edit.payload }])
})
