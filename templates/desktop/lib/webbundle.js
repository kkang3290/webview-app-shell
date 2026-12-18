'use strict'
// 桌面端 web 产物热更新（能力组 hotUpdate）。
//
// 前端有新版本时不重发安装包：主进程后台查最新的 desktop-webbundle → 下载 → 校验 sha256 → 解压到
// userData/appshell-webbundles/<版本>/ → 等页面点「启用」后切换本地站点的服务目录。
//
// 必须守住的三件事：
// 1. 热更包必须比安装包里烘进去的那版新：装了更新的安装包后旧热更包立刻作废。
// 2. 只接受同 appId、同环境、干净源码构建的包（包内 appshell-build.json），发错环境的包不会被装上。
// 3. 两阶段确认：切包后 confirmed=false，页面入口调 notifyReady（或 POST <前缀>/web-bundle-ready）才算确认；
//    连续启动未确认则回退最近确认的可用版本，最后回退内置产物。确认必须放在入口首次绘制后，不能放在登录后的页面里。

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const https = require('node:https')
const path = require('node:path')
const { Readable } = require('node:stream')
const zlib = require('node:zlib')

const MANIFEST_FILE = 'appshell-build.json'
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 30_000
const MAX_BOOT_ATTEMPTS = 2
const MAX_METADATA_BYTES = 64 * 1024
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
const MAX_DECOMPRESSED_BYTES = 150 * 1024 * 1024
const MAX_TAR_ENTRIES = 4096

const { atomicWrite } = require('./store')
const { isVersion, isNewerVersion, compatible } = require('./update-policy')
const validRollout = n => n === undefined || (Number.isInteger(n) && n >= 0 && n <= 100)

async function readManifest(dir) {
  try {
    const manifest = JSON.parse(await fsp.readFile(path.join(dir, MANIFEST_FILE), 'utf8'))
    return manifest && typeof manifest === 'object' ? manifest : null
  } catch {
    return null
  }
}

/** 目录能 serve（有 index.html），且清单与本应用、本环境一致、来自干净源码。 */
async function checkBundle(dir, { appId, environment, shellVersion, bridgeVersion = 1, version }) {
  try {
    if (!(await fsp.stat(path.join(dir, 'index.html'))).isFile()) return '缺少 index.html'
  } catch {
    return '缺少 index.html'
  }
  const manifest = await readManifest(dir)
  if (!manifest) return `缺少 ${MANIFEST_FILE}`
  if (manifest.schemaVersion !== 1 || manifest.platform !== 'desktop' ||
      !/^[0-9a-f]{40}$/i.test(manifest.sourceCommit ?? '')) return '清单来源不完整'
  if (version && manifest.webVersion !== version) return '版本不符'
  if (!compatible(manifest.compatibility, shellVersion, bridgeVersion)) return '外壳版本不兼容'
  if (manifest.appId !== appId) return `appId 不符（包里是 ${manifest.appId}）`
  if (manifest.environment !== environment) return `环境不符（包里是 ${manifest.environment}）`
  if (manifest.sourceDirty !== false) return '来自未提交的源码'
  if (!/^\d+\.\d+\.\d+$/.test(manifest.webVersion ?? '')) return 'webVersion 不是三段数字'
  return null
}

async function readState(file) {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function collect(stream, maxBytes = MAX_ARCHIVE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false
    const fail = error => {
      if (settled) return
      settled = true
      stream.destroy()
      reject(error)
    }
    stream.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        fail(new Error(`响应体超过限制（${maxBytes} 字节）`))
        return
      }
      chunks.push(chunk)
    })
    stream.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks, total))
    })
    stream.on('error', fail)
  })
}

function download(url, redirects = 0, maxBytes = MAX_ARCHIVE_BYTES) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return Promise.reject(new Error('下载地址无效'))
  }
  if (parsed.protocol !== 'https:') return Promise.reject(new Error('仅允许 https 下载地址'))
  return new Promise((resolve, reject) => {
    const req = https.get(parsed, res => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && res.headers.location && redirects < 3) {
        res.resume()
        let next
        try {
          next = new URL(res.headers.location, parsed)
        } catch {
          reject(new Error('重定向地址无效'))
          return
        }
        if (next.protocol !== 'https:') {
          reject(new Error('不允许重定向降级到非 https 地址'))
          return
        }
        resolve(download(next.toString(), redirects + 1, maxBytes))
        return
      }
      if (status !== 200) {
        res.resume()
        reject(new Error(`下载返回 ${status}`))
        return
      }
      const contentLength = Number(res.headers['content-length'])
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        res.resume()
        reject(new Error(`响应体超过限制（${maxBytes} 字节）`))
        return
      }
      collect(res, maxBytes).then(resolve, reject)
    })
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('下载超时')))
    req.on('error', reject)
  })
}

async function fetchSha256(url, get = download) {
  try {
    const body = get === download ? await download(url, 0, MAX_METADATA_BYTES) : await get(url)
    if (body.length > MAX_METADATA_BYTES) return null
    const token = body.toString('utf8').trim().split(/\s+/)[0] ?? ''
    return /^[0-9a-fA-F]{64}$/.test(token) ? token.toLowerCase() : null
  } catch {
    return null
  }
}

/** 契约：GET <apiTarget><apiPath><latestPath> 返回 protojson `{ version, url }`（缺省 = 空串 = 没有）。 */
function parseLatest(body) {
  let data
  try {
    data = JSON.parse(body.toString('utf8'))
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const field = key => (data[key] === undefined || data[key] === null ? '' : typeof data[key] === 'string' ? data[key] : null)
  const version = field('version')
  const url = field('url')
  if (!version || !url || !/^\d+\.\d+\.\d+$/.test(version)) return null
  if (!validRollout(data.rollout)) return null
  return { version, url, ...('rollout' in data ? { rollout: data.rollout } : {}),
    ...('compatibility' in data ? { compatibility: data.compatibility } : {}) }
}

function fetchLatest({ apiTarget, apiPath, latestPath }) {
  const url = new URL(`${apiPath}${latestPath}`, apiTarget)
  return new Promise(resolve => {
    const req = https.get(url, res => {
      if (res.statusCode !== 200) {
        res.resume()
        resolve(null)
        return
      }
      collect(res, MAX_METADATA_BYTES).then(body => resolve(parseLatest(body)), () => resolve(null))
    })
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('检查更新超时')))
    req.on('error', () => resolve(null))
  })
}

/** 绝对地址只认 https（完整性靠旁挂 sha256，传输层不再降级）；相对路径拼到 API 源上。 */
function resolveBundleUrl(raw, apiTarget) {
  if (raw.startsWith('/')) return new URL(raw, apiTarget).toString()
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

function readString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length)
  const end = slice.indexOf(0)
  return slice.subarray(0, end === -1 ? length : end).toString('utf8').trim()
}

function gunzipBounded(archive, maxBytes = MAX_DECOMPRESSED_BYTES) {
  return new Promise((resolve, reject) => {
    const source = Readable.from(function* () {
      for (let i = 0; i < archive.length; i += 65536) {
        yield archive.subarray(i, Math.min(i + 65536, archive.length))
      }
    }())
    const gunzip = zlib.createGunzip()
    const chunks = []
    let total = 0
    let settled = false
    const fail = error => {
      if (settled) return
      settled = true
      source.destroy()
      gunzip.destroy()
      reject(error)
    }
    source.on('error', fail)
    gunzip.on('error', fail)
    gunzip.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        fail(new Error(`解压后体积超过限制（${maxBytes} 字节）`))
        return
      }
      chunks.push(chunk)
    })
    gunzip.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks, total))
    })
    source.pipe(gunzip)
  })
}

/**
 * 极简 ustar 解包（发布端用 `tar --format=ustar` 打包）。遇到长名扩展（GNU 'L' / pax 'x' 'g'）
 * 或符号/硬链接条目（'1' / '2'）直接报错：静默跳过会得到一个缺文件的「成功」解压。条目越出目标目录也报错。
 */
async function extractTarGz(archive, destDir) {
  const tar = await gunzipBounded(archive, MAX_DECOMPRESSED_BYTES)
  await fsp.rm(destDir, { recursive: true, force: true })
  await fsp.mkdir(destDir, { recursive: true })
  const root = path.resolve(destDir)
  let offset = 0
  let entries = 0
  let totalBytes = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    if (++entries > MAX_TAR_ENTRIES) throw new Error(`tar 条目数量超过限制（${MAX_TAR_ENTRIES}）`)
    const name = readString(header, 0, 100)
    const prefix = readString(header, 345, 155)
    const fullName = prefix ? `${prefix}/${name}` : name
    const size = Number.parseInt(readString(header, 124, 12) || '0', 8)
    const type = String.fromCharCode(header[156] ?? 0)
    offset += 512
    if (Number.isNaN(size) || size < 0 || offset + size > tar.length) throw new Error(`tar 条目损坏：${fullName}`)
    if (type === '1' || type === '2') throw new Error(`tar 不允许链接条目（${type}）：${fullName}`)
    if (type === 'L' || type === 'x' || type === 'g') throw new Error(`tar 含不支持的扩展条目（${type}），发布端必须用 --format=ustar`)
    totalBytes += size
    if (totalBytes > MAX_DECOMPRESSED_BYTES) throw new Error(`解压后体积超过限制（${MAX_DECOMPRESSED_BYTES} 字节）`)
    const out = path.resolve(destDir, fullName)
    if (out !== root && !out.startsWith(root + path.sep)) throw new Error(`非法 tar 条目：${fullName}`)
    if (type === '5') await fsp.mkdir(out, { recursive: true })
    else if (type === '0' || type === '\0') {
      await fsp.mkdir(path.dirname(out), { recursive: true })
      await fsp.writeFile(out, tar.subarray(offset, offset + size))
    }
    offset += Math.ceil(size / 512) * 512
  }
}

/**
 * @param {{ bakedRoot: string, userDataDir: string, appId: string, environment: string,
 *   apiTarget: string, apiPath: string, latestPath: string, log?: (msg: string) => void,
 *   fetchLatestImpl?: Function, downloadImpl?: Function }} options
 */
async function startWebBundleUpdater(options) {
  const { bakedRoot, userDataDir, appId, environment } = options
  const log = options.log ?? (msg => console.log(`[appshell] ${msg}`))
  const getLatest = options.fetchLatestImpl ?? (() => fetchLatest(options))
  const get = options.downloadImpl ?? download
  const bundlesDir = path.join(userDataDir, 'appshell-webbundles')
  const stateFile = path.join(bundlesDir, 'state.json')
  const baked = await readManifest(bakedRoot)
  const bakedVersion = isVersion(baked?.webVersion) ? baked.webVersion : null
  const shellVersion = options.shellVersion ?? baked?.app?.version
  const bridgeVersion = options.bridgeVersion ?? 1
  const contract = { appId, environment, shellVersion, bridgeVersion }
  const original = await readState(stateFile)
  const versions = values => Array.isArray(values) ? [...new Set(values.filter(isVersion))] : []
  const bundle = version => ({ version, path: path.join(bundlesDir, version) })
  // 旧版 state.json 保存了绝对路径。每次只用版本号重建目录。
  let state = {
    bucket: Number.isInteger(original.bucket) && original.bucket >= 0 && original.bucket < 100
      ? original.bucket : crypto.randomInt(100),
    bad: versions(original.bad).slice(-20),
    history: versions(original.history).slice(0, 3),
    active: isVersion(original.active?.version) ? bundle(original.active.version) : null,
    installed: isVersion(original.installed?.version) ? bundle(original.installed.version) : null,
    confirmed: original.confirmed === true,
    attempts: Number.isInteger(original.attempts) ? original.attempts : 0,
  }
  const persist = () => atomicWrite(stateFile, JSON.stringify(state, null, 2))
  const current = () => state.active?.version ?? bakedVersion
  const valid = async version => isNewerVersion(version, bakedVersion) && !state.bad.includes(version) &&
    !(await checkBundle(bundle(version).path, { ...contract, version }))
  const pending = () => {
    const item = state.installed
    return item && !state.bad.includes(item.version) && isNewerVersion(item.version, current()) ? item : null
  }
  const history = () => ({
    active: current(), baked: bakedVersion, pending: pending()?.version ?? null,
    confirmed: !state.active || state.confirmed, history: [...state.history], blocked: [...state.bad],
  })
  const prune = async () => {
    const keep = new Set([state.active?.version, state.installed?.version, ...state.history])
    for (const name of await fsp.readdir(bundlesDir).catch(() => [])) {
      if (isVersion(name) && !keep.has(name)) {
        await fsp.rm(path.join(bundlesDir, name), { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  // 所有文件与状态变更串行提交。下载在队列之外，启动确认不必等待网络。
  let tail = Promise.resolve()
  function change(action) {
    const task = tail.then(async () => {
      const previous = state
      state = structuredClone(previous)
      try {
        const result = await action()
        await persist()
        return result
      } catch (error) {
        state = previous
        throw error
      }
    })
    tail = task.catch(() => {})
    return task
  }

  function activate(version, attempts) {
    if (state.active && state.confirmed) state.history = [current(), ...state.history].slice(0, 3)
    state.active = bundle(version)
    state.installed = null
    state.attempts = attempts
    state.confirmed = false
  }

  async function restore(target) {
    if (!state.active) throw new Error('当前已是内置版本')
    const available = []
    for (const version of state.history) if (await valid(version)) available.push(version)
    const chosen = target === undefined ? available[0] ?? 'baked' : target
    if (chosen !== 'baked' && !available.includes(chosen)) throw new Error('回滚目标不可用')
    const index = chosen === 'baked' ? available.length : available.indexOf(chosen)
    state.bad = versions([...state.bad, ...available.slice(0, index), current()]).slice(-20)
    state.history = available.slice(index + 1)
    state.active = chosen === 'baked' ? null : bundle(chosen)
    state.confirmed = true
    state.attempts = 0
    state.installed = null
    return { version: current() }
  }

  await fsp.mkdir(bundlesDir, { recursive: true })
  state.history = state.history.filter(v => isNewerVersion(current(), v) && isNewerVersion(v, bakedVersion) && !state.bad.includes(v))
  if (state.active && !isNewerVersion(current(), bakedVersion)) {
    state.active = null
    state.history = []
  }
  if (state.active && (!(await valid(current())) || (!state.confirmed && ++state.attempts >= MAX_BOOT_ATTEMPTS))) {
    await restore()
  } else {
    if (!pending() || !(await valid(state.installed.version))) state.installed = null
    if (options.apply === 'next-launch' && pending() && (!state.active || state.confirmed)) activate(pending().version, 1)
  }
  await persist()
  await prune()

  let timer, checking
  async function checkOnce() {
    if (!bakedVersion) return 'no-baseline'
    const baseline = current()
    const latest = await getLatest()
    if (!latest || !isNewerVersion(latest.version, baseline)) return 'up-to-date'
    const { version } = latest
    if (state.bad.includes(version)) return 'known-bad'
    const denied = !compatible(latest.compatibility, shellVersion, bridgeVersion) ? 'incompatible'
      : !validRollout(latest.rollout) || state.bucket >= (latest.rollout ?? 100) ? 'deferred' : null
    if (denied) {
      if (pending()?.version === version) await change(() => { state.installed = null })
      return denied
    }
    if (pending()?.version === version && await valid(version)) return 'already-installed'
    const url = resolveBundleUrl(latest.url, options.apiTarget)
    if (!url) return 'bad-url'
    const expected = await fetchSha256(url + '.sha256', get)
    if (!expected) return 'no-checksum'
    const archive = await get(url)
    if (crypto.createHash('sha256').update(archive).digest('hex') !== expected) return 'checksum-mismatch'
    const staging = path.join(bundlesDir, version + '.tmp')
    try {
      await extractTarGz(archive, staging)
      if (await checkBundle(staging, { ...contract, version })) return 'rejected'
      return await change(async () => {
        if (current() !== baseline || state.bad.includes(version)) return 'up-to-date'
        const item = bundle(version)
        await fsp.rm(item.path, { recursive: true, force: true })
        await fsp.rename(staging, item.path)
        state.installed = item
        return 'installed'
      })
    } finally {
      await fsp.rm(staging, { recursive: true, force: true }).catch(() => {})
      await prune()
    }
  }
  function checkNow() {
    checking ??= checkOnce().finally(() => { checking = null })
    return checking
  }
  if (bakedVersion && options.poll !== false) {
    const poll = () => void checkNow().catch(error => log(`检查热更新失败：${error.message}`))
    poll()
    timer = setInterval(poll, CHECK_INTERVAL_MS)
    timer.unref()
  }

  return {
    currentWebRoot: () => state.active?.path ?? bakedRoot,
    bakedVersion: () => bakedVersion,
    activeVersion: current, pending, history, checkNow,
    apply: version => change(async () => {
      const item = pending()
      if (!item || (version !== undefined && version !== item.version) || !(await valid(item.version))) return false
      activate(item.version, 0)
      return true
    }),
    rollback: version => change(() => restore(version)),
    confirmReady: () => change(() => {
      if (!state.active || state.confirmed) return
      state.confirmed = true
      state.attempts = 0
    }),
    stop: () => clearInterval(timer),
  }
}

function registerBundleHandlers({ guard, config, bundles, mainWindow }) {
  const register = (method, handle) => guard.handle('appshell:webbundle:' + method, async (data, { windowId }) => {
    if (windowId !== 'main') throw new Error('webbundle requires main window')
    return handle(data)
  })
  const reload = () => {
    const win = mainWindow()
    setImmediate(() => { if (win && !win.isDestroyed()) win.webContents.reload() })
  }
  register('info', () => ({
    shellVersion: config.appVersion, bundleVersion: bundles.activeVersion(), webVersion: bundles.activeVersion(),
    bakedVersion: bundles.bakedVersion(), apply: config.hotUpdate.apply,
  }))
  register('pending', () => ({ pending: bundles.pending() }))
  register('history', bundles.history)
  register('check', async () => ({ status: await bundles.checkNow() }))
  register('activate', async ({ version }) => {
    const ok = await bundles.apply(version)
    if (ok) reload()
    return { ok }
  })
  register('rollback', async ({ version }) => {
    const result = await bundles.rollback(version)
    reload()
    return result
  })
  register('notifyReady', bundles.confirmReady)
}

module.exports = { registerBundleHandlers, startWebBundleUpdater, isNewerVersion, extractTarGz, parseLatest, resolveBundleUrl, checkBundle, MANIFEST_FILE }
