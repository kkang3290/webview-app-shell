import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { parseConfig } from '../src/config.mjs'
import { buildWebBundle, publish } from '../src/publish.mjs'
import { credentialsFor } from '../src/source.mjs'
import { shell } from '../web/index.js'

const { startWebBundleUpdater, parseLatest } = createRequire(import.meta.url)('../templates/desktop/lib/webbundle.js')
const compatibility = { minShellVersion: '1.0.9', maxShellVersion: '1.1.0', bridgeVersion: 1 }
function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-updates-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function config() {
  const fixture = JSON.parse(fs.readFileSync(new URL('../examples/basic/appshell.config.json', import.meta.url)))
  const hot = { apply: 'prompt', compatibility, rollout: 25,
    latestUrl: Object.fromEntries(Object.keys(fixture.environments).map(key => [key, 'https://updates.example.org/latest'])) }
  fixture.capabilities = ['hotUpdate']
  fixture.android.hotUpdate = hot
  fixture.ios.hotUpdate = { ...hot, bundleAppId: 'com.example.shared' }
  return fixture
}
test('per-platform update configuration rejects invalid or ambiguous release rules', () => {
  assert.doesNotThrow(() => parseConfig(config(), '.'))
  for (const invalid of [{ rollout: -1 }, { rollout: 101 }, { rollout: 0.5 }, { compatibility: { minShellVersion: '1' } },
    { compatibility: { maxShellVersion: '1.0.2', minShellVersion: '1.0.10' } },
    { compatibility: { bridgeVersion: 2 } }, { compatibility: { minVersion: '1.0.1' } }]) {
    const c = config()
    Object.assign(c.android.hotUpdate, invalid)
    assert.throws(() => parseConfig(c, '.'), /hotUpdate/)
  }
})

test('CLI builds separate mobile zip files, latest descriptors and iOS artifact dry-run without Apple signing', async t => {
  const root = project(t)
  const raw = config()
  raw.web.command = ['node', 'build.mjs']
  raw.web.outDir = 'dist'
  raw.web.version = { packageJson: 'package.json' }
  raw.ios.version = '1.0.10'
  raw.release = { artifactService: 'https://artifacts.example.org', artifactProject: 'example' }
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"2.3.4"}')
  fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n.appshell/\n')
  fs.writeFileSync(path.join(root, 'build.mjs'), "import fs from 'node:fs';fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.html',process.env.APPSHELL_PLATFORM)")
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
  const parsed = parseConfig(raw, root)
  const env = { name: 'test', buildEnv: {}, artifactEnvironment: 'test' }
  for (const platform of ['android', 'ios']) {
    const result = buildWebBundle(parsed, env, platform)
    const manifest = JSON.parse(execFileSync('unzip', ['-p', result.file, 'appshell-build.json']))
    assert.equal(manifest.platform, platform)
    assert.equal(manifest.appId, platform === 'ios' ? raw.ios.hotUpdate.bundleAppId : raw.android.applicationId)
    assert.equal(manifest.app.version, platform === 'ios' ? raw.ios.version : raw.app.version)
    assert.deepEqual(manifest.compatibility, compatibility)
    const latest = JSON.parse(fs.readFileSync(result.file + '.latest.json'))
    assert.equal(latest.version, '2.3.4')
    assert.equal(latest.rollout, 25)
    assert.deepEqual(latest.compatibility, compatibility)
    assert.equal(decodeURIComponent(latest.url), '/' + path.basename(result.file))
  }
  assert.deepEqual(credentialsFor('publish', 'ios', { kind: 'webbundle' }), ['artifact'])
  const { plan } = await publish(parsed, env, { platform: 'ios', kind: 'webbundle', dryRun: true })
  assert.equal(plan.files[0].platform, 'ios-webbundle')
  if (process.env.APPSHELL_TEST_SWIFT === '1') {
    const runner = path.join(root, 'verify-swift')
    execFileSync('swiftc', ['templates/ios/swift/hotUpdate/BundleState.swift', 'templates/ios/swift/hotUpdate/ShellZip.swift',
      'test/updates.swift', '-o', runner])
    execFileSync(runner, [plan.files[0].file, root])
    assert.equal(fs.readFileSync(path.join(root, 'ios-unpacked/index.html'), 'utf8'), 'ios')
  }
})

function desktop(t, apply = 'prompt') {
  const root = project(t)
  const bakedRoot = path.join(root, 'embedded')
  fs.mkdirSync(bakedRoot)
  const entry = { schemaVersion: 1, appId: 'com.example.app', environment: 'test', sourceDirty: false, sourceCommit: 'a'.repeat(40),
    platform: 'desktop', webVersion: '1.0.0', app: { version: '1.0.10' } }
  fs.writeFileSync(path.join(bakedRoot, 'appshell-build.json'), JSON.stringify(entry))
  let latest, archive, downloads = 0, updater
  const options = { bakedRoot, userDataDir: root, appId: entry.appId, environment: entry.environment, apiTarget: 'https://example.org',
    apply, poll: false, log() {}, fetchLatestImpl: async () => latest,
    downloadImpl: async url => {
      downloads++
      return url.endsWith('.sha256') ? Buffer.from(crypto.createHash('sha256').update(archive).digest('hex')) : archive
    } }
  const start = async () => { updater = await startWebBundleUpdater(options); return updater }
  async function release(version, patch = {}, metadata = {}) {
    const dir = path.join(root, 'dist')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'index.html'), version)
    fs.writeFileSync(path.join(dir, 'appshell-build.json'), JSON.stringify({ ...entry, webVersion: version, ...patch }))
    archive = execFileSync('tar', ['--format', 'ustar', '-czf', '-', '-C', dir, '.'])
    latest = { version, url: '/bundle.tar.gz', ...metadata }
    return updater.checkNow()
  }
  return { start, release, root, options, downloads: () => downloads }
}

test('rollout and compatibility gate downloads, malformed rules fail closed and legacy descriptors still work', async t => {
  const { start, release, downloads, options } = desktop(t)
  const updater = await start()
  assert.equal(await release('1.0.1', {}, { rollout: 0 }), 'deferred')
  assert.equal(await release('1.0.1', {}, { compatibility: { minShellVersion: '1.0.11' } }), 'incompatible')
  assert.equal(downloads(), 0)
  for (const value of [null, '20', -1, 100.1, 101]) {
    assert.equal(parseLatest(Buffer.from(JSON.stringify({ version: '1.0.1', url: '/bundle', rollout: value }))), null)
  }
  assert.equal(await release('1.0.1', { compatibility: { maxShellVersion: '1.0.9' } }), 'rejected')
  assert.equal(await release('1.0.1', { compatibility: { bridgeVersion: 2 } }), 'rejected')
  assert.equal(await release('1.0.1', { webVersion: '1.0.2' }), 'rejected')
  assert.equal(await release('1.0.1', { compatibility }, { rollout: 100 }), 'installed')
  assert.ok(updater.pending())
  assert.equal(await release('1.0.1', {}, { rollout: 0 }), 'deferred')
  assert.equal(updater.pending(), null)
  const state = path.join(options.userDataDir, 'appshell-webbundles/state.json')
  const bucket = JSON.parse(fs.readFileSync(state)).bucket
  assert.ok(Number.isInteger(bucket) && bucket >= 0 && bucket < 100)
  await start()
  assert.equal(await release('1.0.1', {}, { rollout: bucket }), 'deferred')
  assert.equal(await release('1.0.1', {}, { rollout: bucket + 1 }), 'installed')
  assert.equal(JSON.parse(fs.readFileSync(state)).bucket, bucket)
})

test('confirmed history survives restart and manual rollback blocks superseded builds', async t => {
  const { start, release, root } = desktop(t)
  let u = await start()
  for (const n of [1, 2, 3, 4, 5]) {
    assert.equal(await release('1.0.' + n), 'installed')
    assert.equal(await u.apply(), true)
    await u.confirmReady()
  }
  u = await start()
  assert.deepEqual(u.history().history, ['1.0.4', '1.0.3', '1.0.2'])
  assert.equal(fs.existsSync(path.join(root, 'appshell-webbundles/1.0.1')), false)
  await assert.rejects(u.rollback('1.0.1'))
  assert.equal(u.activeVersion(), '1.0.5')
  await release('1.0.6')
  assert.deepEqual(await u.rollback('1.0.3'), { version: '1.0.3' })
  assert.equal(u.pending(), null)
  u = await start()
  assert.equal(u.activeVersion(), '1.0.3')
  assert.equal(await release('1.0.5'), 'known-bad')
  assert.equal(await release('1.0.4'), 'known-bad')
  assert.equal((await u.rollback('baked')).version, '1.0.0')
  assert.equal((await start()).activeVersion(), '1.0.0')
})

test('failed next-launch update falls back to latest verified bundle or baked when files disappeared', async t => {
  const { start, release } = desktop(t, 'next-launch')
  await start()
  await release('1.0.1')
  let u = await start()
  await u.confirmReady()
  await release('1.0.2')
  u = await start()
  assert.equal(u.activeVersion(), '1.0.2')
  u = await start()
  assert.equal(u.activeVersion(), '1.0.1')
  assert.equal(u.history().confirmed, true)
  assert.ok(u.history().blocked.includes('1.0.2'))
  await release('1.0.3')
  const previous = u.currentWebRoot()
  await start()
  fs.rmSync(previous, { recursive: true })
  assert.equal((await start()).activeVersion(), '1.0.0')
})

test('SDK exposes the update lifecycle without confirming automatically', async t => {
  const calls = []
  const methods = ['check', 'history', 'rollback', 'pending', 'notifyReady']
  globalThis.window = { appshell: { platform: 'desktop', plugins: { WebBundleUpdater:
    Object.fromEntries(methods.map(name => [name, data => calls.push([name, data])])) } } }
  t.after(() => { delete globalThis.window })
  await shell.ready({ required: methods.map(m => 'hotUpdate.' + m) })
  await shell.hotUpdate.check()
  await shell.hotUpdate.history()
  await shell.hotUpdate.rollback({ version: 'baked' })
  assert.deepEqual(calls.map(([name]) => name), ['check', 'history', 'rollback'])
  assert.deepEqual(calls[2][1], { version: 'baked' })
})

test('runtime example enables on-demand updates without polling or automatically activating a release', () => {
  const input = JSON.parse(fs.readFileSync(new URL('../examples/runtime/appshell.config.json', import.meta.url)))
  assert.ok(input.capabilities.includes('hotUpdate'))
  for (const target of ['ios', 'android']) assert.equal(input[target].hotUpdate.apply, 'prompt')
})

test('desktop preload connects checks, history and main-window rollback through IPC', async t => {
  const { registerBundleHandlers } = createRequire(import.meta.url)('../templates/desktop/lib/webbundle.js')
  const { runInNewContext } = await import('node:vm')
  const handlers = new Map()
  const { start, release } = desktop(t)
  const bundles = await start()
  let reloads = 0
  const guard = { handle: (name, fn) => handlers.set(name, fn) }
  const mainWindow = () => ({ isDestroyed: () => false, webContents: { reload() { reloads++ } } })
  const config = { appVersion: '1.0.10', hotUpdate: { apply: 'prompt' } }
  assert.equal(typeof registerBundleHandlers, 'function')
  registerBundleHandlers({ guard, config, bundles, mainWindow })
  const w = {}
  globalThis.window = w
  t.after(() => { delete globalThis.window })
  const electron = { contextBridge: { exposeInMainWorld: (name, api) => { w[name] = api } },
    ipcRenderer: { on() {}, invoke: async (name, data) => handlers.get(name)(data ?? {}, { windowId: 'main' }) } }
  runInNewContext(fs.readFileSync(new URL('../templates/desktop/preload.js', import.meta.url), 'utf8'), {
    require: () => electron, process: { argv: ['--appshell-capabilities=hotUpdate'] }, navigator: {}, console,
  })
  await release('1.1.0')
  assert.equal((await shell.hotUpdate.check()).status, 'already-installed')
  assert.equal((await shell.hotUpdate.pending()).pending.version, '1.1.0')
  assert.equal((await shell.hotUpdate.activate({ version: '1.2.0' })).ok, false)
  assert.equal((await shell.hotUpdate.activate()).ok, true)
  await shell.hotUpdate.notifyReady()
  assert.equal((await shell.hotUpdate.history()).active, '1.1.0')
  await assert.rejects(async () => handlers.get('appshell:webbundle:rollback')({}, { windowId: 'panel' }), /main/)
  assert.equal((await shell.hotUpdate.rollback()).version, '1.0.0')
  await new Promise(r => setImmediate(r))
  assert.equal(reloads, 2)
})

test('the demo confirms only the rendered update and displays local version history', async () => {
  const { runInNewContext } = await import('node:vm')
  const html = fs.readFileSync(new URL('../examples/runtime/index.html', import.meta.url), 'utf8')
  const code = html.split('<script type="module">')[1].split('</script>')[0].replace(/import .* from .*\n/, '')
  const controls = {}
  const order = []
  const api = {
    ready: async () => ({}), supports: name => name.startsWith('hotUpdate.'),
    device: { getInfo() {} }, network: { getStatus() {} }, storage: { get() {}, set() {} },
    hotUpdate: {
      history() { return { active: '1.2.3', baked: '1.0.0', confirmed: false, history: ['1.2.2'] } },
      notifyReady() { order.push('confirmed') },
    },
  }
  const document = { querySelector(id) { return controls[id] ??= {} } }
  const frame = run => { assert.ok(controls.pre.textContent); order.push('frame'); run() }
  runInNewContext(code, { shell: api, t: key => key, document, requestAnimationFrame: frame, console })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(order.indexOf('confirmed') > 0)
  await controls['#updates'].onclick()
  assert.match(controls.pre.textContent, /1\.2\.2/)
})

test('pipeline builds and hashes both mobile bundles before publishing and never releases on build failure', async t => {
  const root = project(t)
  const raw = config()
  raw.web.command = ['node', 'build.mjs']
  raw.web.outDir = 'dist'
  raw.web.version = { packageJson: 'package.json' }
  raw.release = { artifactService: 'https://artifacts.example.org', artifactProject: 'example' }
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"2.3.4"}')
  fs.writeFileSync(path.join(root, 'appshell.config.json'), JSON.stringify(raw))
  fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n.appshell/\n')
  fs.writeFileSync(path.join(root, 'build.mjs'), "import fs from 'node:fs';fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.html',process.env.APPSHELL_PLATFORM)")
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
  const cli = path.resolve('bin/appshell.mjs')
  const run = (...args) => execFileSync(process.execPath, [cli, 'pipeline', '--env', 'test', '--target', 'android:webbundle', ...args],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  assert.throws(() => run('--target', 'android:webbundle'), /重复/)
  assert.throws(() => run('--execute', '--dry-run'), /execute/)
  run('--target', 'ios:webbundle')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.appshell/out/pipeline-test.json')))
  assert.equal(manifest.mode, 'dry-run')
  assert.deepEqual(manifest.targets.map(x => x.target), ['android:webbundle', 'ios:webbundle'])
  for (const item of manifest.targets) {
    assert.equal(item.status, 'verified')
    const file = item.files[0]
    const data = fs.readFileSync(path.join(root, '.appshell/out', file.name))
    assert.equal(file.sha256, crypto.createHash('sha256').update(data).digest('hex'))
  }
  const { executePipeline } = await import('../src/pipeline.mjs')
  const sent = []
  const options = { root: path.join(root, '.appshell/out'), environment: 'test', targets: ['android:webbundle', 'ios:webbundle'],
    mode: 'candidate', send: target => sent.push(target) }
  await assert.rejects(executePipeline({ ...options, build(target) {
    if (target.startsWith('ios')) throw Error('build failed')
    return { files: [path.join(options.root, manifest.targets[0].files[0].name)] }
  } }), /build failed/)
  assert.deepEqual(sent, [])
  const result = await executePipeline({ ...options, build(target) {
    return { files: [path.join(options.root, manifest.targets.find(t => t.target === target).files[0].name)] }
  } })
  assert.deepEqual(sent, options.targets)
  assert.deepEqual(result.targets.map(item => item.status), ['published', 'published'])
})

test('all artifacts must still match their build hashes before the first dispatch', async t => {
  const { executePipeline } = await import('../src/pipeline.mjs')
  const root = project(t)
  const sent = []
  const targets = ['android:webbundle', 'ios:webbundle']
  const run = build => executePipeline({ root, environment: 'test', mode: 'stable', targets,
    build, send: target => sent.push(target) })
  const first = path.join(root, 'android.zip')
  const second = path.join(root, 'ios.zip')
  await assert.rejects(run(target => {
    if (target === targets[0]) {
      fs.writeFileSync(first, 'first')
      return { files: [first] }
    }
    fs.writeFileSync(first, 'other')
    fs.writeFileSync(second, 'second')
    return { files: [second] }
  }), /产物发生变化/)
  assert.deepEqual(sent, [])
  const report = JSON.parse(fs.readFileSync(path.join(root, 'pipeline-test.json')))
  assert.equal(report.targets[0].status, 'failed')
  assert.equal(fs.existsSync(path.join(root, 'pipeline-test.json.lock')), false)
})

test('file checksums cover partial blocks without reading an entire installation package into memory', async t => {
  const { sha256File, writeSha256 } = await import('../src/util.mjs')
  const file = path.join(project(t), 'large.apk')
  const bytes = crypto.randomBytes(2 * 1024 * 1024 + 13)
  const expected = crypto.createHash('sha256').update(bytes).digest('hex')
  fs.writeFileSync(file, bytes)
  const read = fs.readFileSync
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    assert.notEqual(target, file, 'hash file in chunks')
    return read(target, ...args)
  })
  assert.equal(writeSha256(file), expected)
  assert.equal(read(file + '.sha256', 'utf8'), expected + '  large.apk\n')
  fs.truncateSync(file)
  assert.equal(sha256File(file), crypto.createHash('sha256').digest('hex'))
})
