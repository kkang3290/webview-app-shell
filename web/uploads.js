import { ShellError } from './bridge.js'
import { internalStorage, storageAvailable } from './storage.js'
import { httpsUrl } from './config-schema.js'

const block = 2 * 1024 * 1024
const environments = new WeakMap()
const active = new WeakMap()
const mismatch = () => new ShellError('UPLOAD_MISMATCH', '文件、上传会话或服务端进度不匹配')
const busy = () => new ShellError('BUSY', '上传任务正在运行')
const invalid = () => new ShellError('INVALID_ARGUMENT', '请检查任务 ID、上传地址和文件')
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id)

export function bindUploads(w, environment) {
  if (w) environments.set(w, environment ?? '')
}

export function supportsUploads(method) {
  const w = globalThis.window
  if (!storageAvailable()) return false
  if (method === 'upload' || method === 'resume' || method === undefined) {
    return Boolean(w?.fetch && w.crypto?.subtle && typeof Blob === 'function')
  }
  return Object.hasOwn(uploads, method)
}

function context() {
  const w = globalThis.window
  if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
  if (!active.has(w)) active.set(w, new Map())
  return { w, jobs: active.get(w), prefix: 'uploads:v1:' + (environments.get(w) ?? '') + ':' }
}

function keyFor({ prefix }, id) {
  if (!validId(id)) throw invalid()
  return prefix + id
}

function validRecord(record, expectedId) {
  return Boolean(
    record && typeof record === 'object' &&
    record.id === expectedId &&
    typeof record.hash === 'string' &&
    Number.isSafeInteger(record.size) && record.size > 0 &&
    Number.isSafeInteger(record.offset) && record.offset >= 0 && record.offset <= record.size
  )
}

function snapshot(record, running) {
  const { id, size, offset } = record
  return { id, size, offset, state: offset === size ? 'complete' : running ? 'uploading' : 'paused' }
}

function check(signal) {
  if (signal.aborted) throw signal.reason ?? new ShellError('CANCELLED', '上传已取消')
}

// 固定分块、逐块串联摘要。即使只是文件尾部发生了改变，也不能续写到同一会话。
async function fingerprint(crypto, url, file, signal) {
  const digest = data => crypto.subtle.digest('SHA-256', data)
  let hash = await digest(new TextEncoder().encode(url.origin + url.pathname))
  for (let start = 0; start < file.size; start += block) {
    check(signal)
    const chunk = await file.slice(start, start + block).arrayBuffer()
    const bytes = new Uint8Array(32 + chunk.byteLength)
    bytes.set(new Uint8Array(hash))
    bytes.set(new Uint8Array(chunk), 32)
    hash = await digest(bytes)
  }
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function exchange(w, url, file, signal, start) {
  const head = start === undefined
  const headers = { 'Tus-Resumable': '1.0.0' }
  if (!head) {
    headers['Content-Type'] = 'application/offset+octet-stream'
    headers['Upload-Offset'] = String(start)
  }
  const body = head ? undefined : file.slice(start, start + block)
  let response
  try {
    response = await w.fetch(url.href, {
      method: head ? 'HEAD' : 'PATCH', headers, body, signal, credentials: 'omit',
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    })
  } catch {
    check(signal)
    throw new ShellError('NETWORK_ERROR', '上传连接中断')
  }
  try {
    check(signal)
    if (response.status === 409) throw mismatch()
    if (!response.ok) throw new ShellError('HTTP_ERROR', '上传服务返回 HTTP ' + response.status)
    const value = response.headers.get('Upload-Offset')
    const next = Number(value)
    if (response.headers.get('Tus-Resumable') !== '1.0.0' || !/^\d+$/.test(value) ||
        !Number.isSafeInteger(next) || next > file.size) throw mismatch()
    if (head) {
      if (![200, 204].includes(response.status) || response.headers.get('Upload-Length') !== String(file.size)) throw mismatch()
    } else if (response.status !== 204 || next !== start + body.size) throw mismatch()
    return next
  } finally {
    response.body?.cancel().catch(() => {})
  }
}

async function transfer(options, { signal, timeoutMs = 0 } = {}, resume = false) {
  const { id, file, onProgress } = options ?? {}
  const url = httpsUrl(options?.url)
  const ctx = context()
  const key = keyFor(ctx, id)
  if (!supportsUploads()) throw new ShellError('UNSUPPORTED', '上传需要存储、网络和 Web Crypto')
  if (!url || !(file instanceof Blob) || !file.size || !Number.isSafeInteger(file.size) ||
      (onProgress !== undefined && typeof onProgress !== 'function') ||
      !Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647) throw invalid()
  if (ctx.jobs.has(key)) throw busy()
  const controller = new AbortController()
  const stop = () => controller.abort(new ShellError('CANCELLED', '上传已取消'))
  const abort = controller.signal
  let timer
  ctx.jobs.set(key, controller)
  try {
    if (signal?.aborted) stop()
    signal?.addEventListener('abort', stop, { once: true })
    if (timeoutMs) timer = setTimeout(() => controller.abort(new ShellError('TIMEOUT', '上传超时')), timeoutMs)
    check(abort)
    const previous = await internalStorage.get(key)
    if (resume && !previous) throw new ShellError('NOT_FOUND', '没有上传记录')
    const hash = await fingerprint(ctx.w.crypto, url, file, abort)
    if (previous && (previous.id !== id || previous.hash !== hash || previous.size !== file.size)) throw mismatch()
    check(abort)
    const record = { id, hash, size: file.size, offset: await exchange(ctx.w, url, file, abort) }
    // 没有本机记录时，不能验证远端已有数据属于当前文件。
    if (!previous && record.offset !== 0) throw mismatch()
    while (true) {
      await internalStorage.set(key, record)
      const progress = snapshot(record, true)
      if (onProgress) {
        try { onProgress(progress) } catch {}
      }
      if (record.offset === file.size) return snapshot(record, false)
      check(abort)
      record.offset = await exchange(ctx.w, url, file, abort, record.offset)
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
    ctx.jobs.delete(key)
  }
}

async function get(options) {
  const ctx = context()
  const key = keyFor(ctx, options?.id)
  const record = await internalStorage.get(key)
  if (record == null) return null
  if (!validRecord(record, options.id)) throw new ShellError('INVALID_RESULT', '上传记录格式无效')
  return snapshot(record, ctx.jobs.has(key))
}

export const uploads = Object.freeze({
  upload: (options, control) => transfer(options, control),
  resume: (options, control) => transfer(options, control, true),
  async pause(options) {
    const ctx = context()
    const job = ctx.jobs.get(keyFor(ctx, options?.id))
    if (!job) return false
    job.abort(new ShellError('PAUSED', '已暂停上传'))
    return true
  },
  get,
  async list() {
    const ctx = context()
    const keys = (await internalStorage.keys()).filter(key => key.startsWith(ctx.prefix))
    const records = await Promise.all(keys.map(async key => {
      const id = key.slice(ctx.prefix.length)
      if (!validId(id)) return null
      try {
        const record = await internalStorage.get(key)
        return validRecord(record, id) ? snapshot(record, ctx.jobs.has(key)) : null
      } catch {
        return null
      }
    }))
    return records.filter(Boolean)
  },
  async remove(options) {
    const ctx = context()
    const key = keyFor(ctx, options?.id)
    if (ctx.jobs.has(key)) throw busy()
    await internalStorage.remove(key)
  },
})
