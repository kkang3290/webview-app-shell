// iOS / Android 壳是 Capacitor（window.Capacitor.Plugins），桌面壳由预加载挂在 window.appshell.plugins；
// 两边插件同名同语义。
export function plugins() {
  const w = globalThis.window
  const platform = shellPlatform()
  if (platform === 'desktop' || platform === 'harmony') return w.appshell.plugins ?? {}
  return w?.Capacitor?.Plugins ?? {}
}

/** 当前壳平台；小程序标记可能在 WeixinJSBridgeReady 后才出现，UA 可用于同步识别。 */
export function shellPlatform() {
  const w = globalThis.window
  const capacitor = w?.Capacitor?.getPlatform?.()
  if (capacitor === 'ios' || capacitor === 'android') return capacitor
  if (w?.appshell?.platform === 'desktop') return 'desktop'
  if (w?.appshell?.platform === 'harmony') return 'harmony'
  if (w?.__wxjs_environment === 'miniprogram' || /\bminiProgram\b/i.test(w?.navigator?.userAgent ?? '')) return 'miniprogram'
  return 'web'
}

/** 同步读取经过同源校验的 Harmony 身份；普通网页与其他壳返回 undefined。 */
export function harmonyShellInfo() {
  const w = globalThis.window
  if (w?.appshell?.platform !== 'harmony' || w.top !== w.self) return undefined
  try {
    const info = w.appshell.plugins?.App?.getInfoSync?.()
    if (info?.protocolVersion !== 1 || info.platform !== 'harmony' ||
        info.siteOrigin !== w.location?.origin || !info.siteOrigin.startsWith('https://') ||
        typeof info.id !== 'string' || !info.id || typeof info.name !== 'string' || !info.name ||
        typeof info.appVersion !== 'string' || !info.appVersion ||
        !Number.isSafeInteger(info.build) || info.build < 1 || !Array.isArray(info.plugins) ||
        !info.plugins.includes('App') || info.plugins.some(name => !['App', 'Permissions', 'WebRecording'].includes(name))) return undefined
    return info
  } catch { return undefined }
}


export class ShellError extends Error {
  constructor(code, message, cause) {
    super(message, { cause })
    this.name = 'ShellError'
    this.code = code
  }
}

export function asShellError(error) {
  if (error instanceof ShellError) return error
  const code = error?.name === 'AbortError' ? 'CANCELLED' : error?.code
  return new ShellError(typeof code === 'string' ? code : 'NATIVE_ERROR', error?.message ?? String(error), error)
}

export function hasMethod(plugin, method) {
  const w = globalThis.window
  const registry = plugins()
  if (!Object.hasOwn(registry, plugin) || typeof registry[plugin]?.[method] !== 'function') return false
  if (registry === w?.appshell?.plugins) return w.appshell.platform !== 'harmony' || Boolean(harmonyShellInfo())
  // Capacitor 的动态代理对未知方法也可能返回函数，优先使用原生导出的列表。
  const headers = w?.Capacitor?.PluginHeaders
  if (Array.isArray(headers)) {
    const header = headers.find(item => item?.name === plugin)
    if (!header) return Object.hasOwn(registry[plugin], method)
    return method === 'addListener' || Boolean(header.methods?.some(item => item?.name === method))
  }
  return true
}

export function requirePlugin(plugin, method) {
  if (!hasMethod(plugin, method)) throw new ShellError('UNSUPPORTED', `${plugin}.${method} 不可用`)
  return plugins()[plugin]
}

// 超时与取消仅终止等待。录音、上传等任务由各自的 stop / cancel 显式停止。
export async function invoke(run, { timeoutMs = 0, signal } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647) {
    throw new ShellError('INVALID_ARGUMENT', 'timeoutMs 超出范围')
  }
  let timer, cancel
  try {
    if (!timeoutMs && !signal) return await run()
    return await new Promise((resolve, reject) => {
      cancel = () => reject(new ShellError('CANCELLED', '调用已取消'))
      if (signal?.aborted) return cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      if (timeoutMs) timer = setTimeout(() => reject(new ShellError('TIMEOUT', '调用超时')), timeoutMs)
      Promise.resolve(run()).then(resolve, reject)
    })
  } catch (error) {
    throw asShellError(error)
  } finally {
    clearTimeout(timer)
    if (cancel) signal?.removeEventListener('abort', cancel)
  }
}

// Electron IPC 只传递异常消息。仅把内置插件约定的完整消息还原成稳定错误码。
const desktopCodes = new Set([
  'BUSY', 'CANCELLED', 'UNSUPPORTED', 'UNAVAILABLE', 'INVALID_ARGUMENT', 'INVALID_RESULT',
  'TOO_LARGE', 'READ_FAILED', 'ALREADY_EXISTS', 'NOT_FOUND', 'FILE_ERROR', 'INVALID_STATE',
  'DOWNLOAD_ERROR', 'STORAGE_ERROR', 'HTTP_ERROR', 'INCOMPLETE', 'INVALID_RANGE',
])

export async function nativeCall(plugin, method, options, control) {
  try { return await invoke(() => requirePlugin(plugin, method)[method](options), control) }
  catch (error) {
    if (error.code === 'NATIVE_ERROR' && shellPlatform() === 'desktop' && desktopCodes.has(error.message)) {
      throw new ShellError(error.message, error.message, error)
    }
    throw error
  }
}

export async function listenAll(plugin, handlers) {
  const handles = []
  const stop = async () => { await Promise.all(handles.splice(0).map(handle => handle.remove())) }
  try {
    const target = requirePlugin(plugin, 'addListener')
    for (const [name, listener] of Object.entries(handlers)) {
      if (listener) handles.push(await target.addListener(name, listener))
    }
    return stop
  } catch (error) {
    await Promise.allSettled(handles.splice(0).map(handle => handle.remove()))
    throw asShellError(error)
  }
}
