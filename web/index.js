// 旧版具名导出与 shell 共用同一套桥接和能力判断。
export { ShellError, shellPlatform, harmonyShellInfo } from './bridge.js'
export { shell } from './runtime.js'
export * from './recorder.js'
import { plugins, harmonyShellInfo, nativeCall, requirePlugin, listenAll, hasMethod, ShellError, asShellError } from './bridge.js'

// ─── 权限 ──────────────────────────────────────────────────────

/** 统一权限接口；浏览器里返回 undefined（交给浏览器自己的权限流程）。 */
export function shellPermissions() {
  if (!hasMethod('Permissions', 'check')) return undefined
  return {
    /** @param {Array<'microphone'|'camera'|'notifications'|'photos'|'location'>} names */
    check: names => nativeCall('Permissions', 'check', { names }),
    request: names => nativeCall('Permissions', 'request', { names }),
    openSettings: () => nativeCall('Permissions', 'openSettings'),
  }
}

// ─── Harmony Web 录音辅助（采集仍由 getUserMedia / MediaRecorder 完成）────────

export function webRecordingAvailable() {
  const plugin = plugins().WebRecording
  return harmonyShellInfo()?.plugins.includes('WebRecording') === true &&
    typeof plugin?.setState === 'function' && typeof plugin?.addListener === 'function'
}

function requireWebRecording() {
  if (!webRecordingAvailable()) throw new ShellError('UNSUPPORTED', 'WebRecording is unavailable')
  return plugins().WebRecording
}

/** 告知原生当前 Web 录音/收尾状态，以维护后台任务与录音中断通知；不会启动录音。 */
export async function setWebRecordingState({ active, finishing } = {}) {
  if (typeof active !== 'boolean' || typeof finishing !== 'boolean') {
    throw new ShellError('INVALID_ARGUMENT', 'active and finishing must be booleans')
  }
  try {
    await requireWebRecording().setState({ active, finishing })
  } catch (error) {
    throw asShellError(error)
  }
}

export async function onWebRecordingInterrupted(listener) {
  try {
    return await requireWebRecording().addListener('interrupted', listener)
  } catch (error) {
    throw asShellError(error)
  }
}

// ─── 后台上传 ──────────────────────────────────────────────────

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled'])

export function backgroundUploadAvailable() {
  return hasMethod('BackgroundUpload', 'enqueue')
}

/**
 * 交给系统在后台上传（App 被挂起或被杀也会继续）。url 用业务服务端签好的地址；
 * headers 必须包含 Content-Type（签名通常包含它，两端系统默认值不同）。
 * file 二选一：{ path }（App 自己目录里的文件，如原生录音的 filePath）或 { data }（base64，≤ 10 MiB）。
 */
export function enqueueBackgroundUpload({ id, url, method, headers, file, label }) {
  return nativeCall('BackgroundUpload', 'enqueue', { id, url, method, headers, file, label })
}

export function listBackgroundUploads() {
  return nativeCall('BackgroundUpload', 'list').then(result => result.uploads)
}

export function cancelBackgroundUpload(id) {
  return nativeCall('BackgroundUpload', 'cancel', { id })
}

export function removeBackgroundUpload(id) {
  return nativeCall('BackgroundUpload', 'remove', { id })
}

/** 等一个上传结束（成功 / 失败 / 取消）。事件可能在页面挂起时丢失，所以同时轮询记录。 */
export async function waitForBackgroundUpload(id, { pollMs = 2000 } = {}) {
  const plugin = requirePlugin('BackgroundUpload', 'get')
  if (!Number.isFinite(pollMs) || pollMs < 100 || pollMs > 2147483647) {
    throw new ShellError('INVALID_ARGUMENT', 'pollMs 必须为不小于 100 的有效毫秒数')
  }
  return new Promise((resolve, reject) => {
    let done = false
    let handle
    let timer
    const cleanup = () => {
      clearTimeout(timer)
      if (handle) {
        const current = handle
        handle = null
        void Promise.resolve(current.remove?.()).catch(() => {})
      }
    }
    const fail = error => {
      if (done) return
      done = true
      cleanup()
      reject(asShellError(error))
    }
    const finish = record => {
      if (done || !record || !TERMINAL.has(record.state)) return false
      done = true
      cleanup()
      resolve(record)
      return true
    }
    const scheduleNext = () => {
      if (!done) timer = setTimeout(poll, pollMs)
    }
    const poll = () => {
      if (done) return
      nativeCall('BackgroundUpload', 'get', { id })
        .then(record => {
          if (!record || typeof record !== 'object' || typeof record.state !== 'string') {
            fail(new ShellError('INVALID_RESULT', '上传记录格式无效'))
            return
          }
          if (!finish(record)) scheduleNext()
        })
        .catch(fail)
    }
    if (typeof plugin.addListener === 'function') {
      void Promise.resolve(plugin.addListener('state', record => {
        if (record?.id === id) finish(record)
      }))
        .then(h => {
          if (done) void Promise.resolve(h?.remove?.()).catch(() => {})
          else handle = h
        })
        .catch(() => {}) // 订阅失败仍可轮询
    }
    poll()
  })
}

// ─── 推送（Android 极光或个推，聚合厂商通道 / iOS APNs）──────────────────

export function pushAvailable() {
  return hasMethod('Push', 'register')
}

/**
 * 在用户同意隐私政策之后调用。返回 { provider: 'jpush' | 'getui' | 'apns', token, environment? }，
 * 交给业务后端保存；后端按 provider 选择极光 / 个推 REST API 或 APNs（environment 决定 sandbox / production）。
 * 个推的 token 是 clientId。
 */
export function registerPush() {
  return nativeCall('Push', 'register')
}

export function getPushToken() {
  return nativeCall('Push', 'getToken')
}

/** 用户撤回同意或退出登录时调用：停止推送，下次启动不再自动注册。 */
export function unregisterPush() {
  return nativeCall('Push', 'unregister')
}

/** 冷启动时用户点开的那条通知（只返回一次）。 */
export function takeLaunchNotification() {
  return nativeCall('Push', 'getLaunchNotification').then(result => result.notification ?? null)
}

export function clearNotifications() {
  return nativeCall('Push', 'clearAll')
}

export function setBadge(count) {
  return nativeCall('Push', 'setBadge', { count })
}

// ─── 屏幕共享（能力组 screenCapture）────────────────────────────
// 手机：原生整屏采集 + RTMPS 推流 + 原生续租（网页进后台不断），可选分段回放补传。
// 桌面：原生只列来源 / 截快照；selectScreenSource 之后的下一次 getDisplayMedia 拿到选定来源，画面由页面自己发。

export function screenCaptureAvailable() {
  return hasMethod('ScreenCapture', 'capabilities')
}

/** { platform, screens, windows, stream: ['rtmps'] | [], replay, permission? }；stream 为空表示由页面自己采集（桌面）。 */
export function screenCaptureCapabilities() {
  if (!screenCaptureAvailable()) return Promise.resolve(null)
  return nativeCall('ScreenCapture', 'capabilities')
}

/** 手机：开始共享。参数见 docs/screen-capture.md；地址主机必须在 screenCapture.allowedHosts 里。 */
export function startScreenCapture({ stream, lease, replay }) {
  return nativeCall('ScreenCapture', 'start', replay ? { stream, lease, replay } : { stream, lease })
}

export function stopScreenCapture() {
  return nativeCall('ScreenCapture', 'stop')
}

export function screenCaptureState() {
  return nativeCall('ScreenCapture', 'state')
}

/** 订阅状态变化（requesting / sharing / stopped / failed / denied），返回取消订阅函数。手机端。 */
export async function onScreenCaptureState(callback) {
  const plugin = plugins().ScreenCapture
  if (typeof plugin?.addListener !== 'function') return async () => {}
  const handle = await plugin.addListener('state', event => callback(event.state))
  return async () => { await Promise.resolve(handle?.remove?.()).catch(() => {}) }
}

/** 桌面：列出可共享的屏幕 / 窗口。 */
export function listScreenSources(options) {
  return nativeCall('ScreenCapture', 'listSources', options ?? {}).then(result => result.sources)
}

/** 桌面：给某个屏幕 / 窗口截一张 JPEG。 */
export function snapshotScreenSource(sourceId, { maxWidth, quality } = {}) {
  return nativeCall('ScreenCapture', 'snapshot', { sourceId, maxWidth, quality })
}

/** 桌面：选定来源后立刻 getDisplayMedia（30 秒内有效、只用一次）。返回只含画面的 MediaStream。 */
export async function captureScreenSource(sourceId, constraints = { video: true }) {
  await nativeCall('ScreenCapture', 'select', { sourceId })
  const nav = globalThis.window?.navigator ?? globalThis.navigator
  if (!nav?.mediaDevices?.getDisplayMedia) throw new ShellError('UNSUPPORTED', '当前环境不支持屏幕采集')
  return nav.mediaDevices.getDisplayMedia({ ...constraints, audio: false })
}

export function onBackgroundUpload({ onProgress, onState }) {
  return listenAll('BackgroundUpload', { progress: onProgress, state: onState })
}

export function onPush({ onToken, onReceived, onOpened, onMessage }) {
  return listenAll('Push', { token: onToken, received: onReceived, opened: onOpened, message: onMessage })
}
