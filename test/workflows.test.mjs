import test from 'node:test'
import assert from 'node:assert/strict'
import { shell } from '../web/index.js'

async function host(t, { plugins = {}, store = new Map(), environment = 'test', fetch } = {}) {
  const w = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    navigator: { onLine: true }, fetch, crypto: globalThis.crypto,
    localStorage: { get length() { return store.size }, key: i => [...store.keys()][i],
      getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    Capacitor: { getPlatform: () => 'android', Plugins: { ...plugins, ShellRuntime: { getInfo: () => ({
      environment, bridgeVersion: 1, plugins: Object.keys(plugins).map(name => ({ name, methods: Object.keys(plugins[name]) })),
    }) } } },
  })
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  await shell.ready()
  return w
}

test('dialogs require native support, validate choice bounds and preserve a dismissal', async t => {
  await host(t)
  assert.equal(shell.supports('dialogs'), false)
  assert.equal(shell.supports('payments.scan'), false)
  let index = null
  await host(t, { plugins: { ShellDialogs: { choose: () => ({ index }), alert: () => ({ confirmed: true }) } } })
  assert.equal(shell.supports('dialogs.choose'), true)
  const data = { title: 'Color', choices: ['red', 'blue'] }
  assert.deepEqual(await shell.call('dialogs.choose', data), { index: null })
  index = 2
  await assert.rejects(shell.dialogs.choose(data), { code: 'INVALID_RESULT' })
  await assert.rejects(shell.dialogs.choose({ ...data, choices: [''] }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.dialogs.alert({ title: ' ' }), { code: 'INVALID_ARGUMENT' })
})

function checkout() {
  const order = { id: 'bill-11', merchant: 'Demo', currency: 'CNY', amountMinor: 109, expiresAt: Date.now() + 60000 }
  const events = []
  const adapter = {
    resolve: ({ code }) => { events.push(code); return { ...order, extra: code } },
    authorize: ({ order }) => { events.push(order.id); return { status: 'success' } },
    query: ({ id }) => { events.push('query-' + id); return { ...order, status: 'pending' } },
  }
  return { order, events, adapter }
}

test('QR checkout discloses the verified order before consent and ignores provider success as proof', async t => {
  const { order, events, adapter } = checkout()
  let consent = false
  const prompts = []
  const plugins = { ShellScanner: { scan: () => ({ format: 'QR_CODE', text: 'opaque' }) },
    ShellDialogs: { confirm(data) { prompts.push(data); return { confirmed: consent } } } }
  await host(t, { plugins })
  shell.payments.configure(adapter)
  assert.equal(shell.supports('payments.scan'), true)
  const result = await shell.payments.scan()
  assert.deepEqual(result, order)
  assert.ok(Object.isFrozen(result))
  await assert.rejects(shell.payments.pay({ id: 'wrong' }), { code: 'INVALID_STATE' })
  const args = { id: order.id }
  assert.equal((await shell.payments.pay(args)).status, 'cancelled')
  assert.deepEqual(events, ['opaque'])
  assert.match(prompts[0].message, /Demo[\s\S]*CNY 1\.09[\s\S]*bill-11/)
  consent = true
  const start = shell.payments.pay(args)
  await assert.rejects(shell.payments.pay(args), { code: 'BUSY' })
  assert.equal((await start).status, 'pending')
  assert.deepEqual(events, ['opaque', order.id, 'query-' + order.id])
  await assert.rejects(shell.payments.pay(args), { code: 'INVALID_STATE' })
  plugins.ShellScanner.scan = () => ({ format: 'EAN_8', text: '123' })
  await assert.rejects(shell.payments.scan(), { code: 'INVALID_RESULT' })
})

test('expired, mismatched and uncertain payments never return paid or retry authorization', async t => {
  const { order, adapter } = checkout()
  let calls = 0
  adapter.authorize = () => { calls++; throw Error('lost callback') }
  adapter.query = () => ({ ...order, status: 'paid', amountMinor: 110 })
  await host(t, { plugins: { ShellDialogs: { confirm: () => ({ confirmed: true }) } } })
  shell.payments.configure(adapter)
  const data = { code: 'opaque' }
  order.expiresAt = 1
  await assert.rejects(shell.payments.prepare(data), { code: 'EXPIRED' })
  order.expiresAt = Date.now() + 20000
  await shell.payments.prepare(data)
  await assert.rejects(shell.payments.pay(order), { code: 'INVALID_RESULT' })
  await assert.rejects(shell.payments.pay(order), { code: 'INVALID_STATE' })
  assert.equal(calls, 1)
  shell.payments.configure({ ...adapter, query: () => { throw Error('offline') } })
  await shell.payments.prepare(data)
  assert.equal((await shell.payments.pay(order)).status, 'pending')
  shell.payments.configure({ ...adapter, query: () => ({ ...order, status: 'paid' }) })
  assert.equal((await shell.payments.query(order)).status, 'paid')
  assert.equal(calls, 2)
})

const url = 'https://upload.invalid/objects/42?token=temporary'
const packet = size => new Blob([new Uint8Array(size).fill(11)])
const reply = (offset, size, status = 204) => new Response(null, { status, headers: {
  'Tus-Resumable': '1.0.0', 'Upload-Offset': String(offset), 'Upload-Length': String(size),
} })

test('tus pauses at an acknowledged boundary and resumes after restart, verifying file and session', async t => {
  const store = new Map()
  const id = 'report'
  const file = packet(3 * 1024 * 1024)
  let offset = 0
  const methods = []
  async function fetch(address, options) {
    assert.ok(String(address).startsWith('https://upload.invalid/objects/42?token='))
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    const headers = new Headers(options.headers)
    assert.equal(headers.get('Tus-Resumable'), '1.0.0')
    methods.push(options.method)
    if (options.method === 'PATCH') {
      assert.equal(headers.get('Content-Type'), 'application/offset+octet-stream')
      assert.equal(headers.get('Upload-Offset'), String(offset))
      offset += options.body.size
    }
    return reply(offset, file.size)
  }
  await host(t, { store, fetch })
  const options = { id, file, url }
  const uploading = shell.uploads.upload({ ...options, onProgress(p) {
    if (p.offset > 0) shell.uploads.pause({ id })
  } })
  await assert.rejects(shell.uploads.upload(options), { code: 'BUSY' })
  await assert.rejects(uploading, { code: 'PAUSED' })
  assert.equal(offset, 2 * 1024 * 1024)
  assert.equal((await shell.uploads.get({ id })).state, 'paused')
  assert.ok(!JSON.stringify([...store]).includes('temporary'))
  assert.ok(JSON.stringify([...store]).length < 1000)
  await host(t, { store, fetch, environment: 'prod' })
  assert.deepEqual(await shell.uploads.list(), [])
  await host(t, { store, fetch })
  const changed = new Blob([file.slice(0, -1), 'a'])
  await assert.rejects(shell.uploads.resume({ ...options, file: changed }), { code: 'UPLOAD_MISMATCH' })
  await assert.rejects(shell.uploads.resume({ ...options, url: url.replace('/42', '/43') }), { code: 'UPLOAD_MISMATCH' })
  const final = await shell.call('uploads.resume', { ...options, url: url.replace('temporary', 'renewed') })
  assert.deepEqual(final, { id, offset: file.size, size: file.size, state: 'complete' })
  assert.deepEqual(await shell.uploads.list(), [final])
  assert.deepEqual(methods, ['HEAD', 'PATCH', 'HEAD', 'PATCH'])
  await shell.uploads.remove({ id })
  assert.equal(await shell.uploads.get({ id }), null)
})

test('tus rechecks the server after a lost PATCH response and rejects invalid acknowledgements', async t => {
  const options = { id: 'lost', url, file: packet(24) }
  let offset = 0
  const starts = []
  const w = await host(t, { fetch: async (_, { method, headers }) => {
    if (method === 'HEAD') return reply(offset, 24, 200)
    starts.push(new Headers(headers).get('upload-offset'))
    if (!offset) { offset = 9; throw Error('disconnected') }
    return reply(24, 24)
  } })
  await assert.rejects(shell.uploads.upload(options), { code: 'NETWORK_ERROR' })
  assert.equal((await shell.uploads.resume(options)).offset, 24)
  assert.deepEqual(starts, ['0', '9'])
  await assert.rejects(shell.uploads.upload({ ...options, url: 'http://example.org' }), { code: 'INVALID_ARGUMENT' })
  for (const fetch of [() => reply(2, 24), () => reply(0, 25), () => reply('0x0', 24),
    () => reply(0, 24, 409), (_, { method }) => reply(method === 'HEAD' ? 0 : 6, 24)]) {
    w.fetch = fetch
    await assert.rejects(shell.uploads.upload({ ...options, id: 'bad' }), { code: 'UPLOAD_MISMATCH' })
    await shell.uploads.remove({ id: 'bad' })
  }
})

const tick = () => new Promise(resolve => setImmediate(resolve))
test('foreground scheduler respects offline, resume, abort, rejection and non-overlap', async t => {
  const w = await host(t)
  w.navigator.onLine = false
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = []
  let release, signal
  const task = { id: 'refresh', intervalMs: 2000, onlineOnly: true, run: context => {
    events.push(context.reason)
    signal = context.signal
    if (events.length === 1) return new Promise(resolve => { release = resolve })
    if (events.length === 2) throw Error('refresh failed')
  } }
  await shell.tasks.schedule(task)
  await assert.rejects(shell.tasks.schedule(task), { code: 'BUSY' })
  assert.deepEqual(events, [])
  w.navigator.onLine = true
  w.dispatchEvent(new Event('online'))
  await tick()
  t.mock.timers.tick(6000)
  assert.deepEqual(events, ['reconnect'])
  const visibility = state => {
    w.document.visibilityState = state
    w.document.dispatchEvent(new Event('visibilitychange'))
  }
  visibility('hidden')
  assert.ok(signal.aborted)
  visibility('visible')
  await tick()
  assert.equal(events.length, 1)
  release()
  await tick()
  assert.deepEqual(events, ['reconnect', 'resume'])
  assert.equal((await shell.tasks.list())[0].state, 'failed')
  t.mock.timers.tick(2000)
  await tick()
  assert.deepEqual(events, ['reconnect', 'resume', 'interval'])
  await shell.tasks.cancel({ id: task.id })
  visibility('hidden')
  visibility('visible')
  t.mock.timers.tick(6000)
  await tick()
  assert.deepEqual(await shell.tasks.list(), [])
  assert.equal(events.length, 3)
})

test('WeChat checkout checks signed order identity and sends only native fields after confirmation', async t => {
  const { order, adapter, events } = checkout()
  const signed = { appid: 'demo', partnerid: 'tenant', prepayid: 'session', noncestr: 'nonce',
    package: 'Sign=WXPay', timestamp: '1760000000', sign: 'mock' }
  let amountMinor = 1
  const sent = []
  const plugins = { ShellDialogs: { confirm: () => { events.push('confirm'); return { confirmed: true } } },
    WechatPay: { isAvailable: () => ({ available: true }), pay: data => { sent.push(data); return { status: 'success' } } } }
  await host(t, { plugins })
  assert.ok(shell.supports('payments.configureWechat'))
  shell.payments.configureWechat({ resolve: adapter.resolve, query: adapter.query,
    prepay: ({ id }) => {
      events.push('prepay-' + id)
      return { id, currency: 'CNY', amountMinor, request: { ...signed, extra: 'ignored' } }
    } })
  await shell.payments.prepare({ code: 'demo' })
  await assert.rejects(shell.payments.pay(order), { code: 'INVALID_RESULT' })
  assert.deepEqual(sent, [])
  amountMinor = order.amountMinor
  await shell.payments.prepare({ code: 'demo' })
  assert.equal((await shell.payments.pay(order)).status, 'pending')
  assert.deepEqual(sent, [signed])
  assert.deepEqual(events.slice(-4), ['demo', 'confirm', 'prepay-' + order.id, 'query-' + order.id])
})

test('cancelling a pending confirmation via shell.call prevents late authorization', async t => {
  const { order, adapter, events } = checkout()
  let accept
  await host(t, { plugins: { ShellDialogs: { confirm: () => new Promise(resolve => { accept = resolve }) } } })
  shell.payments.configure(adapter)
  await shell.payments.prepare({ code: 'opaque' })
  const controller = new AbortController()
  const pending = shell.call('payments.pay', order, { signal: controller.signal })
  await tick()
  controller.abort()
  await assert.rejects(pending, { code: 'CANCELLED' })
  accept({ confirmed: true })
  await tick()
  assert.deepEqual(events, ['opaque'])
})

test('upload abort interrupts a hanging request and releases the ID for later recovery', async t => {
  const options = { id: 'photo', url, file: packet(72) }
  let abort
  const started = new Promise(resolve => { abort = resolve })
  await host(t, { fetch: (_, { method, signal }) => {
    if (method === 'HEAD') return reply(0, 72)
    abort()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  } })
  const controller = new AbortController()
  const pending = shell.uploads.upload(options, { signal: controller.signal })
  await started
  await assert.rejects(shell.uploads.remove(options), { code: 'BUSY' })
  controller.abort()
  await assert.rejects(pending, { code: 'CANCELLED' })
  assert.equal((await shell.uploads.get(options)).state, 'paused')
  await shell.uploads.remove(options)
})
