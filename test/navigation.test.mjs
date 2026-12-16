import test from 'node:test'
import assert from 'node:assert/strict'
import { shell } from '../web/index.js'

function host(t, plugins = {}, online = true) {
  const w = new EventTarget()
  const navigation = { nativeBackEvent: 'test:back', rootPages: [{ path: '/', childQuery: ['id', 'tab=more'] }] }
  w.location = new URL('https://localhost/')
  w.document = new EventTarget()
  w.navigator = { onLine: online }
  w.Capacitor = { getPlatform: () => 'android', Plugins: {
    ShellRuntime: { getInfo: () => ({ navigation, bridgeVersion: 1, plugins: Object.entries(plugins)
      .filter(([name]) => name !== 'ShellRuntime').map(([name, handlers]) => ({ name, methods: Object.keys(handlers) })) }),
      ...plugins.ShellRuntime },
    ...Object.fromEntries(Object.entries(plugins).filter(([name]) => name !== 'ShellRuntime')),
  } }
  w.online = value => { w.navigator.onLine = value; w.dispatchEvent(new Event(value ? 'online' : 'offline')) }
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  return w
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('navigation uses the host history, respects roots, and shares cancellable Android back events', async t => {
  const actions = []
  const w = host(t, { ShellRuntime: { navigation({ action }) {
    actions.push(action)
    return action === 'state' ? { canGoBack: true, canGoForward: true } : { performed: true }
  } } })
  await shell.ready({ required: ['navigation.getState', 'navigation.back', 'navigation.on'] })
  assert.equal((await shell.navigation.getState()).canGoBack, false)
  assert.deepEqual(await shell.navigation.back(), { performed: false })
  assert.equal(actions.includes('back'), false)
  w.location.search = '?tab=more'
  assert.equal((await shell.navigation.getState()).canGoBack, true)
  let backs = 0
  const stop = await shell.on('navigation', 'back', e => { backs++; e.preventDefault() })
  assert.equal(w.dispatchEvent(new Event('test:back', { cancelable: true })), false)
  assert.equal((await shell.navigation.back()).performed, false)
  assert.equal(backs, 2)
  await stop()
  assert.equal((await shell.call('navigation.back')).performed, true)
  await shell.navigation.forward()
  await shell.navigation.reload()
  assert.deepEqual(actions.slice(-3), ['back', 'forward', 'reload'])
})

test('local route changes emit popstate and reject external targets before changing history', async t => {
  const w = host(t, { ShellRuntime: { navigation() {} } })
  w.PopStateEvent = Event
  const events = []
  w.addEventListener('popstate', () => events.push('pop'))
  w.history = { pushState: (_, __, path) => events.push(path), replaceState: (_, __, path) => events.push(path) }
  await shell.ready({ required: ['navigation.push'] })
  for (const path of ['https://site.tld', '//other.tld', '/\\other.tld', 'file:///data', '']) {
    await assert.rejects(shell.navigation.push({ path }), { code: 'INVALID_ARGUMENT' })
  }
  await shell.navigation.push({ path: '/article?id=1#title' })
  await shell.call('navigation.replace', { path: '/' })
  assert.deepEqual(events, ['/article?id=1#title', 'pop', '/', 'pop'])
})

test('browser is opt-in and passes only canonical public web URLs to the host', async t => {
  const urls = []
  host(t, { ShellBrowser: { open({ url }) { urls.push(url); return { presented: true } } } })
  assert.equal(shell.supports('browser'), false)
  await shell.ready({ required: ['browser.open'] })
  for (const url of ['javascript:1', 'data:text/html,ok', 'file:///x', '/local', 'https://user@example.org']) {
    await assert.rejects(shell.call('browser.open', { url }), { code: 'INVALID_ARGUMENT' })
  }
  assert.equal((await shell.browser.open({ url: 'https://example.org/图片' })).presented, true)
  assert.deepEqual(urls, ['https://example.org/%E5%9B%BE%E7%89%87'])
  host(t)
  await shell.ready()
  assert.equal(shell.supports('navigation'), false)
  await assert.rejects(shell.browser.open({ url: 'https://example.org' }), { code: 'UNSUPPORTED' })
})

test('reconnect fires once per offline interval and cleans up on unsubscribe, timeout and abort', async t => {
  const w = host(t)
  let count = 0
  const stop = await shell.network.on('reconnect', () => { count++ })
  w.online(true)
  await tick()
  assert.equal(count, 0)
  w.online(false)
  await tick()
  const pending = shell.network.waitUntilOnline({ timeoutMs: 200 })
  await tick()
  w.online(true)
  w.online(true)
  assert.equal((await pending).connected, true)
  assert.equal(count, 1)
  await stop()
  w.online(false)
  await assert.rejects(shell.network.waitUntilOnline({ timeoutMs: 10 }), { code: 'TIMEOUT' })
  const abort = new AbortController()
  const next = shell.call('network.waitUntilOnline', {}, { signal: abort.signal })
  await tick()
  abort.abort()
  await assert.rejects(next, { code: 'CANCELLED' })
  w.online(true)
  await tick()
  assert.equal(count, 1)
})

test('native network events beat a stale status check and subscriptions are released', async t => {
  const listeners = new Map()
  let finish
  host(t, { ShellRuntime: {
    addListener(name, fn) { listeners.set(name, fn); return { remove() { listeners.delete(name) } } },
    getNetwork() { return new Promise(resolve => { finish = resolve }) },
  } })
  assert.equal(typeof shell.network.waitUntilOnline, 'function')
  const pending = shell.network.waitUntilOnline({ timeoutMs: 400 })
  await tick()
  listeners.get('network')({ connected: true, type: 'wifi' })
  finish({ connected: false, type: 'none' })
  assert.equal((await pending).type, 'wifi')
  await tick()
  assert.equal(listeners.size, 0)
})

function downloads(t, fetch, online = true) {
  const writes = []
  const w = host(t, { LocalFiles: { save({ name, data }) {
    writes.push([name, atob(data)])
    return { path: '/private/' + name }
  } } }, online)
  w.fetch = fetch
  return { w, writes }
}
const file = { url: 'https://example.org/a', name: 'result.bin' }

test('download waits for connection, streams progress and commits once after a complete response', async t => {
  let calls = 0
  const { w, writes } = downloads(t, async () => {
    calls++
    return new Response('abc', { headers: { 'content-length': '3' } })
  }, false)
  await shell.ready({ required: ['files.download', 'network.waitUntilOnline'] })
  const progress = []
  const result = shell.call('files.download', { ...file, onProgress: state => progress.push(state) }, { timeoutMs: 500 })
  await tick()
  assert.equal(calls, 0)
  w.online(true)
  assert.deepEqual(await result, { path: '/private/result.bin', size: 3 })
  assert.deepEqual(progress.at(-1), { received: 3, total: 3 })
  assert.deepEqual(writes, [['result.bin', 'abc']])
})

test('partial, oversize, HTTP errors, invalid requests and cancelled transfers leave existing files alone', async t => {
  const { w, writes } = downloads(t, async () => new Response('a', { headers: { 'content-length': '12' } }))
  await shell.ready({ required: ['files.download'] })
  for (const change of [{ name: '../x' }, { url: 'http://example.org' }, { url: 'file:///test' }]) {
    await assert.rejects(shell.files.download({ ...file, ...change }), { code: 'INVALID_ARGUMENT' })
  }
  await assert.rejects(shell.files.download(file), { code: 'INCOMPLETE' })
  w.fetch = async () => new Response('fail', { status: 503 })
  await assert.rejects(shell.files.download(file), { code: 'HTTP_ERROR' })
  w.fetch = async () => new Response(new Uint8Array(10485761))
  await assert.rejects(shell.files.download(file), { code: 'TOO_LARGE' })
  const controller = new AbortController()
  w.fetch = async () => new Response('part')
  await assert.rejects(shell.files.download({ ...file, onProgress: () => controller.abort() }, { signal: controller.signal }), { code: 'CANCELLED' })
  w.online(false)
  await assert.rejects(shell.files.download(file, { timeoutMs: 10 }), { code: 'TIMEOUT' })
  w.online(true)
  await tick()
  assert.deepEqual(writes, [])
})

test('a disconnected download restarts once without replaying unrelated errors', async t => {
  let attempts = 0
  const { w, writes } = downloads(t, async () => {
    if (++attempts === 1) { w.online(false); throw new TypeError('offline') }
    return new Response('complete')
  })
  await shell.ready({ required: ['files.download'] })
  const result = shell.files.download(file, { timeoutMs: 500 })
  await tick()
  assert.equal(attempts, 1)
  w.online(true)
  assert.equal((await result).size, 8)
  assert.deepEqual(writes, [['result.bin', 'complete']])
  w.fetch = async () => { attempts++; throw new TypeError('other') }
  await assert.rejects(shell.files.download(file), { code: 'NETWORK_ERROR' })
  assert.equal(attempts, 3)
})

test('an absent file plugin cannot start a download even via the typed function', async t => {
  const w = host(t)
  let requests = 0
  w.fetch = async () => { requests++; return new Response('unused') }
  await shell.ready()
  await assert.rejects(shell.files.download(file), { code: 'UNSUPPORTED' })
  assert.equal(requests, 0)
})

test('cancelling a stalled network snapshot detaches both native listeners', async t => {
  const names = new Set()
  host(t, { ShellRuntime: {
    addListener(name) { names.add(name); return { remove: () => names.delete(name) } },
    getNetwork: () => new Promise(() => {}),
  } })
  await assert.rejects(shell.network.waitUntilOnline({ timeoutMs: 10 }), { code: 'TIMEOUT' })
  await tick()
  assert.equal(names.size, 0)
})

test('desktop web content has a separate sandboxed window, no preload, no popups and no app privileges', async () => {
  const { readFileSync, existsSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const source = new URL('../templates/plugins/browser/desktop/main.js', import.meta.url)
  assert.ok(existsSync(source))
  const opened = []
  const session = { setPermissionCheckHandler(fn) { this.check = fn }, setPermissionRequestHandler(fn) { this.request = fn } }
  class BrowserWindow {
    constructor(options) {
      this.options = options
      this.webContents = { session, setWindowOpenHandler(fn) { this.popup = fn }, on() {} }
      opened.push(this)
    }
    on() {}
    once() {}
    show() {}
    destroy() {}
    async loadURL(url) { this.url = url }
  }
  const handlers = {}
  runInNewContext(readFileSync(source, 'utf8'), { exports: handlers, require: () => ({ BrowserWindow }), URL })
  await assert.rejects(handlers.open({ url: 'file:///example' }))
  await handlers.open({ url: 'https://example.org/' })
  assert.equal(opened.length, 1)
  const prefs = opened[0].options.webPreferences
  assert.ok(prefs.partition && !prefs.partition.startsWith('persist:'))
  assert.equal(prefs.sandbox, true)
  assert.equal(prefs.nodeIntegration, false)
  assert.equal(prefs.preload, undefined)
  assert.equal(session.check(), false)
  assert.equal(opened[0].webContents.popup().action, 'deny')
  assert.equal(opened[0].url, 'https://example.org/')
})

test('the runtime example exposes file management and browser operations only on user action', async () => {
  const { readFileSync, existsSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const base = new URL('../examples/runtime/', import.meta.url)
  const html = readFileSync(new URL('index.html', base), 'utf8')
  const source = new URL('workspace.js', base)
  assert.ok(existsSync(source))
  assert.match(html, /src="\.\/workspace.js"/)
  const controls = {}
  const document = { querySelector: id => controls[id] ??= {}, createElement: () => ({}) }
  const events = new EventTarget()
  events.location = new URL('https://localhost/')
  const calls = []
  const shell = {
    ready: async () => {}, supports: () => true,
    navigation: { getState: async () => ({}), push: async options => calls.push(options) },
    network: { getStatus: async () => ({ connected: false }), on: async () => {} },
    files: { list: async () => [], download: async () => calls.push('download') },
    browser: { open: async ({ url }) => calls.push(url) },
  }
  runInNewContext(readFileSync(source, 'utf8').replace(/import .* from .*\n/, ''), {
    window: events, document, shell, t: key => key, URL, URLSearchParams, console, AbortController,
  })
  await tick()
  assert.deepEqual(calls, [])
  assert.match(controls['#connection'].textContent, /离线/)
  document.querySelector('#address').value = 'https://example.org'
  await controls['#browse'].onclick()
  assert.equal(calls[0], 'https://example.org')
  await controls['#open-files'].onclick()
  assert.equal(calls[1].path, '/?panel=files')
})

test('a brief network loss interrupts a stalled transfer, releases its stream, and retries once', async t => {
  let attempts = 0
  let released = false
  const { w, writes } = downloads(t, async (_, { signal }) => {
    attempts++
    if (attempts === 2) return new Response('second')
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1))
        signal.addEventListener('abort', () => { released = true; controller.error(signal.reason) })
      },
    }))
  })
  await shell.ready()
  const pending = shell.files.download(file, { timeoutMs: 200 })
  await tick()
  w.online(false)
  w.online(true)
  await pending
  assert.equal(released, true)
  assert.deepEqual(writes, [['result.bin', 'second']])
})

test('Electron errors retain the same code for browser and file operations', async t => {
  const unavailable = () => { throw new Error('UNAVAILABLE') }
  const plugins = { ShellBrowser: { open: unavailable }, LocalFiles: { stat() { throw new Error('NOT_FOUND') } } }
  globalThis.window = { appshell: { platform: 'desktop', plugins: { ...plugins, ShellRuntime: {
    getInfo: () => ({ bridgeVersion: 1, plugins: Object.entries(plugins).map(([name, ops]) => ({ name, methods: Object.keys(ops) })) }),
  } } } }
  t.after(() => { delete globalThis.window })
  await shell.ready()
  await assert.rejects(shell.browser.open({ url: 'https://example.org' }), { code: 'UNAVAILABLE' })
  await assert.rejects(shell.call('LocalFiles.stat', { name: 'missing' }), { code: 'NOT_FOUND' })
})
