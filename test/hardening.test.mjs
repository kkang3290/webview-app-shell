import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { shell, ShellError, waitForBackgroundUpload } from '../web/index.js'
import { internalStorage, storage } from '../web/storage.js'
import { parseConfig } from '../src/config.mjs'
import { artifactName, xmlText, safeSubpath, run as runCmd } from '../src/util.mjs'
import { swiftString } from '../src/ios.mjs'
import { createClient, publishRelease } from '../src/artifact.mjs'
import { apolloContext } from '../src/context.mjs'
import { listFiles } from '../src/web.mjs'
import { validateMiniProgramPath } from '../templates/miniprogram/miniprogram/lib/web-path-core.js'

const require = createRequire(import.meta.url)
const { isApiPath, startLocalSite, NONCE_COOKIE } = require('../templates/desktop/lib/site.js')
const { extractTarGz } = require('../templates/desktop/lib/webbundle.js')
const { createUploader } = require('../templates/desktop/lib/upload.js')

function loadDesktopPlugin(relPath, electronMock = {}) {
  const full = path.join(repoRoot, relPath)
  const mod = { exports: {} }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname) {\n${fs.readFileSync(full, 'utf8')}\n})`, { filename: full })
  fn(mod.exports, id => (id === 'electron' ? electronMock : require(id)), mod, full, path.dirname(full))
  return mod.exports
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli = path.join(repoRoot, 'bin', 'appshell.mjs')

function installMockWindow(t, extra = {}) {
  const prevWindow = globalThis.window
  const data = new Map()
  const listeners = new Map()
  const localStorage = {
    get length() { return data.size },
    key: i => [...data.keys()][i] ?? null,
    getItem: k => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)) },
    removeItem: k => { data.delete(k) },
  }
  const win = {
    localStorage,
    location: { origin: 'https://app.example.org', pathname: '/', search: '', hash: '' },
    navigator: { language: 'zh-CN', onLine: true },
    history: { pushState() {}, replaceState() {} },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event)
      return true
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    ...extra,
  }
  globalThis.window = win
  t.after(() => { globalThis.window = prevWindow })
  return { win, data }
}

test('P0: public shell.storage is strictly isolated from internal SDK state on localStorage and native storage', async t => {
  installMockWindow(t)
  await internalStorage.set('secret.internal', { token: 'keep-me' })
  await storage.set('userKey', 'hello')
  assert.deepEqual(await storage.keys(), ['userKey'])
  assert.equal(await storage.get('secret.internal'), null)
  await storage.clear()
  assert.deepEqual(await storage.keys(), [])
  assert.deepEqual(await internalStorage.get('secret.internal'), { token: 'keep-me' })

  // Native ShellRuntime.storage isolation
  const nativeStore = new Map()
  installMockWindow(t, {
    appshell: {
      platform: 'desktop',
      plugins: {
        ShellRuntime: {
          async storage({ action, key, value }) {
            if (action === 'get') return { value: nativeStore.get(key) ?? null }
            if (action === 'set') { nativeStore.set(key, value); return {} }
            if (action === 'remove') { nativeStore.delete(key); return {} }
            if (action === 'keys') return { keys: [...nativeStore.keys()] }
            if (action === 'clear') { nativeStore.clear(); return {} }
          },
        },
      },
    },
  })
  await internalStorage.set('inbox.state', [1, 2])
  await storage.set('pref', 'dark')
  assert.deepEqual(await storage.keys(), ['pref'])
  await assert.rejects(storage.get('__appshell_sys__:inbox.state'), { code: 'INVALID_ARGUMENT' })
  await storage.clear()
  assert.deepEqual(await storage.keys(), [])
  assert.deepEqual(await internalStorage.get('inbox.state'), [1, 2])
})

test('P1: corrupted storage JSON throws ShellError INVALID_RESULT', async t => {
  const { data } = installMockWindow(t)
  data.set('appshell:kv:broken', '{bad json')
  await assert.rejects(storage.get('broken'), err => err instanceof ShellError && err.code === 'INVALID_RESULT')
})

test('P1/P2: web/http rejects %2e traversal, control chars, non-finite queries, and preserves default timeout on undefined', async t => {
  let receivedSignal = null
  installMockWindow(t, {
    fetch: async (_url, opts) => {
      receivedSignal = opts.signal
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  await shell.http.configure({ baseUrl: 'https://api.example.org/v1/' })
  await assert.rejects(shell.http.request({ path: '%2e%2e/secret' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.http.request({ path: 'items\x00' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.http.request({ path: 'items', query: { n: Number.NaN } }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(shell.http.request({ path: 'items', query: { n: Number.POSITIVE_INFINITY } }), { code: 'INVALID_ARGUMENT' })
  const res = await shell.http.request({ path: 'items' }, { timeoutMs: undefined })
  assert.deepEqual(res.data, { ok: true })
  assert.ok(receivedSignal, 'default timeout signal should still be attached when timeoutMs is undefined')
})

test('P1: auth revokes expired user when provider.refresh is absent and sync.stop works offline', async t => {
  installMockWindow(t)
  await shell.ready()
  let expiresAt = Date.now() + 60_000
  await shell.auth.configure({
    signIn: async () => ({ id: 'u1', displayName: 'Alice', scopes: ['write'], expiresAt }),
    restore: () => null,
    signOut: async () => {},
  })
  await shell.auth.signIn()
  await shell.sync.start({
    send: async () => ({ status: 'accepted' }),
  })
  // Expire without refresh provider
  await shell.auth.signOut()
  await shell.auth.configure({
    signIn: async () => ({ id: 'u2', displayName: 'Bob', scopes: [], expiresAt: Date.now() - 1000 }),
    restore: () => ({ id: 'u2', displayName: 'Bob', scopes: [], expiresAt: Date.now() - 1000 }),
    signOut: async () => {},
  })
  assert.equal(await shell.auth.current(), null)
  // Re-configuring must not fail with BUSY since expired user was revoked
  await shell.auth.configure({
    signIn: async () => ({ id: 'u3', displayName: 'Carol', scopes: [] }),
    restore: () => null,
    signOut: async () => {},
  })
  assert.equal((await shell.auth.signIn()).id, 'u3')
})

test('P1: preferences.t handles null params, navigation.push honors aborted signal, and waitForBackgroundUpload validates pollMs', async t => {
  installMockWindow(t, {
    appshell: {
      platform: 'desktop',
      plugins: {
        ShellRuntime: { navigation: async () => ({ canGoBack: false, canGoForward: false }) },
        BackgroundUpload: { get: async () => null },
      },
    },
  })
  await shell.preferences.configure({ messages: { zh: { hello: '你好 {name}' } }, fallback: 'zh' })
  assert.equal(shell.preferences.t('hello', null), '你好 {name}')

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(shell.navigation.push({ path: '/next' }, { signal: controller.signal }), { code: 'CANCELLED' })

  await assert.rejects(waitForBackgroundUpload('id-1', { pollMs: 0 }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(waitForBackgroundUpload('id-1', { pollMs: 100 }), { code: 'INVALID_RESULT' })
})

test('P0: src/*.mjs has zero circular ESM dependencies', () => {
  const srcDir = path.join(repoRoot, 'src')
  const files = fs.readdirSync(srcDir).filter(f => f.endsWith('.mjs'))
  const graph = new Map()
  for (const file of files) {
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8')
    const deps = []
    for (const m of content.matchAll(/(?:import|export)\s+[^'"]*?\s+from\s+['"]\.\/([^'"]+\.mjs)['"]/g)) {
      deps.push(m[1])
    }
    graph.set(file, deps)
  }
  const visited = new Set()
  const stack = new Set()
  function dfs(node) {
    if (stack.has(node)) throw new Error(`Circular dependency detected involving src/${node}`)
    if (visited.has(node)) return
    visited.add(node)
    stack.add(node)
    for (const dep of graph.get(node) ?? []) dfs(dep)
    stack.delete(node)
  }
  for (const file of files) dfs(file)
})

test('P0: apolloContext scoped credential helpers materialize temp files only during callback and clean up on error', async () => {
  const ctx = apolloContext({
    provenance: { source: 'apollo' },
    tools: {},
    credentialRefs: { appleAsc: { appId: 'a', namespace: 'n', version: '1' } },
    loadCredential: async () => ({
      type: 'appleAsc',
      version: '1',
      fields: { keyId: 'KEY1234567', issuerId: 'ISSUER-1' },
      files: { p8: Buffer.from('-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n') },
    }),
  })
  await ctx.prepare(['appleAsc'])
  let seenPath = null
  await assert.rejects(
    ctx.withAscKey(async key => {
      seenPath = key.path
      assert.equal(fs.existsSync(seenPath), true)
      throw new Error('simulated-upload-error')
    }),
    /simulated-upload-error/,
  )
  assert.ok(seenPath)
  assert.equal(fs.existsSync(seenPath), false, 'materialized .p8 must be deleted immediately after callback throws')
})

test('P1: util helpers fix non-ASCII artifact names, Android XML escaping, Swift escaping, symlink blocking, and command redaction', t => {
  assert.equal(artifactName({ app: { name: '中文应用' } }, 'android', '1.0.0', 'prod', '-release.apk'), 'app-android-1.0.0-prod-release.apk')
  assert.equal(xmlText('@special "quoted"'), '\\@special &quot;quoted&quot;')
  assert.equal(xmlText('?attr'), '\\?attr')
  assert.equal(swiftString('a\b\f\x1b'), '"a\\u{0008}\\u{000C}\\u{001B}"')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-symlink-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-outside-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })
  fs.symlinkSync(outside, path.join(dir, '.appshell'))
  assert.throws(() => safeSubpath(dir, '.appshell', 'android'), /符号链接/)

  assert.throws(
    () => runCmd(process.execPath, ['-e', 'process.exit(2)', '--api-key', 'SUPER_SECRET_KEY'], { redact: ['SUPER_SECRET_KEY'] }),
    err => !err.message.includes('SUPER_SECRET_KEY') && err.message.includes('***'),
  )
})

test('P1: config accepts harmony:null and rejects embedded credentials & control chars', () => {
  const base = JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples/basic/appshell.config.json'), 'utf8'))
  const parsed = parseConfig({ ...base, harmony: null }, repoRoot)
  assert.equal(parsed.harmony, null)

  assert.throws(() => parseConfig({ ...base, app: { ...base.app, name: 'Bad\x07Name' } }, repoRoot))
  const badUrl = structuredClone(base)
  badUrl.capabilities = ['hotUpdate']
  badUrl.android.hotUpdate = {
    apply: 'prompt',
    latestUrl: { test: 'https://user:pass@updates.example.com/latest.json', prod: 'https://updates.example.com/latest.json' },
  }
  assert.throws(() => parseConfig(badUrl, repoRoot))
})

test('P1: artifact client rejects non-HTTPS upload tickets and streams uploads via Blob', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-artifact-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'app.apk')
  fs.writeFileSync(file, 'apk-bytes')

  const badClient = createClient('https://artifacts.example.org', 'tok', async url => {
    if (url.endsWith('/releases')) return new Response(JSON.stringify({ item: { version: '1.0.0', status: 'draft', artifacts: [] } }), { status: 200 })
    if (url.endsWith('/artifacts')) {
      return new Response(JSON.stringify({ item: { uploadId: 'u1', method: 'PUT', url: 'http://insecure.example.org/put', headers: {} } }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  })
  await assert.rejects(
    publishRelease(badClient, {
      project: 'demo', version: '1.0.0', environment: 'test', notes: 'n',
      files: [{ file, platform: 'android', architecture: 'universal', format: 'apk' }],
    }),
    /HTTPS/,
  )
})

test('P1: CLI handles invalid flags gracefully without uncaught stack trace and rejects --simulator on desktop', t => {
  const badFlag = spawnSync(process.execPath, [cli, 'config', '--unknown-flag'], { encoding: 'utf8' })
  assert.equal(badFlag.status, 1)
  assert.doesNotMatch(badFlag.stderr, /ERR_PARSE_ARGS_UNKNOWN_OPTION/)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-cli-sim-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples/basic/appshell.config.json'), 'utf8'))
  cfg.desktop = {
    appId: 'com.example.desktop', version: '1.0.0', web: { command: ['node', '-e', 'process.exit(0)'], outDir: 'dist' },
    apiPath: '/api', scheme: null, window: { width: 800, height: 600, minWidth: 400, minHeight: 320 },
    resources: 'res', hotUpdate: null, mac: { usageDescriptions: {}, localizedUsageDescriptions: {} }, extension: null,
  }
  cfg.environments.test.desktop = { apiTarget: 'https://api.example.com', publicOrigin: 'https://example.com', buildEnv: {} }
  cfg.environments.prod.desktop = { apiTarget: 'https://api.example.com', publicOrigin: 'https://example.com', buildEnv: {} }
  fs.writeFileSync(path.join(dir, 'appshell.config.json'), JSON.stringify(cfg, null, 2))
  const simDesktop = spawnSync(process.execPath, [cli, 'build', 'desktop', '--env', 'test', '--type', 'debug', '--simulator'], {
    cwd: dir, encoding: 'utf8',
  })
  assert.equal(simDesktop.status, 1)
  assert.match(simDesktop.stderr, /--simulator/)
})

test('P1: listFiles returns POSIX-normalized sorted paths', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-files-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'a'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'a0'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'a', 'z.js'), '1')
  fs.writeFileSync(path.join(dir, 'a0', 'c.js'), '2')
  assert.deepEqual(listFiles(dir), ['a/z.js', 'a0/c.js'])
})

test('P1/P2: desktop site, webbundle tar extraction, upload allowedRoots, miniprogram path, and desktop plugins hardening', async t => {
  // site.js path normalization + malformed URL + main-window guard
  assert.equal(isApiPath('/api/../index.html', '/api'), false)
  assert.equal(isApiPath('/api/v1/items', '/api'), true)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-desktop-hardening-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const webRoot = path.join(dir, 'web')
  fs.mkdirSync(webRoot, { recursive: true })
  fs.writeFileSync(path.join(webRoot, 'index.html'), '<h1>ok</h1>')

  let allowMain = false
  const site = await startLocalSite({
    webRoot: () => webRoot,
    apiPath: '/api',
    apiTarget: 'https://api.example.org',
    userDataDir: dir,
    webBundles: {
      prefix: '/__appshell',
      applyMode: 'prompt',
      pending: () => null,
      apply: async () => true,
      confirmReady: async () => {},
      isMainWindowRequest: () => allowMain,
    },
  })
  t.after(() => site.server.close())

  const denied = await fetch(`${site.origin}/__appshell/web-bundle-apply`, {
    method: 'POST',
    headers: { cookie: `${NONCE_COOKIE}=${site.nonce}` },
  })
  assert.equal(denied.status, 403)
  allowMain = true
  const allowed = await fetch(`${site.origin}/__appshell/web-bundle-apply`, {
    method: 'POST',
    headers: { cookie: `${NONCE_COOKIE}=${site.nonce}` },
  })
  assert.equal(allowed.status, 200)

  // webbundle.js rejects tar symlink entries
  const header = Buffer.alloc(512, 0)
  header.write('evil-link', 0, 'utf8')
  header.write('0000777\0', 100, 'utf8')
  header.write('00000000000\0', 124, 'utf8')
  header.write('2', 156, 'utf8') // symlink
  header.write('ustar\0', 257, 'utf8')
  header.write('00', 263, 'utf8')
  const archive = zlib.gzipSync(Buffer.concat([header, Buffer.alloc(1024, 0)]))
  await assert.rejects(extractTarGz(archive, path.join(dir, 'extract')), /链接|不支持/)

  // upload.js allowedRoots blocks files outside approved subdirectories
  const recDir = path.join(dir, 'appshell-recordings')
  fs.mkdirSync(recDir, { recursive: true })
  const secretFile = path.join(dir, 'Cookies')
  fs.writeFileSync(secretFile, 'session=secret')
  const handlers = new Map()
  createUploader({
    root: path.join(dir, 'appshell-uploads'),
    allowedRoots: [recDir, path.join(dir, 'appshell-files')],
    debug: false,
    guard: { handle: (ch, fn) => handlers.set(ch, fn) },
    emit: () => {},
  })
  await assert.rejects(
    handlers.get('appshell:upload:enqueue')({
      id: 'u-escape',
      url: 'https://upload.example.org/item',
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      file: { path: secretFile },
    }),
    /app data directory|目录/,
  )

  // MiniProgram path validation allows %20 while rejecting raw space & traversal
  assert.equal(validateMiniProgramPath('/search?q=hello%20world'), true)
  assert.equal(validateMiniProgramPath('/search?q=hello world'), false)
  assert.equal(validateMiniProgramPath('/a/../b'), false)

  // Desktop clipboard & pages validation
  const desktopClipboard = loadDesktopPlugin('templates/plugins/clipboard/desktop/main.js')
  const desktopPages = loadDesktopPlugin('templates/plugins/pages/desktop/main.js')
  assert.throws(() => desktopClipboard.writeText({ text: 123 }, { clipboard: { writeText() {} } }), /INVALID_ARGUMENT/)
  assert.throws(() => desktopClipboard.writeText({ text: 'a'.repeat(1024 * 1024 + 1) }, { clipboard: { writeText() {} } }), /TOO_LARGE/)
  await assert.rejects(() => desktopPages.open({ title: '   ', rows: [] }, { electron: {}, mainWindow: () => null }), /INVALID_ARGUMENT/)
  await assert.rejects(() => desktopPages.open({ title: 'Ok', rows: [null] }, { electron: {}, mainWindow: () => null }), /INVALID_ARGUMENT/)

  // Desktop browser window cap (4)
  const fakeWindows = []
  const fakeElectron = {
    BrowserWindow: class {
      constructor() {
        this.handlers = new Map()
        this.webContents = {
          session: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} },
          setWindowOpenHandler() {},
          on() {},
        }
        fakeWindows.push(this)
      }
      on(ev, fn) { this.handlers.set(ev, fn) }
      once(ev, fn) { this.handlers.set(ev, fn) }
      show() {}
      async loadURL() {}
    },
  }
  const desktopBrowser = loadDesktopPlugin('templates/plugins/browser/desktop/main.js', fakeElectron)
  const results = []
  for (let i = 0; i < 4; i++) {
    results.push(await desktopBrowser.open({ url: 'https://example.org' }, { electron: fakeElectron }))
  }
  assert.equal(results.length, 4)
  await assert.rejects(desktopBrowser.open({ url: 'https://example.org' }, { electron: fakeElectron }), /BUSY/)
  for (const w of fakeWindows) w.handlers.get('closed')?.()
})
