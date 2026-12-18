import { ShellError, invoke } from './bridge.js'
import { blobToBase64, fileLimit, validateFileName } from './files.js'
import { createSecureStorage } from './secure-storage.js'

// 这些命名空间只映射到 ready() 取得的插件描述，仍经通用的独立插件调用路径。
export const kitNames = Object.freeze({
  dialogs: 'ShellDialogs',
  secureStorage: 'ShellSecureStorage',
  downloads: 'ShellDownloads', browser: 'ShellBrowser', camera: 'ShellCamera', photos: 'ShellPhotos', scanner: 'ShellScanner', location: 'ShellLocation',
  clipboard: 'ShellClipboard', biometrics: 'ShellBiometrics', share: 'ShellShare',
})

function requireValue(ok, message) {
  if (!ok) throw new ShellError('INVALID_ARGUMENT', message)
}

const imageType = /^image\/(jpeg|png|gif|webp|heic|heif|avif)$/

function decodeImage(result) {
  if (!imageType.test(result?.mimeType) || typeof result?.data !== 'string' || !result.data.length) {
    throw new ShellError('INVALID_RESULT', '未收到可用的图片')
  }
  if (result.data.length > 4 * Math.ceil(fileLimit / 3)) throw new ShellError('TOO_LARGE', '图片超过 10 MiB')
  let binary
  try { binary = atob(result.data) } catch { throw new ShellError('INVALID_RESULT', '图片解码失败') }
  if (binary.length > fileLimit) throw new ShellError('TOO_LARGE', '图片超过 10 MiB')
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: result.mimeType })
}

async function sharePayload(options) {
  const { text, title, image, url } = options ?? {}
  const data = {}
  for (const [key, value] of Object.entries({ text, title, url })) {
    if (value === undefined) continue
    requireValue(typeof value === 'string' && value.trim().length, '分享内容不能为空')
    data[key] = value
  }
  if (url) {
    let parsed
    try { parsed = new URL(url) } catch {}
    requireValue(parsed && ['https:', 'http:'].includes(parsed.protocol) &&
      !parsed.username && !parsed.password, '分享链接须为 HTTP 或 HTTPS 地址')
    data.url = parsed.href
  }
  if (image !== undefined) {
    requireValue(image instanceof Blob && image.size && imageType.test(image.type), '请提供图片 Blob')
    data.mimeType = image.type
    data.data = await blobToBase64(image)
  }
  requireValue(text || url || data.data, '请提供文字、链接或图片')
  return data
}

export function createKit(call) {
  const dialogs = Object.fromEntries(['alert', 'confirm', 'choose'].map(method => [method, async (options, control) => {
    const { title, message = '', ok = '确定', cancel = '取消', choices } = options ?? {}
    const valid = (value, max) => typeof value === 'string' && value.trim() && value.length <= max
    requireValue(valid(title, 100) && typeof message === 'string' && message.length <= 1000 &&
      valid(ok, 40) && valid(cancel, 40), '对话框参数无效')
    if (method === 'choose') {
      requireValue(Array.isArray(choices) && choices.length > 0 && choices.length <= 6 &&
        Array.from(choices).every(label => valid(label, 40)), '需要 1 到 6 个选项')
      const labels = [...choices]
      const payload = options?.message !== undefined
        ? { title, message, choices: labels, cancel }
        : { title, choices: labels, cancel }
      const result = await call('ShellDialogs.choose', payload, control)
      const index = result?.index
      if (index !== null && (!Number.isInteger(index) || index < 0 || index >= labels.length)) {
        throw new ShellError('INVALID_RESULT', '无效的选项')
      }
      return { index }
    }
    const result = await call('ShellDialogs.' + method, { title, message, ok, cancel }, control)
    if (typeof result?.confirmed !== 'boolean') throw new ShellError('INVALID_RESULT', '未收到确认结果')
    return { confirmed: result.confirmed }
  }]))
  const taskMethods = Object.fromEntries(['get', 'pause', 'resume', 'cancel', 'remove'].map(method => [
    method, async (options, control) => {
      const id = options?.id
      requireValue(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id), '需要任务 ID')
      return call('ShellDownloads.' + method, { id }, control)
    },
  ]))
  const api = {
    dialogs,
    secureStorage: createSecureStorage(call),
    downloads: {
      ...taskMethods,
      async enqueue(options, control) {
        const { name, url } = options ?? {}
        validateFileName(name)
        let parsed
        try { parsed = new URL(url) } catch {}
        requireValue(typeof url === 'string' && parsed?.protocol === 'https:' &&
          !parsed.username && !parsed.password, '需要 HTTPS 下载地址')
        return call('ShellDownloads.enqueue', { url: parsed.href, name }, control)
      },
      async list(_, control) {
        const result = await call('ShellDownloads.list', {}, control)
        if (!Array.isArray(result?.tasks)) throw new ShellError('INVALID_RESULT', '下载列表响应无效')
        return result.tasks
      },
    },
    browser: {
      async open(options, control) {
        const url = options?.url
        let parsed
        try { parsed = new URL(url) } catch {}
        requireValue(typeof url === 'string' && parsed && ['http:', 'https:'].includes(parsed.protocol) &&
          !parsed.username && !parsed.password, '浏览器需要 HTTP 或 HTTPS 地址')
        return call('ShellBrowser.open', { url: parsed.href }, control)
      },
    },
    camera: { takePhoto: (_, control) => call('ShellCamera.takePhoto', {}, control).then(decodeImage) },
    photos: { pick: (_, control) => call('ShellPhotos.pick', {}, control).then(decodeImage) },
    scanner: {
      async scan(_, control) {
        const result = await call('ShellScanner.scan', {}, control)
        if (!result || typeof result !== 'object' || typeof result.text !== 'string' || typeof result.format !== 'string') {
          throw new ShellError('INVALID_RESULT', '扫码响应无效')
        }
        return result
      },
    },
    location: {
      async getCurrentPosition(options, control) {
        const { timeoutMs = 15000, enableHighAccuracy = false } = options ?? {}
        requireValue(Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 60000, '定位时限为 1000 至 60000 毫秒')
        requireValue(typeof enableHighAccuracy === 'boolean', 'enableHighAccuracy 需要布尔值')
        return call('ShellLocation.getCurrentPosition', { timeoutMs, enableHighAccuracy }, control)
      },
    },
    clipboard: {
      async readText(_, control) {
        const result = await call('ShellClipboard.readText', {}, control)
        if (typeof result?.text !== 'string') throw new ShellError('INVALID_RESULT', '剪贴板响应无效')
        return result.text
      },
      async writeText(text, control) {
        requireValue(typeof text === 'string', '剪贴板只接受文本')
        await call('ShellClipboard.writeText', { text }, control)
      },
    },
    biometrics: {
      async isAvailable(_, control) {
        const result = await call('ShellBiometrics.isAvailable', {}, control)
        if (typeof result?.available !== 'boolean') throw new ShellError('INVALID_RESULT', '生物识别状态无效')
        return result
      },
      async authenticate(options, control) {
        const reason = options?.reason
        requireValue(typeof reason === 'string' && reason.trim().length && reason.length <= 128, '请提供 1 到 128 个字符的验证原因')
        return call('ShellBiometrics.authenticate', { reason }, control)
      },
    },
    share: {
      async open(options, control) {
        const started = Date.now()
        const payload = await invoke(() => sharePayload(options), control)
        if (!control?.timeoutMs) return call('ShellShare.open', payload, control)
        const remaining = control.timeoutMs - (Date.now() - started)
        if (remaining <= 0) throw new ShellError('TIMEOUT', '分享准备超时')
        return call('ShellShare.open', payload, { ...control, timeoutMs: remaining })
      },
    },
  }
  for (const namespace of Object.values(api)) Object.freeze(namespace)
  return api
}
