import test from 'node:test'
import assert from 'node:assert/strict'
import { shell } from '../web/index.js'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parseConfig, environment } from '../src/config.mjs'
import { runtimeInfo } from '../src/plugins.mjs'
import { iosLayout, appShellPluginsSwift } from '../src/ios.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
async function host(t, plugins = {}, info = {}) {
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const w = Object.assign(new EventTarget(), { document, crypto: globalThis.crypto })
  w.appshell = { platform: 'desktop', windowId: 'main', plugins: {
    ShellRuntime: { getInfo: () => ({ bridgeVersion: 1, environment: 'test', ...info }) }, ...plugins,
  } }
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  await shell.ready()
  return w
}

function windows() {
  const listeners = { message: new Set(), closed: new Set() }
  const emit = (event, data) => { for (const fn of listeners[event]) fn(data) }
  const calls = []
  return { listeners, emit, calls, Windows: {
    post(data) { calls.push(data) }, self: () => ({ id: 'main' }),
    addListener(event, fn) { listeners[event].add(fn); return { remove() { listeners[event].delete(fn) } } },
  } }
}

test('window requests accept only the target response and release handlers on close, timeout and abort', async t => {
  const { Windows, calls, listeners, emit } = windows()
  await host(t, { Windows })
  assert.equal(shell.supports('channels.request'), true)
  assert.equal((await shell.windows.self()).id, 'main')
  const options = { to: 'panel', topic: 'profile', data: { id: 1 } }
  const result = shell.channels.request(options)
  await tick()
  const reply = { ...calls[0].message, type: 'response', data: 7 }
  emit('message', { from: 'another', message: reply })
  emit('message', { from: 'panel', message: { ...reply, data: 9 } })
  assert.equal(await result, 9)
  const pending = shell.channels.request(options)
  await tick()
  emit('closed', { id: 'panel' })
  await assert.rejects(pending, { code: 'WINDOW_CLOSED' })
  await assert.rejects(shell.channels.request(options, { timeoutMs: 5 }), { code: 'TIMEOUT' })
  const controller = new AbortController()
  const aborted = shell.channels.request(options, { signal: controller.signal })
  controller.abort()
  await assert.rejects(aborted, { code: 'CANCELLED' })
  await tick()
  assert.equal(listeners.message.size + listeners.closed.size, 0)
  await assert.rejects(shell.channels.request({ ...options, to: '*' }), { code: 'INVALID_ARGUMENT' })
})

test('registered topics receive sender identity and only reply to requests', async t => {
  const { Windows, calls, emit } = windows()
  await host(t, { Windows })
  const options = { topic: 'health', handler: ({ from, data }) => from + data }
  const stop = await shell.channels.handle(options)
  await assert.rejects(shell.channels.handle(options), { code: 'BUSY' })
  const pending = shell.channels.request({ to: 'panel', topic: 'health', data: 42 })
  await tick()
  emit('message', { from: 'panel', message: calls[0].message })
  await tick()
  assert.equal(calls[1].to, 'panel')
  emit('message', { from: 'panel', message: calls[1].message })
  assert.equal(await pending, 'panel42')
  await stop()
})

test('permission management filters undeclared names, prompts only when needed and observes settings changes', async t => {
  let camera = 'prompt', consent = false
  const prompts = []
  const w = await host(t, { Permissions: {
    check({ names }) { return Object.fromEntries(names.map(n => [n, n === 'camera' ? camera : 'denied'])) },
    request({ names }) { prompts.push(names); camera = 'granted'; return { camera } },
  }, ShellDialogs: { confirm: () => ({ confirmed: consent }) } },
  { permissions: ['camera', 'location'], plugins: [{ name: 'ShellDialogs', methods: ['confirm'] }] })
  const options = { names: ['camera', 'location', 'microphone'], rationale: '上传照片' }
  const first = await shell.access.ensure(options)
  assert.deepEqual(first.undeclared, ['microphone'])
  assert.equal(first.granted, false)
  assert.equal(prompts.length, 0)
  consent = true
  const second = await shell.access.ensure(options)
  assert.deepEqual(prompts, [['camera']])
  assert.deepEqual(second.denied, ['location'])
  assert.equal((await shell.access.snapshot({ names: ['camera'] })).granted, true)
  const changes = []
  const stop = await shell.access.watch({ names: ['camera'], listener: state => changes.push(state.granted) })
  for (const state of ['hidden', 'visible', 'hidden', 'visible']) {
    camera = 'denied'
    w.document.visibilityState = state
    w.document.dispatchEvent(new Event('visibilitychange'))
    await tick()
  }
  await stop()
  assert.deepEqual(changes, [true, false])
})

test('native pages resolve named destinations, reject unregistered targets and serialize presentation', async t => {
  let close
  await host(t, { ShellPages: { open: data => new Promise(resolve => { close = () => resolve({ index: data.rows.length - 1 }) }) },
    Printer: { select: ({ key }) => ({ key }) } },
  { plugins: [{ name: 'ShellPages', methods: ['open'] }, { name: 'Printer', methods: ['select'] }] })
  assert.ok(shell.supports('pages.open'))
  const opts = { name: 'details', params: { title: '订单', rows: [{ title: '金额', detail: '1.09' }] } }
  const first = shell.pages.open(opts)
  await assert.rejects(shell.pages.open(opts), { code: 'BUSY' })
  close()
  assert.deepEqual(await first, { index: 0 })
  await assert.rejects(shell.pages.open({ name: 'details', params: { title: 'Test', rows: [] } }), { code: 'INVALID_ARGUMENT' })
  assert.throws(() => shell.pages.register({ name: 'bad', target: 'storage.clear' }), { code: 'UNSUPPORTED' })
  const stop = shell.pages.register({ name: 'printers', target: 'Printer.select' })
  assert.deepEqual(await shell.pages.open({ name: 'printers', params: { key: 'test' } }), { key: 'test' })
  stop()
  await assert.rejects(shell.pages.open({ name: 'printers' }), { code: 'NOT_FOUND' })
})

test('background jobs are opt-in and bind only configured public endpoints to native builds', () => {
  const base = () => JSON.parse(fs.readFileSync(new URL('../examples/basic/appshell.config.json', import.meta.url)))
  const raw = base()
  raw.capabilities.push('backgroundJobs')
  const sources = { news: 'https://example.org/news' }
  raw.environments.test.backgroundJobs = sources
  const config = parseConfig(raw, '/test')
  const info = runtimeInfo(config, 'android', environment(config, 'test'))
  assert.deepEqual(info.backgroundJobs, sources)
  assert.deepEqual(info.permissions, raw.permissions)
  assert.ok(iosLayout(config.capabilities).sources.includes('BackgroundJobsPlugin.swift'))
  assert.match(appShellPluginsSwift(config.capabilities), /BackgroundJobsPlugin.registerScheduler/)
  for (const bad of ['http://example.org', 'https://user@example.org', 'https://example.org/?secret=a']) {
    const copy = structuredClone(raw)
    copy.environments.test.backgroundJobs = { news: bad }
    assert.throws(() => parseConfig(copy, '/test'), /backgroundJobs/)
  }
})

test('desktop jobs survive restart, isolate source changes, persist results and cancel before execution', async t => {
  const { createJobs } = createRequire(import.meta.url)('../templates/desktop/lib/jobs.js')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-jobs-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 500 })
  const requests = []
  const config = { environment: 'test', backgroundJobs: { news: 'https://example.org/news' } }
  const open = () => createJobs(root, config, async (url, init) => {
    requests.push([url, init.redirect])
    return Response.json({ count: 3 })
  })
  let jobs = open()
  const options = { id: 'one', delayMs: 1000, source: 'news' }
  assert.throws(() => jobs.schedule({ ...options, source: 'unknown' }), /INVALID_ARGUMENT/)
  jobs.schedule(options)
  assert.throws(() => jobs.schedule(options), /BUSY/)
  jobs.schedule({ id: 'other', delayMs: 1000 })
  jobs.cancel({ id: 'other' })
  jobs.stop()
  jobs = open()
  t.mock.timers.tick(1000)
  await tick()
  assert.deepEqual(requests, [['https://example.org/news', 'error']])
  assert.equal(jobs.get(options).state, 'completed')
  assert.deepEqual(jobs.get(options).data, { count: 3 })
  assert.equal(jobs.get({ id: 'other' }).state, 'cancelled')
  jobs.remove(options)
  jobs.schedule(options)
  jobs.stop()
  config.backgroundJobs.news = 'https://example.org/other'
  jobs = open()
  t.mock.timers.tick(1500)
  await tick()
  assert.equal(requests.length, 1)
  assert.equal(jobs.get(options).state, 'failed')
  jobs.stop()
})

test('desktop background jobs reject oversized or invalid responses and do not revive cancelled work', async t => {
  const { createJobs } = createRequire(import.meta.url)('../templates/desktop/lib/jobs.js')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-jobs-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let finish
  const sources = { large: 'https://example.org/large', invalid: 'https://example.org/invalid', slow: 'https://example.org/slow' }
  const jobs = createJobs(root, { environment: 'test', backgroundJobs: sources }, url => {
    if (url === sources.large) return Response.json({ body: 'x'.repeat(33000) })
    if (url === sources.invalid) return Response.json([1,2])
    return new Promise(resolve => { finish = resolve })
  })
  for (const source of Object.keys(sources)) jobs.schedule({ id: source, source, delayMs: 1000 })
  t.mock.timers.tick(1000)
  await tick()
  assert.equal(jobs.get({ id: 'large' }).state, 'failed')
  assert.equal(jobs.get({ id: 'invalid' }).state, 'failed')
  assert.throws(() => jobs.remove({ id: 'slow' }), /BUSY/)
  jobs.cancel({ id: 'slow' })
  jobs.remove({ id: 'slow' })
  jobs.schedule({ id: 'slow', delayMs: 1000 })
  finish(Response.json({ old: true }))
  await tick()
  assert.equal(jobs.get({ id: 'slow' }).state, 'scheduled')
  jobs.stop()
})

test('cancelling a queued permission request prevents a late consent from opening a system prompt', async t => {
  let accept, prompts = 0
  await host(t, { Permissions: { check: () => ({ camera: 'prompt' }), request() { prompts++ } },
    ShellDialogs: { confirm: () => new Promise(resolve => { accept = resolve }) } },
  { permissions: ['camera'], plugins: [{ name: 'ShellDialogs', methods: ['confirm'] }] })
  const controller = new AbortController()
  const pending = shell.call('access.ensure', { names: ['camera'], rationale: '相机' }, { signal: controller.signal })
  await tick()
  controller.abort()
  await assert.rejects(pending, { code: 'CANCELLED' })
  accept({ confirmed: true })
  await tick()
  assert.equal(prompts, 0)
})

test('a damaged job registry cannot block desktop startup or silently replace existing records', t => {
  const { registerRuntime } = createRequire(import.meta.url)('../templates/desktop/lib/runtime.js')
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-jobs-'))
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }))
  const file = path.join(userData, 'appshell-jobs-test.json')
  fs.writeFileSync(file, 'truncated')
  const runtime = { capabilities: ['backgroundJobs'], plugins: [], environment: 'test' }
  const handlers = new Map()
  registerRuntime({ userData, config: { runtime }, guard: { handle: (name, handler) => handlers.set(name, handler) } })
  assert.equal(handlers.get('appshell:runtime:getInfo')(), runtime)
  assert.throws(() => handlers.get('appshell:jobs:list')(), /STORAGE_ERROR/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'truncated')
})
