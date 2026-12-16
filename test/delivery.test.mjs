import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { shell } from '../web/index.js'
import { parseConfig, environment } from '../src/config.mjs'
import { runtimeInfo } from '../src/plugins.mjs'
import { iosLayout, appShellPluginsSwift } from '../src/ios.mjs'

const root = fileURLToPath(new URL('../examples/runtime/', import.meta.url))
const app = () => JSON.parse(fs.readFileSync(path.join(root, 'appshell.config.json')))
const settings = { manifestUrl: 'https://site.invalid/new.json', storeUrl: 'https://store.invalid/product' }
const identity = { appId: 'org.appshell.demo', platform: 'ios', environment: 'test' }
const host = (t, api, extra = {}) => {
  const w = new EventTarget()
  w.navigator = { language: 'en-US' }
  w.document = { documentElement: { style: {}, dataset: {} } }
  const data = new Map()
  w.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
  w.Capacitor = { getPlatform: () => 'ios', Plugins: { ...api, ShellRuntime: { getInfo: () => ({
    bridgeVersion: 1, ...identity, version: '1.9.0', plugins: Object.keys(api).map(name => ({
      name, methods: Object.keys(api[name]), version: '1.0.0' })), ...extra,
  }), ...api.ShellRuntime } } }
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  return w
}

test('native app version feed is environment-bound, distinct from hot update, and opt-in', () => {
  const conf = app()
  conf.environments.test.appUpdate = { ios: settings }
  const config = parseConfig(conf, root)
  const info = name => runtimeInfo(config, 'ios', environment(config, name))
  assert.deepEqual(info('test').appUpdate, settings)
  assert.equal(info('prod').appUpdate, undefined)
  conf.environments.test.appUpdate.ios = { ...settings, storeUrl: 'file:///bad' }
  assert.throws(() => parseConfig(conf, root), /storeUrl/)
  conf.environments.test.appUpdate.ios = { ...settings, manifestUrl: 'https://user:pw@example.org' }
  assert.throws(() => parseConfig(conf, root), /manifestUrl/)
  conf.environments.test.appUpdate.ios = { ...settings, storeUrl: [settings.storeUrl] }
  assert.throws(() => parseConfig(conf, root), /storeUrl/)
})

test('CLI generates a store update descriptor using the selected shell version', () => {
  const run = min => execFileSync(process.execPath, ['../../bin/appshell.mjs','app-update','ios','--env','test',
    '--minimum-version', min, '--notes', '更新说明'], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  const result = JSON.parse(run('0.9.0'))
  assert.deepEqual(result, { schemaVersion: 1, platform: 'ios', appId: app().ios.bundleId, environment: 'test',
    version: app().ios.version, minimumVersion: '0.9.0', notes: '更新说明' })
  assert.throws(() => run('2.0.0'), /minimum-version/)
})

test('store version comparison, minimum cutoff, target validation and explicit handoff', async t => {
  let opens = 0
  const w = host(t, { ShellRuntime: { openUpdate: () => { opens++; return { opened: true } } } }, { appUpdate: settings })
  const release = { schemaVersion: 1, ...identity, version: '1.10.0', minimumVersion: '1.9.0', notes: 'news' }
  let requests = 0
  w.fetch = async url => { requests++; assert.equal(url, settings.manifestUrl); return Response.json(release) }
  await shell.ready({ required: ['appUpdate.check', 'appUpdate.open'] })
  assert.equal(requests, 0)
  assert.equal((await shell.appUpdate.check()).status, 'optional')
  release.minimumVersion = '1.10.0'
  assert.equal((await shell.call('appUpdate.check')).status, 'required')
  release.version = '1.8.0'
  await assert.rejects(shell.appUpdate.check(), { code: 'INVALID_MANIFEST' })
  release.minimumVersion = '1.0.0'
  assert.equal((await shell.appUpdate.check()).status, 'current')
  release.environment = 'prod'
  await assert.rejects(shell.appUpdate.check(), { code: 'INVALID_MANIFEST' })
  assert.equal(opens, 0)
  assert.equal((await shell.appUpdate.open()).opened, true)
  assert.equal(opens, 1)
  host(t, {})
  await shell.ready()
  assert.equal(shell.supports('appUpdate'), false)
})

test('appearance and language use persisted overrides, locale fallback, native status bar and live system changes', async t => {
  const colors = []
  const w = host(t, { StatusBarTheme: { setTheme: data => colors.push(data) } })
  const media = new EventTarget()
  media.matches = true
  w.matchMedia = () => media
  const config = { messages: { en: { greeting: 'Hello {name}', fallback: 'Backup' }, zh: { greeting: '你好 {name}' } }, fallback: 'en' }
  assert.ok(shell.preferences)
  const first = await shell.preferences.configure(config)
  assert.equal(first.resolvedTheme, 'dark')
  assert.equal(w.document.documentElement.lang, 'en')
  assert.equal(colors.at(-1).darkIcons, false)
  assert.equal(shell.preferences.t('greeting', { name: 'A' }), 'Hello A')
  const changes = []
  const stop = await shell.on('preferences', 'change', data => changes.push(data))
  await shell.preferences.set({ theme: 'light', locale: 'zh' })
  assert.equal(w.document.documentElement.dataset.theme, 'light')
  assert.equal(shell.preferences.t('greeting', { name: '甲' }), '你好 甲')
  assert.equal(shell.preferences.t('fallback'), 'Backup')
  assert.equal(changes.length, 1)
  await assert.rejects(shell.preferences.set({ locale: 'fr' }), { code: 'INVALID_ARGUMENT' })
  await stop()
  assert.equal((await shell.preferences.configure(config)).locale, 'zh')
  await shell.call('preferences.set', { locale: 'system', theme: 'system' })
  w.navigator.language = 'zh-CN'
  w.dispatchEvent(new Event('languagechange'))
  await new Promise(done => setImmediate(done))
  assert.equal((await shell.preferences.get()).resolvedLocale, 'zh')
  assert.equal(w.document.documentElement.style.colorScheme, 'dark')
  assert.equal(changes.length, 1)
})

test('unreadable preferences and an unavailable native status bar allow the page to initialize', async t => {
  const w = host(t, { StatusBarTheme: { setTheme() { throw new Error('UNAVAILABLE') } } })
  w.localStorage.getItem = () => '{'
  await shell.ready()
  const state = await shell.preferences.configure({ messages: { zh: { title: '首页' } }, fallback: 'zh' })
  assert.equal(state.theme, 'system')
  assert.equal(shell.preferences.t('title'), '首页')
  assert.equal((await shell.preferences.set({ theme: 'dark' })).resolvedTheme, 'dark')
  assert.equal(w.document.documentElement.dataset.theme, 'dark')
})

test('download and preview validate input, do not transfer bytes through the WebView and guard missing plugins', async t => {
  const calls = []
  const handle = name => data => { calls.push([name, data]); return { id: 'job1' } }
  host(t, { ShellDownloads: { enqueue: handle('start'), pause: handle('pause'), list: () => ({ tasks: [] }) },
    LocalFiles: { preview: handle('preview') } })
  await shell.ready({ required: ['downloads.enqueue', 'files.preview'] })
  for (const input of [{ name: '../x', url: 'https://example.org' }, { name: 'f', url: 'http://example.org' }]) {
    await assert.rejects(shell.downloads.enqueue(input), { code: 'INVALID_ARGUMENT' })
  }
  await assert.rejects(shell.files.preview('../xx'), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.downloads.pause({ id: '' }), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual(await shell.downloads.list(), [])
  const { id } = await shell.downloads.enqueue({ url: 'https://example.org/book', name: 'book.pdf' })
  await shell.call('downloads.pause', { id })
  await shell.call('files.preview', { name: 'book.pdf' })
  assert.deepEqual(calls, [['start', { url: 'https://example.org/book', name: 'book.pdf' }], ['pause', { id }], ['preview', { name: 'book.pdf' }]])
  assert.equal(shell.supports('downloads.resume'), false)
})

test('iOS background session callbacks are generated only for plugins that request them', () => {
  const config = parseConfig(app(), root)
  const layout = iosLayout([], [], [], config)
  assert.deepEqual(layout.backgroundSessions, ['ShellDownloadsPlugin'])
  const code = appShellPluginsSwift(['backgroundUpload'], layout.pluginClasses, layout.backgroundSessions)
  assert.match(code, /ShellDownloadsPlugin.reconnect/)
  assert.match(code, /ShellDownloadsPlugin.handleEvents/)
  assert.match(code, /BackgroundUploadManager.shared.handleEvents/)
  assert.doesNotMatch(appShellPluginsSwift([]), /ShellDownloadsPlugin/)
  if (process.env.APPSHELL_TEST_SWIFT === '1') {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-download-swift-'))
    try {
      const runner = path.join(temp, 'verify')
      execFileSync('swiftc', ['templates/plugins/downloads/ios/DownloadPolicy.swift', 'test/downloads.swift', '-o', runner])
      execFileSync(runner)
    } finally { fs.rmSync(temp, { recursive: true, force: true }) }
  }
})

const modulePath = new URL('../templates/plugins/downloads/desktop/queue.cjs', import.meta.url)
const require = createRequire(import.meta.url)
function desktop(t, request) {
  assert.ok(fs.existsSync(modulePath))
  const { createQueue } = require(fileURLToPath(modulePath))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-downloads-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  return { dir, start: () => createQueue(dir, request), file: name => path.join(dir, 'appshell-files', name) }
}
const source = { name: 'large.pdf', url: 'https://example.org/large.pdf' }
async function until(fn) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return
    await new Promise(done => setTimeout(done, 10))
  }
  assert.fail('task did not reach the expected state')
}
function partial(signal) {
  return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(Uint8Array.of(1, 2, 3))
    signal.addEventListener('abort', () => controller.error(signal.reason))
  } }), { headers: { 'content-length': '6', etag: '"v1"' } })
}
test('a paused native transfer survives restart, resumes with If-Range and publishes only a complete file', async t => {
  const requests = []
  const { start, file } = desktop(t, async (_, { headers, signal }) => {
    requests.push(new Headers(headers))
    if (requests.length === 1) return partial(signal)
    return new Response(Uint8Array.of(4, 5, 6), { status: 206,
      headers: { 'content-range': 'bytes 3-5/6', etag: '"v1"' } })
  })
  const queue = start()
  const item = await queue.enqueue(source)
  assert.ok(!('url' in item))
  const key = { id: item.id }
  await until(async () => (await queue.get(key)).received === 3)
  await assert.rejects(queue.enqueue(source), /ALREADY_EXISTS/)
  await queue.pause(key)
  assert.ok(!fs.existsSync(file(source.name)))
  const next = start()
  assert.equal((await next.list()).tasks[0].state, 'paused')
  await next.resume(key)
  await until(async () => (await next.get(key)).state === 'completed')
  assert.equal(requests[1].get('range'), 'bytes=3-')
  assert.equal(requests[1].get('if-range'), '"v1"')
  assert.deepEqual([...fs.readFileSync(file(source.name))], [1,2,3,4,5,6])
  await next.remove(key)
  assert.equal((await next.list()).tasks.length, 0)
  assert.ok(fs.existsSync(file(source.name)))
})

test('full response replaces stale partial content, bad offsets never get published and cancellation discards parts', async t => {
  let n = 0
  const { start, file } = desktop(t, async (_, { signal }) => {
    if (++n === 2) return new Response('bad', { status: 206, headers: { 'content-range': 'bytes 0-2/6' } })
    if (n === 3) return new Response('fresh')
    return partial(signal)
  })
  const q = start()
  const key = await q.enqueue(source)
  await until(async () => (await q.get(key)).received === 3)
  await q.pause(key)
  await q.resume(key)
  await until(async () => (await q.get(key)).state === 'failed')
  assert.ok(!fs.existsSync(file(source.name)))
  await q.resume(key)
  await until(async () => (await q.get(key)).state === 'completed')
  assert.equal(fs.readFileSync(file(source.name),'utf8'), 'fresh')
  const second = await q.enqueue({ ...source, name: 'cancel.pdf' })
  await until(async () => (await q.get(second)).received === 3)
  assert.equal((await q.cancel(second)).state, 'cancelled')
  await assert.rejects(q.resume(second), /INVALID_STATE/)
  assert.ok(!fs.existsSync(file(second.name)))
  await assert.rejects(q.enqueue({ ...source, name: '../file' }), /INVALID_ARGUMENT/)
  await assert.rejects(q.enqueue({ ...source, url: 'file:///x' }), /INVALID_ARGUMENT/)
})

test('invalid records do not block restoration of an interrupted task or restart a cancelled task', async t => {
  let requests = 0
  const { start, dir, file } = desktop(t, async url => {
    requests++
    assert.equal(url, source.url)
    return new Response('finished')
  })
  const folder = path.join(dir, 'appshell-downloads')
  fs.mkdirSync(folder)
  const write = (n, data) => {
    const id = String(n).padStart(36, '0')
    fs.writeFileSync(path.join(folder, id + '.json'), typeof data === 'string' ? data : JSON.stringify({ id, ...data }))
    return id
  }
  write(1, '{')
  write(2, 'null')
  write(3, { ...source, state: 'running', url: 'file:///bad', received: 0 })
  write(4, { name: 'old.txt', state: 'cancelled', received: 0 })
  const id = write(5, { ...source, state: 'running', received: 0, total: null })
  const q = start()
  await until(async () => (await q.get({ id })).state === 'completed')
  assert.equal((await q.list()).tasks.length, 2)
  assert.equal(requests, 1)
  assert.equal(fs.readFileSync(file(source.name), 'utf8'), 'finished')
})

test('an unwritable download directory does not leave a running task or claim the destination', async t => {
  const { start, dir } = desktop(t, async () => new Response('new'))
  const q = start()
  const folder = path.join(dir, 'appshell-downloads')
  fs.rmdirSync(folder)
  await assert.rejects(q.enqueue(source), /FILE_ERROR/)
  assert.deepEqual((await q.list()).tasks, [])
  fs.mkdirSync(folder)
  const key = await q.enqueue(source)
  await until(async () => (await q.get(key)).state === 'completed')
})

test('unavailable desktop storage only affects download calls and recovers after it becomes writable', async t => {
  const { dir } = desktop(t)
  const blocked = path.join(dir, 'appshell-downloads')
  fs.writeFileSync(blocked, 'busy')
  const ctx = { userData: dir }
  const pluginDir = path.join(dir, 'plugin')
  fs.cpSync(fileURLToPath(new URL('.', modulePath)), pluginDir, { recursive: true })
  const plugin = require(path.join(pluginDir, 'main.js'))
  assert.doesNotThrow(() => plugin.onShellStart(ctx))
  await assert.rejects(plugin.list({}, ctx), /FILE_ERROR/)
  fs.unlinkSync(blocked)
  assert.deepEqual(await plugin.list({}, ctx), { tasks: [] })
})

test('demo has translated controls, transfer management, preview and explicit update check', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  for (const id of ['theme','locale','check-version','background','tasks']) assert.ok(html.includes('id="' + id + '"'), id)
  const workspace = fs.readFileSync(path.join(root, 'workspace.js'), 'utf8')
  assert.match(workspace, /shell\.downloads\.enqueue/)
  assert.match(workspace, /shell\.files\.preview/)
  const ui = fs.readFileSync(path.join(root, 'ui.js'), 'utf8')
  assert.match(ui, /shell\.preferences\.configure/)
  assert.match(ui, /shell\.appUpdate\.check/)
})
