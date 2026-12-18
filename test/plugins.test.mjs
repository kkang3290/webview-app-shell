import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseConfig } from '../src/config.mjs'
import { shell } from '../web/index.js'

const cli = fileURLToPath(new URL('../bin/appshell.mjs', import.meta.url))
const require = createRequire(import.meta.url)
const fixture = () => JSON.parse(fs.readFileSync(new URL('../examples/basic/appshell.config.json', import.meta.url)))

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-plugins-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const config = fixture()
  config.plugins = ['plugins/echo']
  const plugin = { schemaVersion: 1, name: 'Echo', version: '1.2.3', bridgeVersion: 1, permissions: [], methods: ['echo'],
    platforms: { desktop: {} } }
  function write(file, data) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  write('plugins/echo/desktop/main.js', 'exports.echo = input => ({ reply: input.text.toUpperCase() })')
  const save = () => {
    write('plugins/echo/plugin.json', plugin)
    write('appshell.config.json', config)
  }
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, '--env', 'test'], {
    encoding: 'utf8', cwd: root, stdio: 'pipe',
  })
  return { root, plugin, config, write, save, run }
}

test('plugin plans include only supported targets and public method descriptions', t => {
  const { save, run } = project(t)
  save()
  assert.deepEqual(JSON.parse(run('capabilities', 'desktop')).plugins, [
    { name: 'Echo', version: '1.2.3', methods: ['echo'] },
  ])
  assert.deepEqual(JSON.parse(run('capabilities', 'android')).plugins, [])
})

test('plugin conflicts, unsupported protocols and unapproved permissions fail before building', t => {
  const { config, root, plugin, save } = project(t)
  for (const [bad, error] of [
    [{ name: 'Push' }, /保留/], [{ methods: ['echo', 'echo'] }, /重复/],
    [{ methods: ['constructor'] }, /方法/], [{ permissions: ['camera'] }, /camera/],
    [{ platforms: { desktop: { startup: 'yes' } } }, /startup/],
    [{ bridgeVersion: 9 }, /bridgeVersion/], [{ platforms: { ios: { className: 'Foo' } } }, /ios/],
  ]) {
    const clean = structuredClone(plugin)
    Object.assign(plugin, bad)
    save()
    assert.throws(() => parseConfig(config, root), error)
    Object.assign(plugin, clean)
  }
  config.plugins.push('plugins/echo')
  save()
  assert.throws(() => parseConfig(config, root), /重复/)
})

test('desktop build exposes declared methods through preload and persists storage across restarts', async t => {
  const { root, config, save, write, run } = project(t)
  config.plugins.push('builtin:files', 'builtin:clipboard', 'builtin:photos', 'builtin:browser', 'builtin:downloads', 'builtin:dialogs')
  write('plugins/echo/desktop/main.js', `
    exports.echo = input => ({ reply: input.text.toUpperCase() })
    exports.onShellStart = () => { throw new Error('Only opted-in plugins may start automatically') }
  `)
  config.diagnostics = { startupTimeoutMs: 6000, readiness: 'manual' }
  config.desktop = { appId: 'com.example.desktop', version: '1.1.0', apiPath: '/api', resources: 'icons',
    web: { command: ['node', 'build.mjs'], outDir: 'dist' }, scheme: 'example', hotUpdate: null,
    window: { width: 900, height: 600, minWidth: 400, minHeight: 320 }, extension: null,
    mac: { usageDescriptions: {}, localizedUsageDescriptions: {} } }
  for (const env of Object.values(config.environments)) {
    env.appUpdate = { desktop: { manifestUrl: 'https://release.invalid/app.json', storeUrl: 'https://store.invalid/app' } }
    env.desktop = { apiTarget: 'https://api.example.com', publicOrigin: 'https://example.com', buildEnv: {} }
  }
  save()
  write('icons/icon.png', '')
  write('package.json', { version: '1.0.0' })
  write('build.mjs', "import fs from 'node:fs';fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','hello')")
  write('.gitignore', '.appshell/\ndist/\n')
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
  run('prebuild', 'desktop')
  const dir = path.join(root, '.appshell/desktop')
  write('.appshell/desktop/node_modules/electron/index.js', `
    let last = ''
    exports.clipboard = { readText: () => last, writeText: value => { last = value } }
    exports.dialog = { showOpenDialog: async () => ({ canceled: true }) }
    exports.BrowserWindow = { getFocusedWindow: () => null }
    exports.shell = {
      openPath: async file => { exports.preview = file; return '' },
      openExternal: async url => { exports.opened = url }
    }
  `)
  const { dialog } = require(path.join(dir, 'node_modules/electron'))
  const runtime = require(path.join(dir, 'lib/runtime.js'))
  const configData = JSON.parse(fs.readFileSync(path.join(dir, 'appshell.json')))
  const handlers = new Map()
  const restart = () => {
    handlers.clear()
    runtime.registerRuntime({ guard: { handle: (key, fn) => handlers.set(key, fn) }, config: configData, userData: root })
  }
  restart()
  assert.ok(fs.existsSync(path.join(root, 'appshell-downloads')))
  const navigation = handlers.get('appshell:runtime:navigation')
  assert.equal(typeof navigation, 'function')
  let back = 0
  const sender = { navigationHistory: {
    // An unactivated pushState entry is still a valid destination even when Chromium would skip it.
    canGoBack: () => false, canGoForward: () => false,
    getActiveIndex: () => 1, length: () => 2, goToIndex(index) { assert.equal(index, 0); back++ },
  } }
  assert.equal((await navigation({ action: 'state' }, { sender })).canGoForward, false)
  assert.equal((await navigation({ action: 'back' }, { sender })).performed, true)
  assert.equal((await navigation({ action: 'forward' }, { sender })).performed, false)
  assert.equal(back, 1)
  const w = {}
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  const electron = { contextBridge: { exposeInMainWorld: (key, value) => { w[key] = value } },
    ipcRenderer: { on() {}, invoke: async (key, value) => handlers.get(key)(value, { windowId: 'main' }) } }
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'preload.js'), 'utf8'), {
    require: name => name === 'electron' ? electron : undefined,
    navigator: {}, process: { platform: 'darwin', argv: [] }, console,
  })
  const { createDiagnostics } = require(path.join(dir, 'lib/diagnostics.js'))
  createDiagnostics({ config: configData, guard: { handle: (key, fn) => handlers.set(key, fn) }, userData: root })
  const info = await shell.ready({ required: ['diagnostics.getReport'] })
  assert.equal((await shell.diagnostics.getReport()).readiness, 'manual')
  assert.equal(info.version, '1.1.0')
  const native = require(path.join(dir, 'node_modules/electron'))
  let dismiss
  dialog.showMessageBox = options => {
    assert.deepEqual(options.buttons, ['5 s', '10 s', '取消'])
    assert.equal(options.defaultId, options.cancelId)
    return new Promise(resolve => { dismiss = () => resolve({ response: options.cancelId }) })
  }
  const choosing = shell.dialogs.choose({ title: '间隔', choices: ['5 s', '10 s'] })
  await assert.rejects(shell.dialogs.alert({ title: '等待' }), { code: 'BUSY' })
  dismiss()
  assert.deepEqual(await choosing, { index: null })
  dialog.showMessageBox = async options => ({ response: options.defaultId })
  assert.deepEqual(await shell.dialogs.confirm({ title: '继续？' }), { confirmed: false })
  assert.deepEqual(await shell.dialogs.alert({ title: '完成' }), { confirmed: true })
  assert.deepEqual(await shell.downloads.list(), [])
  await shell.call('appUpdate.open', { url: 'https://ignored.invalid' })
  assert.equal(native.opened, 'https://store.invalid/app')
  await shell.clipboard.writeText('仅测试')
  assert.equal(await shell.clipboard.readText(), '仅测试')
  await assert.rejects(shell.photos.pick(), { code: 'CANCELLED' })
  write('spoofed.jpg', 'abc')
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(root, 'spoofed.jpg')] })
  await assert.rejects(shell.photos.pick(), { code: 'UNSUPPORTED' })
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00])
  write('fixture.jpg', jpegBytes)
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(root, 'fixture.jpg')] })
  const picked = await shell.photos.pick()
  assert.equal(picked.type, 'image/jpeg')
  assert.deepEqual(Buffer.from(await picked.arrayBuffer()), jpegBytes)
  fs.truncateSync(path.join(root, 'fixture.jpg'), 10485761)
  await assert.rejects(shell.photos.pick(), { code: 'TOO_LARGE' })
  assert.deepEqual(await shell.call('Echo.echo', { text: 'works' }), { reply: 'WORKS' })
  assert.equal(shell.supports('files.save'), true)
  const saved = await shell.files.save({ name: 'sample.txt', data: new Blob(['中文']) })
  assert.equal(fs.readFileSync(saved.path, 'utf8'), '中文')
  assert.deepEqual(await shell.files.preview('sample.txt'), { presented: true })
  assert.equal(native.preview, saved.path)
  await assert.rejects(shell.files.preview('app.exe'), { code: 'UNSUPPORTED' })
  assert.deepEqual(await shell.files.list(), ['sample.txt'])
  assert.equal(await (await shell.files.read('sample.txt')).text(), '中文')
  const meta = await shell.files.stat('sample.txt')
  assert.equal(meta.size, 6)
  assert.ok(meta.modifiedAt > 0)
  await shell.files.save({ name: 'occupied.txt', data: 'keep' })
  await assert.rejects(shell.files.rename({ name: 'sample.txt', to: 'occupied.txt' }), { code: 'ALREADY_EXISTS' })
  assert.equal(await (await shell.files.read('occupied.txt')).text(), 'keep')
  await shell.files.remove('occupied.txt')
  await shell.call('files.rename', { name: 'sample.txt', to: 'moved.txt' })
  assert.deepEqual(await shell.files.list(), ['moved.txt'])
  assert.equal((await shell.call('files.stat', { name: 'moved.txt' })).size, 6)
  await assert.rejects(shell.files.rename({ name: 'moved.txt', to: '../escape' }), { code: 'INVALID_ARGUMENT' })
  await shell.files.remove('moved.txt')
  await assert.rejects(shell.files.stat('moved.txt'), { code: 'NOT_FOUND' })
  assert.deepEqual(await shell.files.list(), [])
  await assert.rejects(shell.files.save({ name: '../dir', data: 'hi' }), { code: 'INVALID_ARGUMENT' })
  await shell.storage.set('theme', 'dark')
  restart()
  assert.equal(await shell.storage.get('theme'), 'dark')
  await shell.storage.clear()
  assert.equal(await shell.storage.get('theme'), null)
})

test('the sample plugin is assembled into a separate Android library alongside a business extension', t => {
  const { config, root, run, write } = project(t)
  fs.cpSync(new URL('../examples/runtime/', import.meta.url), root, { recursive: true, filter: file => !file.endsWith('.appshell') })
  config.android.extension = { dir: 'business', plugins: [], dependencies: [], repositories: [], manifestPlaceholders: {} }
  write('business/src/main/AndroidManifest.xml', '<manifest/>')
  write('appshell.config.json', { ...config, web: { ...config.web, command: ['node', 'build.mjs'] } })
  write('.gitignore', '.appshell/\ndist/\n')
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
  const env = { ...process.env, APPSHELL_EXAMPLE_SDK: fileURLToPath(new URL('../web/', import.meta.url)) }
  execFileSync(process.execPath, [cli, 'prebuild', 'android', '--env', 'test'], { cwd: root, env })
  const dir = path.join(root, '.appshell/android/android')
  assert.ok(fs.existsSync(path.join(dir, 'appshell-extension/src/main/AndroidManifest.xml')))
  assert.ok(fs.existsSync(path.join(dir, 'plugin-Echo/src/main/java/com/example/echo/EchoPlugin.java')))
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'appshell.json')))
  assert.deepEqual(data.pluginModules.map(m => m.module), ['plugin-Echo'])
  assert.deepEqual(JSON.parse(run('capabilities', 'ios')).plugins[0].methods, ['echo'])
})

test('iOS build plans keep independent plugin sources in the app target and bind native identity', async () => {
  const { iosLayout } = await import('../src/ios.mjs')
  const { runtimeInfo } = await import('../src/plugins.mjs')
  const root = fileURLToPath(new URL('../examples/runtime/', import.meta.url))
  const config = parseConfig(JSON.parse(fs.readFileSync(path.join(root, 'appshell.config.json'))), root)
  const layout = iosLayout(config.capabilities, config.permissions, ['Business.swift'], config)
  assert.ok(layout.sources.includes('EchoPlugin.swift'))
  assert.ok(layout.sources.includes('ShellRuntimePlugin.swift'))
  assert.ok(layout.sources.includes('ShellDiagnosticsPlugin.swift'))
  assert.equal(config.diagnostics.readiness, 'auto')
  assert.ok(layout.sources.includes('Business.swift'))
  assert.throws(() => iosLayout([], [], ['EchoPlugin.swift'], config), /同名/)
  assert.equal(runtimeInfo(config, 'ios', { name: 'test' }).appId, 'org.appshell.runtimeexample')
})

test('a disabled target fails with a config diagnostic before running web commands', t => {
  const { config, save, run } = project(t)
  delete config.ios
  save()
  assert.throws(() => run('prebuild', 'ios'), /没有配置 ios/)
})

test('plugin add validates the full project before modifying a local config and never overwrites on failure', t => {
  const { config, root, save, run } = project(t)
  delete config.plugins
  save()
  const file = path.join(root, 'appshell.config.json')
  const read = () => fs.readFileSync(file, 'utf8')
  const original = read()
  assert.throws(() => run('plugin', 'add', 'missing'), /plugin.json/)
  assert.equal(read(), original)
  run('plugin', 'add', 'plugins/echo')
  const saved = read()
  assert.deepEqual(JSON.parse(saved).plugins, ['plugins/echo'])
  assert.throws(() => run('plugin', 'add', 'plugins/echo'), /重复/)
  assert.equal(read(), saved)
  assert.throws(() => run('plugin', 'add', 'builtin:scanner'), /显式声明权限 camera/)
  assert.equal(read(), saved)
  run('plugin', 'add', 'builtin:photos')
  assert.deepEqual(JSON.parse(read()).plugins, ['plugins/echo', 'builtin:photos'])
  assert.deepEqual(JSON.parse(run('capabilities', 'android')).plugins.map(p => p.name), ['ShellPhotos'])
})

test('plugin create emits a standalone three-platform plugin without overwriting or registering it', t => {
  const { root, save, run } = project(t)
  save()
  const create = name => run('plugin', 'create', name)
  for (const name of ['../Bad', 'Push', 'ShellDialogs', 'Echo', 'bad']) assert.throws(() => create(name))
  create('LabelPrinter')
  const dir = 'plugins/LabelPrinter'
  const spec = JSON.parse(fs.readFileSync(path.join(root, dir, 'plugin.json')))
  assert.equal(spec.name, 'LabelPrinter')
  assert.equal(spec.platforms.ios.className, 'LabelPrinterPlugin')
  assert.deepEqual(JSON.parse(run('capabilities', 'android')).plugins, [])
  run('plugin', 'add', dir)
  for (const platform of ['desktop', 'android', 'ios']) {
    assert.deepEqual(JSON.parse(run('capabilities', platform)).plugins.at(-1),
      { name: 'LabelPrinter', version: '1.0.0', methods: ['echo'] })
  }
  const entry = path.join(root, dir, 'desktop/main.js')
  assert.deepEqual(require(entry).echo({ text: 'hello' }), { text: 'hello' })
  fs.writeFileSync(entry, 'custom')
  assert.throws(() => create('LabelPrinter'))
  assert.equal(fs.readFileSync(entry, 'utf8'), 'custom')
})
