import test from 'node:test'
import assert from 'node:assert/strict'
import * as sdk from '../web/index.js'

function environment(t, plugins, desktop = false) {
  const w = new EventTarget()
  w.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  w.navigator = { onLine: true, language: 'zh-CN' }
  if (desktop) w.appshell = { platform: 'desktop', plugins }
  else if (plugins) w.Capacitor = { getPlatform: () => 'android', Plugins: plugins }
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  return w
}

function events() {
  const listeners = new EventTarget()
  return {
    async addListener(name, callback) {
      const handler = event => callback(event.detail)
      listeners.addEventListener(name, handler)
      return { remove: async () => listeners.removeEventListener(name, handler) }
    },
    emit(name, detail) { listeners.dispatchEvent(new CustomEvent(name, { detail })) },
  }
}

const { shell } = sdk
test('non-shell imports preserve probes and make unavailable operations reject with a stable code', async () => {
  assert.equal(sdk.shellPlatform(), 'web')
  assert.deepEqual(await sdk.listNativeRecordings(), [])
  assert.equal(sdk.shellPermissions(), undefined)
  for (const fn of [sdk.getPushToken, sdk.listBackgroundUploads, sdk.screenCaptureState,
    sdk.listNativeInputs, sdk.waitForBackgroundUpload, sdk.unregisterPush]) {
    await assert.rejects(fn(), { code: 'UNSUPPORTED' })
  }
  assert.equal((await shell.ready()).platform, 'web')
  assert.equal(shell.supports('camera.takePhoto'), false)
  assert.equal(shell.supports('storage.get'), false)
})

test('capabilities describe actual methods and normalize runtime identities', async t => {
  environment(t, {
    ShellRuntime: { getInfo: async () => ({
      bridgeVersion: 1, appId: 'com.test', name: 'Test', version: '1.0.1', build: 7,
      environment: 'test', plugins: [{ name: 'Echo', version: '1.0.0', methods: ['echo'] }],
    }) },
    Echo: { echo: async ({ text }) => ({ text }), privateMethod: () => 42 },
    ScreenCapture: { capabilities: () => ({}), listSources: async () => ({ sources: [] }) },
    StatusBarTheme: { setTheme: async ({ color }) => color },
  })
  const info = await shell.ready()
  assert.equal(info.platform, 'android')
  assert.equal(info.appId, 'com.test')
  assert.equal(info.build, 7)
  assert.equal(shell.supports('screenCapture.listSources'), true)
  assert.equal(shell.supports('screenCapture.start'), false)
  assert.equal(shell.supports('Echo.echo'), true)
  assert.equal(shell.supports('Echo.privateMethod'), false)
  assert.deepEqual(await shell.call('Echo.echo', { text: 'hello' }), { text: 'hello' })
  assert.equal(await shell.ui.setTheme({ color: '#123456', darkIcons: false }), '#123456')
  await assert.rejects(shell.call('Echo.constructor'), { code: 'UNSUPPORTED' })
  await assert.rejects(shell.call('Echo.privateMethod'), { code: 'UNSUPPORTED' })
})

test('bridge preserves native error codes, times out and aborts without sending cancelled calls', async t => {
  let calls = 0
  environment(t, { WebBundleUpdater: {
    getInfo() { calls++; return new Promise(() => {}) },
    notifyReady() { throw Object.assign(new Error('denied'), { code: 'DENIED' }) },
  } })
  await assert.rejects(shell.call('hotUpdate.notifyReady'), { name: 'ShellError', code: 'DENIED' })
  await assert.rejects(shell.call('hotUpdate.getInfo', {}, { signal: AbortSignal.abort() }), { code: 'CANCELLED' })
  assert.equal(calls, 0)
  await assert.rejects(shell.call('hotUpdate.getInfo', {}, { timeoutMs: 10 }), { code: 'TIMEOUT' })
  const ctrl = new AbortController()
  const task = shell.call('hotUpdate.getInfo', {}, { signal: ctrl.signal })
  ctrl.abort()
  await assert.rejects(task, { code: 'CANCELLED' })
})

test('lifecycle, network and browser device fallbacks stop notifying after unsubscribe', async t => {
  const w = environment(t)
  const seen = []
  const resume = await shell.app.on('resume', () => seen.push('resume'))
  const pause = await shell.app.on('pause', () => seen.push('pause'))
  const net = await shell.network.on('change', s => seen.push(s.connected))
  assert.equal((await shell.device.getInfo()).language, 'zh-CN')
  assert.equal((await shell.network.getStatus()).connected, true)
  for (const visibilityState of ['hidden', 'hidden', 'visible']) {
    w.document.visibilityState = visibilityState
    w.document.dispatchEvent(new Event('visibilitychange'))
  }
  w.navigator.onLine = false
  w.dispatchEvent(new Event('offline'))
  await Promise.all([resume(), pause(), net()])
  w.document.visibilityState = 'hidden'
  w.document.dispatchEvent(new Event('visibilitychange'))
  w.dispatchEvent(new Event('online'))
  assert.deepEqual(seen, ['pause', 'resume', false])
})

test('launch subscriptions drain cold and warm events once, including a retained push', async t => {
  const queue = [{ source: 'deeplink', url: 'demo://one' }]
  const runtime = { ...events(), takeLaunches: async () => ({ launches: queue.splice(0) }) }
  const notification = { id: 'abc', title: 'title', body: '', data: {} }
  const push = { ...events(), getLaunchNotification: async () => ({ notification }) }
  environment(t, { ShellRuntime: runtime, Push: push })
  const seen = []
  const stop = await shell.app.on('launch', event => seen.push(event.url ?? event.notification.id))
  push.emit('opened', notification)
  queue.push({ source: 'shortcut', url: '/two' })
  runtime.emit('launch')
  runtime.emit('launch')
  await new Promise(resolve => setImmediate(resolve))
  await stop()
  queue.push({ source: 'deeplink', url: 'demo://three' })
  runtime.emit('launch')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(seen, ['demo://one', 'abc', '/two'])
})

test('desktop URL signals drain the queue even when the same URL is opened twice', async t => {
  const urls = ['demo://one']
  const app = { ...events(), takeUrls: async () => ({ urls: urls.splice(0) }),
    getInfo: async () => ({ appId: 'com.test', appName: 'Demo', version: '1.0.0', platform: 'darwin' }) }
  environment(t, { App: app }, true)
  assert.equal((await shell.ready()).platform, 'desktop')
  const seen = []
  const stop = await shell.app.on('launch', event => seen.push(event.url))
  urls.push('demo://one')
  app.emit('url', { url: 'demo://one' })
  await new Promise(resolve => setImmediate(resolve))
  await stop()
  assert.deepEqual(seen, ['demo://one', 'demo://one'])
})

test('storage isolates its keys from other application data and roundtrips JSON', async t => {
  const w = environment(t)
  const values = new Map([['user', 'unrelated']])
  w.localStorage = {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key), key: i => [...values.keys()][i], get length() { return values.size },
  }
  await shell.storage.set('user', { n: 0 })
  assert.deepEqual(await shell.storage.get('user'), { n: 0 })
  await shell.storage.set('b', false)
  assert.deepEqual(await shell.storage.keys(), ['b', 'user'])
  await shell.storage.remove('b')
  assert.equal(await shell.storage.get('b'), null)
  await shell.storage.clear()
  assert.deepEqual([...values], [['user', 'unrelated']])
  await assert.rejects(shell.storage.set('', 0), { code: 'INVALID_ARGUMENT' })
})

test('recorder rejects partial hosts and releases listeners after a failed start', async t => {
  const partial = { readChunks() {} }
  const w = environment(t, { NativeRecorder: partial })
  await assert.rejects(sdk.startNativeRecording({ onChunk() {} }), { code: 'UNSUPPORTED' })
  const active = new Set()
  w.Capacitor.Plugins.NativeRecorder = {
    ...partial, async start() { throw new Error('failed') },
    async addListener(name) {
      if (name === 'state') throw new Error('failed subscription')
      active.add(name)
      return { remove: async () => active.delete(name) }
    },
  }
  await assert.rejects(sdk.startNativeRecording({ onChunk() {}, onState() {} }), { code: 'NATIVE_ERROR' })
  assert.equal(active.size, 0)
})

test('legacy recorder still drains missed chunks, acknowledges them, and detaches on stop', async t => {
  const recorder = {
    ...events(),
    start: async () => ({ sessionId: 'xyz' }),
    readChunks: async () => ({ chunks: [{ seq: 1, sampleRate: 8000, level: 0, data: 'AgA=' }], hasMore: false }),
    stop: async () => ({ sessionId: 'xyz', lastSeq: 1 }),
    ack: async data => { recorder.acked = data },
  }
  environment(t, { NativeRecorder: recorder })
  const samples = []
  const control = await sdk.startNativeRecording({ sampleRate: 8000, chunkMs: 500, onChunk: chunk => samples.push(...chunk.pcm) })
  await control.stop()
  recorder.emit('chunk', { sessionId: 'xyz', seq: 2, data: 'AwA=' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(samples, [2])
  assert.deepEqual(recorder.acked, { sessionId: 'xyz', uptoSeq: 1 })
})

test('bridge rejects incompatible hosts and filters absent methods even on proxy-backed plugins', async t => {
  const w = environment(t, { ShellRuntime: { getInfo: () => ({ bridgeVersion: 3 }) }, Push: new Proxy({}, { get: () => () => {} }) })
  w.Capacitor.PluginHeaders = [{ name: 'Push', methods: [{ name: 'getToken' }] }]
  await assert.rejects(shell.ready(), { code: 'INCOMPATIBLE_BRIDGE' })
  assert.equal(shell.supports('push.register'), false)
  assert.equal(sdk.pushAvailable(), false)
  assert.equal(shell.supports('push.getToken'), true)
})

test('storage dispatch matches typed API and rejects invalid JSON without writing', async t => {
  const values = new Map()
  environment(t, { ShellRuntime: { storage: async ({ action, key, value }) => {
    if (action === 'set') values.set(key, value)
    if (action === 'get') return { value: values.get(key) }
  } } })
  await shell.call('storage.set', { key: 'first', value: 1 })
  assert.equal(await shell.storage.get('first'), 1)
  await assert.rejects(shell.storage.set('first', undefined), { code: 'INVALID_ARGUMENT' })
  assert.equal(await shell.call('storage.get', { key: 'first' }), 1)
})

test('window throws no spurious lifecycle events after native observer is removed', async t => {
  const runtime = { ...events(), getNetwork: async () => ({ connected: true, type: 'wifi' }) }
  environment(t, { ShellRuntime: runtime })
  const seen = []
  const remove = await shell.app.on('pause', () => seen.push('pause'))
  const stopNet = await shell.network.on('change', data => seen.push(data.type))
  runtime.emit('state', { active: false })
  runtime.emit('network', { connected: false, type: 'none' })
  await Promise.all([remove(), stopNet()])
  runtime.emit('state', { active: true })
  runtime.emit('state', { active: false })
  assert.deepEqual(seen, ['pause', 'none'])
})

test('file selection responds to cancellation, returns Files, and does not advertise unavailable native storage', async t => {
  const w = environment(t)
  assert.equal(shell.supports('files.save'), false)
  await assert.rejects(shell.files.read('x'), { code: 'UNSUPPORTED' })
  const file = new File(['image'], 'a.png')
  const input = new EventTarget()
  input.files = [file]
  input.click = () => input.dispatchEvent(new Event('change'))
  w.document.createElement = () => input
  assert.equal(shell.supports('files.pick'), true)
  assert.deepEqual(await shell.files.pick({ accept: 'image/*' }), [file])
  input.click = () => input.dispatchEvent(new Event('cancel'))
  await assert.rejects(shell.files.pick(), { code: 'CANCELLED' })
})

test('file writes preserve bytes, require explicit names, and reject oversized payloads before transport', async t => {
  const fileStore = new Map()
  environment(t, {
    ShellRuntime: { getInfo: () => ({ bridgeVersion: 1, plugins: [{ name: 'LocalFiles', version: '1.0.0', methods: ['save', 'read'] }] }) },
    LocalFiles: { save({ name, data }) { fileStore.set(name, data); return { path: name } }, read({ name }) { return { data: fileStore.get(name) } } },
  })
  await shell.ready()
  await shell.files.save({ name: 'a.bin', data: new Blob([new Uint8Array([0, 255, 2])]) })
  assert.equal(fileStore.get('a.bin'), 'AP8C')
  assert.deepEqual(new Uint8Array(await (await shell.files.read('a.bin')).arrayBuffer()), new Uint8Array([0,255,2]))
  await assert.rejects(shell.files.save({ name: 'a.bin', data: new Blob([new ArrayBuffer(11 * 1024 * 1024)]) }), { code: 'TOO_LARGE' })
  assert.equal(fileStore.get('a.bin'), 'AP8C')
})

test('the same notification can be opened twice, but subscribing again cannot replay a consumed tap', async t => {
  let current
  const push = { ...events(), getLaunchNotification: async () => {
    const notification = current
    current = null
    return { notification }
  } }
  environment(t, { Push: push })
  const ids = []
  const listen = () => shell.app.on('launch', event => ids.push(event.notification.openId))
  const stop = await listen()
  current = { id: 'mail', openId: 'first' }
  push.emit('opened', current)
  await stop()
  const stop2 = await listen()
  push.emit('opened', { id: 'mail', openId: 'second' })
  await stop2()
  assert.deepEqual(ids, ['first', 'second'])
})

test('required methods are checked before an application confirms its WebBundle', async t => {
  environment(t, { Push: { register() {} } })
  await shell.ready({ required: ['push.register'] })
  await assert.rejects(shell.ready({ required: ['push.register', 'ui.setTheme'] }), { code: 'MISSING_CAPABILITY' })
})

test('custom plugin events are delivered through the same SDK subscription lifecycle', async t => {
  const plugin = { ...events(), echo: () => ({}) }
  environment(t, { ShellRuntime: { getInfo: () => ({
    bridgeVersion: 1, plugins: [{ name: 'Echo', version: '1.0.0', methods: ['echo'] }],
  }) }, Echo: plugin })
  await shell.ready()
  let received = 0
  const stop = await shell.on('Echo', 'changed', n => { received += n })
  plugin.emit('changed', 1)
  await stop()
  plugin.emit('changed', 1)
  assert.equal(received, 1)
})

test('web Capacitor shim does not hide a desktop host or its plugin methods', async t => {
  const w = environment(t, {
    ShellRuntime: { getInfo: () => ({ bridgeVersion: 1, appId: 'com.test.desktop' }) },
    WebBundleUpdater: { notifyReady: async () => true },
  }, true)
  w.Capacitor = { getPlatform: () => 'web', Plugins: {}, PluginHeaders: [{ name: 'WebBundleUpdater', methods: [] }] }
  assert.equal((await shell.ready()).appId, 'com.test.desktop')
  assert.equal(await shell.hotUpdate.notifyReady(), true)
})

test('startup readiness is explicit and never confirms a WebBundle or exports unrelated data', async t => {
  let ready = 0, confirmed = 0
  const report = { schemaVersion: 1, events: [{ at: 100, event: 'navigation', elapsedMs: 0 }] }
  const w = environment(t, { WebBundleUpdater: { notifyReady() { confirmed++ } } })
  assert.equal(shell.supports('diagnostics.exportReport'), false)
  w.Capacitor.Plugins.ShellDiagnostics = {
    markReady() { ready++ }, getReport() { return report }, clear() { report.events.length = 0 },
  }
  assert.equal(shell.supports('diagnostics.exportReport'), true)
  await shell.ready({ required: ['diagnostics.exportReport', 'diagnostics.markReady'] })
  assert.equal(ready, 0)
  await shell.diagnostics.markReady()
  assert.equal(ready, 1)
  assert.equal(confirmed, 0)
  const blob = await shell.call('diagnostics.exportReport')
  assert.equal(blob.type, 'application/json')
  assert.deepEqual(JSON.parse(await blob.text()), report)
  await shell.diagnostics.clear()
  assert.deepEqual((await shell.diagnostics.getReport()).events, [])
  delete w.Capacitor.Plugins.ShellDiagnostics
  await assert.rejects(shell.diagnostics.exportReport(), { code: 'UNSUPPORTED' })
})

test('refreshing the host description also clears obsolete permission declarations', async t => {
  let info = { bridgeVersion: 1, permissions: ['camera'] }
  environment(t, { ShellRuntime: { getInfo: () => info }, Permissions: { check: () => ({ camera: 'granted' }) } })
  await shell.ready()
  assert.equal(shell.supports('access.snapshot'), true)
  info = { bridgeVersion: 1 }
  await shell.ready()
  assert.equal(shell.supports('access.snapshot'), false)
  await assert.rejects(shell.access.snapshot(), { code: 'UNSUPPORTED' })
})
