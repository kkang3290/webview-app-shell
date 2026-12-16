import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { shell } from '../web/index.js'
import { parseConfig, environment } from '../src/config.mjs'
import { runtimeInfo } from '../src/plugins.mjs'

const root = fileURLToPath(new URL('../examples/runtime/', import.meta.url))
const identity = { appId: 'example', environment: 'test', platform: 'ios' }
const flags = { url: 'https://config.invalid/flags', ttlSeconds: 60, defaults: { inbox: true, limit: 3, caption: 'New' } }
const manifest = { schemaVersion: 1, ...identity, revision: 1, values: { inbox: false, limit: 6 } }

test('CLI emits a targeted remote config release and rejects undeclared flags and invalid revisions', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-flags-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'values.json')
  const run = (values, revision = '12') => {
    fs.writeFileSync(file, JSON.stringify(values))
    return JSON.parse(execFileSync(process.execPath, ['../../bin/appshell.mjs', 'remote-config', 'android',
      '--env', 'test', '--revision', revision, '--values', file], { cwd: root, encoding: 'utf8', stdio: 'pipe' }))
  }
  assert.deepEqual(run({ showBrowser: false }), { schemaVersion: 1, appId: 'org.appshell.runtimeexample',
    environment: 'test', platform: 'android', revision: 12, values: { showBrowser: false } })
  assert.throws(() => run({ unknown: true }), /values/)
  assert.throws(() => run({ showBrowser: 'true' }), /values/)
  assert.throws(() => run({}, '0'), /revision/)
})
async function host(t, { store = new Map(), plugins = {}, info = {}, fetch } = {}) {
  const w = new EventTarget()
  w.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,v), removeItem: k => store.delete(k) }
  w.fetch = fetch
  w.Capacitor = { getPlatform: () => 'ios', Plugins: { ...plugins, ShellRuntime: { getInfo: () => ({
    ...identity, bridgeVersion: 1, plugins: Object.keys(plugins).map(name => ({ name, version: '1.0.0',
      methods: Object.keys(plugins[name]) })), ...info,
  }) } } }
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  await shell.ready()
  return { w, store }
}

test('secure storage requires the plugin, scopes keys and never falls back to web KV', async t => {
  const vault = new Map()
  const plugins = { ShellSecureStorage: {
    isAvailable: () => ({ available: true }),
    set: ({ key, value }) => { vault.set(key, value) },
    get: ({ key }) => ({ value: vault.get(key) ?? null }),
    remove: ({ key }) => { vault.delete(key) },
  } }
  const { store } = await host(t, { plugins })
  assert.ok(shell.supports('secureStorage.set'))
  assert.equal((await shell.secureStorage.isAvailable()).available, true)
  await shell.secureStorage.set('sample', '本地示例')
  assert.equal(await shell.call('secureStorage.get', { key: 'sample' }), '本地示例')
  assert.equal(store.size, 0)
  await assert.rejects(shell.secureStorage.set('a', '好'.repeat(1366)), { code: 'TOO_LARGE' })
  await assert.rejects(shell.secureStorage.get('../x'), { code: 'INVALID_ARGUMENT' })
  await host(t, { plugins, info: { environment: 'prod' } })
  assert.equal(await shell.secureStorage.get('sample'), null)
  await host(t, { plugins })
  await shell.secureStorage.remove('sample')
  assert.equal(vault.size, 0)
  await host(t)
  assert.equal(shell.supports('secureStorage'), false)
  await assert.rejects(shell.secureStorage.set('sample', 'value'), { code: 'UNSUPPORTED' })
})

test('desktop uses asynchronous safeStorage, rejects unavailable encryption and swapped values', async t => {
  const source = path.join(root, '../../templates/plugins/secure-storage/desktop')
  assert.ok(fs.existsSync(source))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-vault-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.cpSync(source, path.join(dir, 'plugin'), { recursive: true })
  fs.mkdirSync(path.join(dir,'node_modules/electron'), { recursive: true })
  fs.writeFileSync(path.join(dir,'node_modules/electron/index.js'), `
    const map = new Map()
    exports.safeStorage = {
      available: true, async isAsyncEncryptionAvailable() { return this.available },
      async encryptStringAsync(value) { const id = String(map.size); map.set(id, value); return Buffer.from(id) },
      async decryptStringAsync(bytes) { return { result: map.get(bytes.toString()) } }
    }
  `)
  const require = createRequire(import.meta.url)
  const api = require(path.join(dir, 'plugin/main.js'))
  const { safeStorage } = require(path.join(dir, 'node_modules/electron'))
  const ctx = { userData: path.join(dir,'data') }
  const input = { key: 'test:sample', value: 'not-written-in-clear' }
  await api.set(input, ctx)
  const folder = path.join(ctx.userData,'appshell-secure')
  const [one] = fs.readdirSync(folder)
  assert.ok(!fs.readFileSync(path.join(folder,one)).includes(input.value))
  assert.equal((await api.get(input,ctx)).value, input.value)
  await api.set({ key: 'test:b', value: 'other' },ctx)
  const two = fs.readdirSync(folder).find(name => name !== one)
  fs.copyFileSync(path.join(folder,two),path.join(folder,one))
  await assert.rejects(api.get(input,ctx), /STORAGE_ERROR/)
  safeStorage.available = false
  await assert.rejects(api.set(input,ctx), /UNAVAILABLE/)
  await api.remove(input,ctx)
  assert.equal(fs.existsSync(path.join(folder,one)), false)
})

test('HTTP requests stay under a configured HTTPS base, limit output and never retry writes', async t => {
  const calls = []
  const { w } = await host(t, { fetch: async (url, options) => {
    calls.push([String(url),options])
    if (calls.length === 1) return new Response('retry', { status: 503 })
    return Response.json({ ok: true })
  } })
  assert.ok(shell.supports('http.request'))
  await assert.rejects(shell.http.request({ path: 'a' }), { code: 'NOT_CONFIGURED' })
  await assert.rejects(shell.http.configure({ baseUrl: 'http://example.org/' }), { code: 'INVALID_ARGUMENT' })
  await shell.http.configure({ baseUrl: 'https://api.invalid/v1' })
  for (const path of ['../x','%2e%2e/x','//other.invalid','https://other.invalid','foo#bad','/other','a\\b']) {
    await assert.rejects(shell.http.request({ path }), { code: 'INVALID_ARGUMENT' })
  }
  const result = await shell.call('http.request', { path: 'items', retries: 1, query: { q: 'a b' } })
  assert.deepEqual(result, { status: 200, data: { ok: true } })
  assert.equal(calls.length, 2)
  assert.equal(calls[1][0], 'https://api.invalid/v1/items?q=a+b')
  assert.equal(calls[1][1].redirect, 'error')
  assert.equal(calls[1][1].credentials, 'omit')
  let sent = 0
  w.fetch = async (_, opts) => { sent++; assert.equal(opts.body, '{"n":1}'); return new Response('private', { status: 503 }) }
  await assert.rejects(shell.http.request({ path: 'items', method: 'POST', body: { n: 1 } }),
    error => error.code === 'HTTP_ERROR' && error.status === 503 && !error.message.includes('private'))
  assert.equal(sent, 1)
  w.fetch = async () => new Response('x'.repeat(1048577))
  await assert.rejects(shell.http.request({ path: 'items' }), { code: 'TOO_LARGE' })
  w.fetch = async () => new Response('invalid')
  await assert.rejects(shell.http.request({ path: 'items' }), { code: 'INVALID_RESPONSE' })
})

test('HTTP timeout and external cancellation actually abort the underlying request', async t => {
  let signal
  await host(t, { fetch: (_, options) => { signal = options.signal; return new Promise(() => {}) } })
  assert.ok(shell.http)
  await shell.http.configure({ baseUrl: 'https://example.org' })
  await assert.rejects(shell.http.request({ path: 'a' }, { timeoutMs: 10 }), { code: 'TIMEOUT' })
  assert.ok(signal.aborted)
  const external = new AbortController()
  const pending = shell.http.request({ path: 'b' }, { signal: external.signal })
  external.abort()
  await assert.rejects(pending, { code: 'CANCELLED' })
  assert.ok(signal.aborted)
})

test('only the selected environment receives validated remote configuration defaults', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'appshell.config.json')))
  app.environments.test.remoteConfig = flags
  const config = parseConfig(app, root)
  assert.deepEqual(runtimeInfo(config, 'ios', environment(config, 'test')).remoteConfig, flags)
  assert.equal(runtimeInfo(config, 'android', environment(config, 'prod')).remoteConfig, undefined)
  for (const invalid of [{ url: 'http://bad' }, { ttlSeconds: 0 }, { defaults: { unsafe: {} } },
    { defaults: { constructor: true } }, { url: 'https://u:p@site.invalid' },
    { defaults: Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['key' + i, '中'.repeat(400)])) }]) {
    app.environments.test.remoteConfig = { ...flags, ...invalid }
    assert.throws(() => parseConfig(app, root), /remoteConfig/)
  }
})

test('remote flags use typed defaults, deduplicate requests and reject wrong targets, type drift and downgrades', async t => {
  let value = manifest, calls = 0
  const options = { info: { remoteConfig: flags }, fetch: async url => {
    calls++
    assert.equal(String(url), flags.url)
    return Response.json(value)
  } }
  const { store } = await host(t, options)
  assert.ok(shell.supports('remoteConfig.refresh'))
  assert.equal(await shell.remoteConfig.enabled('inbox'), true)
  assert.equal(calls, 0)
  const events = []
  const stop = await shell.on('remoteConfig','change', snapshot => events.push(snapshot.revision))
  const first = await Promise.all([shell.remoteConfig.refresh(),shell.remoteConfig.refresh()])
  assert.equal(first[0].source, 'remote')
  assert.equal(calls, 1)
  assert.deepEqual(events,[1])
  await stop()
  assert.equal(await shell.call('remoteConfig.enabled',{key:'inbox'}), false)
  assert.equal(await shell.remoteConfig.get('caption'), 'New')
  await assert.rejects(shell.remoteConfig.enabled('limit'), { code: 'INVALID_ARGUMENT' })
  for (const change of [{ appId:'wrong' }, { platform:'wrong' }, { environment:'prod' }, { values:{inbox:2} },
    { values:{other:true} }, { revision:0 }, { revision:1, values:{inbox:true} }]) {
    value = { ...manifest, ...change }
    await assert.rejects(shell.remoteConfig.refresh(), { code: 'INVALID_MANIFEST' })
  }
  value = { ...manifest, revision:3 }
  await shell.remoteConfig.refresh()
  value = manifest
  await assert.rejects(shell.remoteConfig.refresh(), { code: 'INVALID_MANIFEST' })
  await host(t, { ...options, store })
  assert.equal((await shell.remoteConfig.snapshot()).source, 'cache')
  assert.equal(await shell.remoteConfig.get('limit'), 6)
  await host(t,{ ...options, store, info:{ environment:'prod', remoteConfig: flags } })
  assert.equal((await shell.remoteConfig.snapshot()).source, 'defaults')
  await host(t)
  assert.equal(shell.supports('remoteConfig'), false)
})

test('expired cache falls back to defaults and retains the last confirmed revision', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 5000 })
  let revision = 4
  const options = { info: { remoteConfig: flags }, fetch: async () => Response.json({ ...manifest, revision }) }
  const { store } = await host(t,options)
  assert.ok(shell.remoteConfig)
  await shell.remoteConfig.refresh()
  t.mock.timers.tick(61000)
  assert.equal(await shell.remoteConfig.enabled('inbox'), true)
  revision = 3
  await host(t, { ...options, store })
  await assert.rejects(shell.remoteConfig.refresh(), { code: 'INVALID_MANIFEST' })
  assert.equal((await shell.remoteConfig.snapshot()).source, 'defaults')
})

test('monitor is opt-in, persists only bounded categories and durations, and stops observing', async t => {
  const { w, store } = await host(t,{ fetch: async () => Response.json({ data: 'hidden' }) })
  assert.ok(shell.monitor)
  w.performance = { getEntriesByType: () => [{ domContentLoadedEventEnd: 21, loadEventEnd: 32 }] }
  const failure = Object.assign(new Event('error'), { message:'private-user', filename:'https://example.org/user-info' })
  w.dispatchEvent(failure)
  assert.deepEqual((await shell.monitor.getReport()).events, [])
  await shell.monitor.start()
  await shell.monitor.start()
  w.dispatchEvent(failure)
  w.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('private-rejection') }))
  await shell.http.configure({ baseUrl: 'https://example.org' })
  await shell.http.request({ path: 'private-endpoint' })
  await shell.monitor.stop()
  w.dispatchEvent(failure)
  const report = await shell.monitor.getReport()
  assert.equal(report.events.filter(e => e.event === 'js_error').length, 1)
  assert.ok(report.events.some(e => e.event === 'rejection'))
  assert.ok(report.events.some(e => e.event === 'http_ok'))
  assert.ok(report.events.some(e => e.event === 'load' && e.durationMs === 32))
  assert.doesNotMatch(JSON.stringify([...store]), /private|example.org|hidden|Error:/)
  await host(t,{ store })
  assert.equal((await shell.monitor.getReport()).events.length,report.events.length)
  await shell.monitor.start()
  for (let i=0;i<100;i++) window.dispatchEvent(failure)
  assert.equal((await shell.monitor.getReport()).events.length,64)
  await shell.monitor.clear()
  assert.deepEqual((await shell.monitor.getReport()).events, [])
  await shell.monitor.stop()
})

test('performance summaries preserve only approved host events and numeric timings', async t => {
  const plugins = { ShellDiagnostics: { getReport: () => ({ events: [
    { event: 'native_crash', at: 10, elapsedMs: 0, stack: 'private details' },
    { event: 'renderer_crash', at: 11, elapsedMs: 4 },
    { event: 'native_hang', at: 11, elapsedMs: 0 },
    { event: 'other', at: 12, elapsedMs: 3 },
  ] }) } }
  const replies = [Response.json({ ok: true }), new Response('not logged', { status: 500 })]
  const { w } = await host(t, { plugins, fetch: async () => replies.shift() })
  await shell.monitor.start()
  await shell.http.configure({ baseUrl: 'https://api.invalid' })
  await shell.http.request({ path: 'ok' })
  await assert.rejects(shell.http.request({ path: 'failed' }))
  w.dispatchEvent(new Event('error'))
  const report = JSON.parse(await (await shell.monitor.exportReport()).text())
  assert.equal(report.nativeEvents.length, 3)
  assert.doesNotMatch(JSON.stringify(report), /private|stack|not logged/)
  assert.equal(report.summary.nativeCrashes, 1)
  assert.equal(report.summary.rendererCrashes, 1)
  assert.equal(report.summary.hangs, 1)
  assert.equal(report.summary.pageErrors, 1)
  assert.equal(report.summary.requests, 2)
  assert.equal(report.summary.requestFailures, 1)
  assert.ok(report.summary.requestP95Ms >= 0)
  await shell.monitor.stop()
})

test('runtime demo loads service controls and the test configuration defaults offline', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root,'appshell.config.json')))
  assert.equal(app.environments.test.remoteConfig.defaults.showBrowser, true)
  const html = fs.readFileSync(path.join(root,'index.html'),'utf8')
  for (const key of ['monitor-toggle','monitor-report','secure-check','flags-refresh']) assert.ok(html.includes('id="' + key + '"'))
  assert.ok(fs.readFileSync(path.join(root,'build.mjs'),'utf8').includes('services.js'))
})

test('platform-specific flags endpoints are selected at build time and omitted URLs stay offline', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root,'appshell.config.json')))
  const url = { android: 'https://flags.invalid/android', ios: 'https://flags.invalid/ios' }
  app.environments.test.remoteConfig = { ...flags, url }
  const config = parseConfig(app, root)
  const env = environment(config, 'test')
  assert.equal(runtimeInfo(config, 'ios', env).remoteConfig.url, url.ios)
  assert.equal(runtimeInfo(config, 'android', env).remoteConfig.url, url.android)
  assert.equal(JSON.stringify(runtimeInfo(config, 'ios', env)).includes(url.android), false)
  app.environments.test.remoteConfig.url = { ios: url.ios }
  const local = parseConfig(app, root)
  assert.equal(runtimeInfo(local, 'android', environment(local, 'test')).remoteConfig.url, null)
  for (const bad of [{}, { foo: url.ios }, { ios: 'http://example.org' }, { desktop: url.ios }]) {
    app.environments.test.remoteConfig.url = bad
    assert.throws(() => parseConfig(app, root), /remoteConfig/)
  }
})
