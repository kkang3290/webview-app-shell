import { invoke, ShellError } from './bridge.js'
import { measureRequest } from './monitor.js'
import { httpsUrl } from './config-schema.js'

const hosts = new WeakMap()
const invalid = () => new ShellError('INVALID_ARGUMENT', '请求参数无效')
const tooLarge = () => new ShellError('TOO_LARGE', 'JSON 数据超过限制')
const maxBytes = 1024 * 1024

async function readJson(response, limit) {
  if (response.status === 204 || response.status === 205) return null
  const reader = response.body?.getReader()
  if (!reader) throw new ShellError('INVALID_RESPONSE', '响应缺少 JSON 数据')
  const decoder = new TextDecoder()
  let bytes = 0, text = '', done = false
  try {
    if (Number(response.headers.get('content-length')) > limit) throw tooLarge()
    while (!done) {
      const part = await reader.read()
      done = part.done
      if (done) break
      bytes += part.value.byteLength
      if (bytes > limit) throw tooLarge()
      text += decoder.decode(part.value, { stream: true })
    }
    try { return JSON.parse(text + decoder.decode()) }
    catch { throw new ShellError('INVALID_RESPONSE', '响应不是有效的 JSON') }
  } finally {
    if (!done) reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function pause(ms, signal) {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

// 同一个超时覆盖建连、重试等待和读取。只允许 GET 对瞬时故障执行显式重试。
export async function requestJson(url, { method = 'GET', headers, body, retries = 0, limit = maxBytes } = {}, control) {
  const w = globalThis.window
  if (!w?.fetch) throw new ShellError('UNSUPPORTED', '当前页面无法发起请求')
  const controller = new AbortController()
  const { signal } = controller
  const clock = w?.performance ?? globalThis.performance
  const now = () => clock?.now ? clock.now() : Date.now()
  const started = now()
  let ok = false
  try {
    const result = await invoke(async () => {
      for (let attempt = 0; ; attempt++) {
        if (signal.aborted) throw new ShellError('CANCELLED', '请求已取消')
        try {
          const response = await w.fetch(url, { method, headers, body, signal,
            credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store' })
          if (!response.ok) {
            response.body?.cancel().catch(() => {})
            const error = new ShellError('HTTP_ERROR', '请求失败 HTTP ' + response.status)
            error.status = response.status
            throw error
          }
          return { status: response.status, data: await readJson(response, limit) }
        } catch (cause) {
          const error = cause instanceof ShellError ? cause : new ShellError('NETWORK_ERROR', '网络请求失败', cause)
          const temporary = error.code === 'NETWORK_ERROR' || [408, 502, 503, 504].includes(error.status)
          if (method !== 'GET' || !temporary || signal.aborted || attempt >= retries) throw error
          await pause(200 * 2 ** attempt, signal)
        }
      }
    }, { ...control, timeoutMs: control?.timeoutMs ?? 15000 })
    ok = true
    return result
  } finally {
    controller.abort()
    measureRequest(w, ok, now() - started)
  }
}

export const http = Object.freeze({
  async configure(options) {
    const w = globalThis.window
    if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
    const url = httpsUrl(options?.baseUrl)
    if (!url || url.search || url.href.includes('?')) throw invalid()
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    hosts.set(w, url)
  },
  async request(options, control) {
    const base = hosts.get(globalThis.window)
    if (!base) throw new ShellError('NOT_CONFIGURED', '请先调用 http.configure')
    const { path, method = 'GET', query = {}, headers = {}, retries = 0, body } = options ?? {}
    if (typeof path !== 'string' || !path || path.startsWith('/') || /[\\?#:\s\x00-\x1f\x7f]|%(?:2e|2f|5c|25)/i.test(path) ||
        !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || !Number.isInteger(retries) ||
        retries < 0 || retries > 2 || (method !== 'GET' && retries) || (method === 'GET' && body !== undefined)) throw invalid()
    const url = new URL(path, base)
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw invalid()
    for (const record of [headers, query]) if (!record || typeof record !== 'object' || Array.isArray(record)) throw invalid()
    for (const [name, value] of Object.entries(query)) {
      if (typeof value !== 'string' && typeof value !== 'boolean' && (typeof value !== 'number' || !Number.isFinite(value))) throw invalid()
      url.searchParams.set(name, String(value))
    }
    const requestHeaders = new Headers({ accept: 'application/json' })
    for (const [name, value] of Object.entries(headers)) {
      if (typeof value !== 'string' || /^(cookie|host|content-length|origin|referer|proxy-.*|sec-.*)$/i.test(name)) throw invalid()
      try { requestHeaders.set(name, value) } catch { throw invalid() }
    }
    let data
    if (body !== undefined) {
      try { data = JSON.stringify(body) } catch { throw invalid() }
      if (data === undefined) throw invalid()
      if (new TextEncoder().encode(data).length > maxBytes) throw tooLarge()
      requestHeaders.set('content-type', 'application/json')
    }
    return requestJson(url.href, { method, retries, headers: requestHeaders, body: data }, control)
  },
})
