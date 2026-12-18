import { invoke, ShellError } from './bridge.js'
import { networkStatus, onNetwork } from './events.js'
import { waitUntilOnline } from './connectivity.js'

function check(signal) {
  if (signal.aborted) throw new ShellError('CANCELLED', '已取消下载')
}

async function receive(url, signal, progress, limit) {
  const w = globalThis.window
  if (!w?.fetch) throw new ShellError('UNSUPPORTED', '当前页面无法发起下载')
  const response = await w.fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  const reader = response.body?.getReader()
  let done = false
  try {
    if (response.status !== 200) throw new ShellError('HTTP_ERROR', '下载响应 HTTP ' + response.status)
    if (!reader) throw new ShellError('UNAVAILABLE', '下载需要流式读取支持')
    const length = response.headers.get('content-length')
    const total = length && /^\d+$/.test(length) && !response.headers.get('content-encoding') ? Number(length) : null
    if (total > limit) throw new ShellError('TOO_LARGE', '下载超过 10 MiB')
    let received = 0
    const chunks = []
    while (!done) {
      check(signal)
      const part = await reader.read()
      done = part.done
      if (done) break
      received += part.value.byteLength
      if (received > limit) throw new ShellError('TOO_LARGE', '下载超过 10 MiB')
      chunks.push(part.value)
      if (progress) {
        try { progress({ received, total }) } catch (error) { console.error('[appshell] download progress', error) }
      }
    }
    if (total !== null && received !== total) throw new ShellError('INCOMPLETE', '文件长度与响应不符')
    return new Blob(chunks)
  } finally {
    if (reader && !done) reader.cancel().catch(() => {})
    reader?.releaseLock()
  }
}

// 只重试明确断网的 GET。临时内容留在内存中，所有数据准备好后才提交到私有文件夹。
export async function download({ url, onProgress }, control, limit, encode) {
  let parsed
  try { parsed = new URL(url) } catch {}
  if (typeof url !== 'string' || parsed?.protocol !== 'https:' || parsed.username || parsed.password ||
      (onProgress !== undefined && typeof onProgress !== 'function')) {
    throw new ShellError('INVALID_ARGUMENT', '下载需要 HTTPS 地址和可选的进度回调')
  }
  const task = new AbortController()
  const { signal } = task
  const options = { ...control, timeoutMs: control?.timeoutMs ?? 60000 }
  try {
    return await invoke(async () => {
      for (let attempt = 0; ; attempt++) {
        await waitUntilOnline({ signal })
        check(signal)
        const request = new AbortController()
        const abort = () => request.abort()
        signal.addEventListener('abort', abort, { once: true })
        let lost = false
        let stop
        let blob
        try {
          stop = await onNetwork('change', state => {
            if (state.connected === false) {
              lost = true
              abort()
            }
          })
          check(signal)
          blob = await receive(parsed.href, request.signal, onProgress, limit)
        } catch (error) {
          check(signal)
          if (!lost && error instanceof ShellError) throw error
          if (attempt || (!lost && (await networkStatus()).connected !== false)) {
            throw new ShellError('NETWORK_ERROR', '下载失败，请检查网络和跨域设置', error)
          }
          continue
        } finally {
          signal.removeEventListener('abort', abort)
          await stop?.().catch(() => {})
        }
        check(signal)
        return { data: await encode(blob), size: blob.size }
      }
    }, options)
  } finally {
    task.abort()
  }
}
