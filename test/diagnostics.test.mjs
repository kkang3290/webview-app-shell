import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { parseConfig } from '../src/config.mjs'
import { runtimePlan } from '../src/plugins.mjs'
import { appShellConfigJava } from '../src/android.mjs'
import { appShellConfigSwift } from '../src/ios.mjs'

const require = createRequire(import.meta.url)
const config = JSON.parse(fs.readFileSync(new URL('../examples/basic/appshell.config.json', import.meta.url)))
const diagnostics = { startupTimeoutMs: 12000, readiness: 'auto' }

test('diagnostics are opt-in and validate readiness, timeout bounds and unknown fields', () => {
  assert.equal(runtimePlan(parseConfig(config, '.'), 'android').diagnostics, undefined)
  const enabled = parseConfig({ ...config, diagnostics }, '.')
  for (const platform of ['ios', 'android', 'desktop']) assert.deepEqual(runtimePlan(enabled, platform).diagnostics, diagnostics)
  assert.equal(runtimePlan(enabled, 'harmony').diagnostics, undefined)
  for (const value of [{ readiness: 'after-load' }, { startupTimeoutMs: 100 }, { startupTimeoutMs: 120001 },
    { startupTimeoutMs: 8150.5 }, { autoReload: true }]) {
    assert.throws(() => parseConfig({ ...config, diagnostics: { ...diagnostics, ...value } }, '.'), /diagnostics/)
  }
  const env = { name: 'test' }
  assert.match(appShellConfigJava(enabled, env), /STARTUP_TIMEOUT_MS = 12000/)
  assert.match(appShellConfigSwift(enabled, env), /startupTimeoutMs = 12000/)
})

test('the shared probe distinguishes invisible shells, meaningful text, media, manual readiness and hidden tabs', async () => {
  const { startupProbe } = await import('../src/diagnostics.mjs')
  const rect = { width: 30, height: 30, top: 0, left: 0, bottom: 30, right: 30 }
  function node(tagName, options = {}) {
    return { tagName, style: {}, childNodes: [], nodeType: 1, getBoundingClientRect: () => rect, ...options }
  }
  const body = node('BODY')
  const root = node('DIV')
  body.childNodes = [root]
  const document = { body, readyState: 'complete', visibilityState: 'visible',
    createRange() { return { selectNodeContents() {}, getBoundingClientRect: () => rect } } }
  const probe = (readiness = 'auto') => vm.runInNewContext(startupProbe({ readiness }),
    { document, innerWidth: 400, innerHeight: 600, getComputedStyle: n => n.style })
  document.URL = 'about:blank'
  assert.equal(probe(), 'timeout')
  document.URL = 'https://localhost/'
  assert.equal(probe(), 'blank')
  root.childNodes.push({ nodeType: 3, nodeValue: '用户内容' })
  assert.equal(probe(), 'content')
  root.style.opacity = '0'
  assert.equal(probe(), 'blank')
  root.style.opacity = '1'
  root.childNodes = [node('SCRIPT'), node('IMG', { naturalWidth: 0 })]
  document.URL = 'about:blank'
  assert.equal(probe(), 'timeout')
  document.URL = 'https://localhost/'
  assert.equal(probe(), 'blank')
  root.childNodes.push(node('CANVAS'))
  assert.equal(probe(), 'content')
  assert.equal(probe('manual'), 'timeout')
  document.visibilityState = 'hidden'
  assert.equal(probe(), 'hidden')
  document.visibilityState = 'visible'
  document.readyState = 'loading'
  assert.equal(probe(), 'timeout')
})

async function desktop(t, readiness = 'auto') {
  const { createDiagnostics } = require('../templates/desktop/lib/diagnostics.js')
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-startup-'))
  const handlers = new Map()
  const guard = { handle(key, fn) { handlers.set(key, fn) } }
  const config = { startupProbe: 'probe', runtime: { appId: 'com.test.app', platform: 'desktop', version: '1.2.3', build: 0,
    environment: 'test', diagnostics: { ...diagnostics, readiness }, plugins: [], secret: 'do not log' } }
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isVisible: () => true,
    isMinimized: () => false, webContents: new EventEmitter(), show() {} })
  const wc = win.webContents
  const choices = [], prompts = [], copies = [], retries = []
  wc.executeJavaScript = async () => 'blank'
  const restart = () => createDiagnostics({ userData, guard, config })
  const monitor = restart()
  monitor.attach(win, { dialog: { showMessageBox: async (_, options) => {
    prompts.push(options)
    return { response: choices.shift() ?? 2 }
  } }, clipboard: { writeText: value => copies.push(value) }, retry: () => retries.push(true) })
  const call = (method, windowId = 'main') => handlers.get('appshell:diagnostics:' + method)({}, { windowId })
  const navigation = () => wc.emit('did-start-navigation', {
    url: 'https://example.org/?private=user', isMainFrame: true, isSameDocument: false,
  })
  t.after(async () => {
    win.emit('closed')
    await call('getReport')
    fs.rmSync(userData, { recursive: true, force: true })
  })
  return { wc, win, navigation, prompts, copies, choices, retries, call, restart }
}

test('desktop recovers a blank page on user request, limits logs, persists them, and never logs URLs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wc, navigation, prompts, copies, choices, retries, call, restart } = await desktop(t)
  const flush = () => new Promise(resolve => setImmediate(resolve))
  navigation()
  wc.emit('did-finish-load')
  choices.push(1, 0)
  t.mock.timers.tick(12000)
  await flush()
  assert.equal(copies.length, 1)
  assert.equal(JSON.parse(copies[0]).events.at(-1).event, 'blank')
  assert.doesNotMatch(copies[0], /private|do not log/)
  assert.equal(prompts.length, 2)
  assert.equal(retries.length, 1)
  for (let i = 0; i < 80; i++) navigation()
  await call('markReady')
  await call('markReady')
  t.mock.timers.tick(18000)
  await flush()
  const report = await call('getReport')
  assert.equal(report.events.length, 64)
  assert.equal(report.events.filter(e => e.event === 'ready').length, 1)
  assert.equal(prompts.length, 2)
  restart()
  assert.deepEqual(await call('getReport'), report)
  await call('clear')
  assert.deepEqual((await call('getReport')).events, [])
  await assert.rejects(async () => call('clear', 'panel'), /main/)
})

test('desktop ignores aborted and subframe errors and invalidates a hung probe on navigation or late readiness', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wc, navigation, prompts, call, retries } = await desktop(t)
  const flush = () => new Promise(resolve => setImmediate(resolve))
  wc.executeJavaScript = () => new Promise(() => {})
  navigation()
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', '', true)
  wc.emit('did-fail-load', {}, -102, 'error', '', false)
  t.mock.timers.tick(12000)
  navigation()
  t.mock.timers.tick(5000)
  await call('markReady')
  t.mock.timers.tick(13000)
  await flush()
  assert.equal(prompts.length, 0)
  navigation()
  t.mock.timers.tick(12000)
  t.mock.timers.tick(3000)
  await flush()
  assert.equal(prompts.length, 1)
  assert.equal(retries.length, 0)
  assert.ok((await call('getReport')).events.some(e => e.event === 'unresponsive'))
  wc.emit('render-process-gone', {}, { reason: 'crashed' })
  await flush()
  assert.equal(prompts.length, 2)
  assert.equal(retries.length, 0)
})

test('desktop uses the main-frame navigation event and dismisses a pending dialog after late readiness', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wc, prompts, call } = await desktop(t)
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  assert.equal((await call('getReport')).events.length, 1)
  t.mock.timers.tick(12000)
  await Promise.resolve()
  assert.equal(prompts.length, 1)
  const confirm = call('markReady')
  assert.equal(prompts[0].signal.aborted, true)
  await confirm
})

test('a hidden desktop window receives a fresh deadline on restore', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wc, win, navigation, prompts, call } = await desktop(t)
  navigation()
  win.emit('minimize')
  t.mock.timers.tick(50000)
  win.emit('restore')
  t.mock.timers.tick(11000)
  assert.equal(prompts.length, 0)
  wc.executeJavaScript = async () => 'content'
  t.mock.timers.tick(1000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await call('getReport')).events.at(-1).event, 'content')
  assert.equal(prompts.length, 0)
})

test('a slow document is reported as timeout and a visible late load dismisses the recovery prompt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { wc, navigation, prompts, call, retries } = await desktop(t)
  navigation()
  t.mock.timers.tick(12000)
  await Promise.resolve()
  wc.executeJavaScript = async () => 'content'
  wc.emit('did-finish-load')
  await new Promise(resolve => setImmediate(resolve))
  const report = await call('getReport')
  assert.equal(prompts.length, 1)
  assert.ok(report.events.some(e => e.event === 'timeout'))
  assert.ok(!report.events.some(e => e.event === 'blank'))
  assert.equal(report.events.at(-1).event, 'content')
  assert.equal(retries.length, 0)
})

test('desktop distinguishes renderer crashes from other exits across restart', async t => {
  const { wc, navigation, call, restart } = await desktop(t)
  navigation()
  wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 15 })
  const report = await call('getReport')
  assert.ok(report.events.some(entry => entry.event === 'renderer_crash'))
  assert.ok(!JSON.stringify(report).includes('exitCode'))
  restart()
  assert.ok((await call('getReport')).events.some(entry => entry.event === 'renderer_crash'))
})
