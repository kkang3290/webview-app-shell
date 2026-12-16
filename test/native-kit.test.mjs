import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseConfig } from '../src/config.mjs'
import { runtimePlan } from '../src/plugins.mjs'
import { iosLayout } from '../src/ios.mjs'
import { shell } from '../web/index.js'

const app = () => JSON.parse(fs.readFileSync(new URL('../examples/basic/appshell.config.json', import.meta.url)))
const ids = ['biometrics', 'camera', 'clipboard', 'location', 'photos', 'scanner', 'share']
const builtinIds = [...ids, 'browser', 'dialogs', 'downloads', 'files', 'pages', 'secure-storage'].sort()
const cli = fileURLToPath(new URL('../bin/appshell.mjs', import.meta.url))
const methods = {
  ShellPages: ['open'], ShellDialogs: ['alert', 'confirm', 'choose'], ShellSecureStorage: ['isAvailable', 'get', 'set', 'remove'],
  ShellDownloads: ['enqueue', 'get', 'list', 'pause', 'resume', 'cancel', 'remove'],
  ShellBrowser: ['open'], LocalFiles: ['save', 'read', 'list', 'remove', 'stat', 'rename', 'preview'],
  ShellCamera: ['takePhoto'], ShellPhotos: ['pick'], ShellScanner: ['scan'],
  ShellLocation: ['getCurrentPosition'], ShellClipboard: ['readText', 'writeText'],
  ShellBiometrics: ['isAvailable', 'authenticate'], ShellShare: ['open'],
}

test('bundled plugin catalog works outside a project, only requested platforms and plugins are assembled', () => {
  const output = execFileSync(process.execPath, [cli, 'plugin', 'list'], { cwd: path.dirname(process.execPath), encoding: 'utf8', stdio: 'pipe' })
  const catalog = JSON.parse(output)
  assert.deepEqual(catalog.map(p => p.id), builtinIds.map(id => 'builtin:' + id))
  const config = app()
  config.plugins = catalog.map(p => p.id)
  config.permissions = ['camera', 'location']
  config.ios.usageDescriptions = { NSCameraUsageDescription: '拍照扫码', NSFaceIDUsageDescription: '本地确认',
    NSLocationWhenInUseUsageDescription: '单次定位' }
  const parsed = parseConfig(config, '/example')
  for (const platform of ['ios', 'android']) {
    const plan = runtimePlan(parsed, platform)
    assert.deepEqual(Object.fromEntries(plan.plugins.map(p => [p.name, p.methods])), methods)
    assert.ok(!JSON.stringify(plan).includes('templates/'))
  }
  assert.deepEqual(runtimePlan(parsed, 'desktop').plugins.map(p => p.name), ['ShellBrowser', 'ShellClipboard', 'ShellDialogs', 'ShellDownloads', 'LocalFiles', 'ShellPages', 'ShellPhotos', 'ShellSecureStorage'])
  const layout = iosLayout([], config.permissions, [], parsed)
  for (const { dir, file } of layout.pluginFiles) assert.ok(fs.existsSync(path.join(dir, file)))
  assert.equal(layout.pluginClasses.length, builtinIds.length)
  assert.deepEqual(runtimePlan(parseConfig(app(), '/example'), 'android').plugins, [])
})

test('camera, location and Face ID declarations are explicit, the system picker needs no library access', () => {
  const parse = plugins => parseConfig({ ...app(), plugins }, '/example')
  for (const permission of ['camera', 'scanner', 'location']) {
    assert.throws(() => parse(['builtin:' + permission]), /显式声明权限/)
  }
  assert.throws(() => parse(['builtin:biometrics']), /NSFaceIDUsageDescription/)
  assert.doesNotThrow(() => parse(['builtin:photos']))
  assert.throws(() => parse(['builtin:clipboard', 'builtin:clipboard']), /重复/)
  assert.throws(() => parse(['builtin:../echo']), /未知内置插件/)
  const android = app()
  android.ios = null
  android.plugins = ['builtin:biometrics']
  assert.doesNotThrow(() => parseConfig(android, '/example'))
})

function mockHost(t, implementations) {
  const calls = []
  const plugins = { ShellRuntime: { getInfo: () => ({ bridgeVersion: 1,
    plugins: Object.keys(implementations).map(name => ({ name, version: '1.0.0', methods: Object.keys(implementations[name]) })) }) } }
  for (const [name, handlers] of Object.entries(implementations)) {
    plugins[name] = Object.fromEntries(Object.entries(handlers).map(([key, handle]) => [key, data => {
      calls.push({ name, key, data })
      return handle(data)
    }]))
  }
  globalThis.window = { Capacitor: { getPlatform: () => 'ios', Plugins: plugins } }
  t.after(() => { delete globalThis.window })
  return calls
}

test('optional methods require the host manifest, unsupported features reject and ready never opens a device', async t => {
  const calls = mockHost(t, { ShellCamera: { takePhoto() {} }, ShellClipboard: { readText: () => ({ text: 'hello' }) } })
  assert.equal(shell.supports('camera'), false)
  await shell.ready({ required: ['camera.takePhoto', 'clipboard.readText'] })
  assert.equal(calls.length, 0)
  assert.equal(shell.supports('camera'), true)
  assert.equal(shell.supports('clipboard.writeText'), false)
  assert.equal(shell.supports('scanner'), false)
  await assert.rejects(shell.scanner.scan(), { code: 'UNSUPPORTED' })
  assert.equal(await shell.clipboard.readText(), 'hello')
  assert.equal(await shell.call('clipboard.readText'), 'hello')
  await assert.rejects(shell.ready({ required: ['photos.pick'] }), { code: 'MISSING_CAPABILITY' })
})

test('camera and picker return image Blobs, sharing preserves bytes, errors and limits', async t => {
  const picture = { data: 'AAH/', mimeType: 'image/jpeg' }
  const calls = mockHost(t, {
    ShellCamera: { takePhoto: () => picture }, ShellPhotos: { pick: () => picture },
    ShellShare: { open: () => ({ presented: true }) },
  })
  await shell.ready()
  const photo = await shell.camera.takePhoto()
  assert.equal(photo.type, 'image/jpeg')
  assert.deepEqual(new Uint8Array(await photo.arrayBuffer()), Uint8Array.of(0, 1, 255))
  assert.equal((await shell.call('photos.pick')).size, 3)
  assert.deepEqual(await shell.share.open({ text: '分享', image: photo }), { presented: true })
  assert.deepEqual(calls.at(-1).data, { text: '分享', ...picture })
  await assert.rejects(shell.share.open({ image: new Blob([new Uint8Array(10485761)], { type: 'image/png' }) }), { code: 'TOO_LARGE' })
  await assert.rejects(shell.share.open({ url: 'file:///x' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.share.open({}), { code: 'INVALID_ARGUMENT' })
  assert.equal(calls.length, 3)
  picture.mimeType = 'text/html'
  await assert.rejects(shell.photos.pick(), { code: 'INVALID_RESULT' })
})

test('validation is identical on dynamic and typed calls, cancellations propagate without retry', async t => {
  const calls = mockHost(t, {
    ShellClipboard: { writeText() {} },
    ShellBiometrics: { isAvailable: () => ({ available: false }), authenticate: () => { throw { code: 'CANCELLED' } } },
    ShellLocation: { getCurrentPosition: x => x },
    ShellScanner: { scan: () => ({ text: 'https://example.com', format: 'QR_CODE' }) },
  })
  await shell.ready()
  await assert.rejects(shell.call('location.getCurrentPosition', { timeoutMs: -1 }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.biometrics.authenticate({ reason: '' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.clipboard.writeText(2), { code: 'INVALID_ARGUMENT' })
  assert.equal(calls.length, 0)
  await shell.clipboard.writeText('测试')
  assert.deepEqual(calls.at(-1).data, { text: '测试' })
  assert.deepEqual(await shell.location.getCurrentPosition(), { timeoutMs: 15000, enableHighAccuracy: false })
  assert.equal((await shell.scanner.scan()).format, 'QR_CODE')
  assert.equal((await shell.biometrics.isAvailable()).available, false)
  await assert.rejects(shell.biometrics.authenticate({ reason: '确认' }), { code: 'CANCELLED' })
  assert.equal(calls.length, 5)
})

test('timing out while reading a Blob never launches the share sheet later', async t => {
  const calls = mockHost(t, { ShellShare: { open: () => ({ presented: true }) } })
  await shell.ready()
  const image = new Blob(['x'], { type: 'image/png' })
  let release
  image.arrayBuffer = () => new Promise(resolve => { release = resolve })
  await assert.rejects(shell.share.open({ image }, { timeoutMs: 5 }), { code: 'TIMEOUT' })
  release(new ArrayBuffer(1))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 0)
})

test('runtime demo exposes the native kit without running user actions on startup', async () => {
  const root = fileURLToPath(new URL('../examples/runtime/', import.meta.url))
  const config = parseConfig(JSON.parse(fs.readFileSync(path.join(root, 'appshell.config.json'))), root)
  const names = runtimePlan(config, 'android').plugins.map(p => p.name)
  for (const name of Object.keys(methods)) assert.ok(names.includes(name))
  const page = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  assert.match(page, /src="\.\/kit.js"/)
  const script = fs.readFileSync(path.join(root, 'kit.js'), 'utf8')
  for (const id of ids) assert.ok(script.includes('shell.' + id + '.'))
  const actions = [...page.matchAll(/data-action="([^"]+)"/g)].map(([, action]) => ({ dataset: { action } }))
  const controls = {}
  const document = { querySelectorAll: () => actions, querySelector: key => controls[key] ??= {} }
  let reads = 0
  const api = { ready: async () => ({}), supports: name => name === 'clipboard.readText',
    clipboard: { async readText() { reads++; return '点击后才读' } } }
  vm.runInNewContext(script.replace(/import .* from .*\n/, ''), { document, shell: api, t: key => key })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 0)
  const read = actions.find(b => b.dataset.action === 'clipboard.readText')
  assert.equal(read.hidden, false)
  assert.equal(actions.find(b => b.dataset.action === 'camera.takePhoto').hidden, true)
  await read.onclick()
  assert.equal(reads, 1)
})
