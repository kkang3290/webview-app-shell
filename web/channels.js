import { ShellError, invoke, listenAll, nativeCall } from './bridge.js'

const handlers = new WeakMap()
const protocol = 'appshell.channels/1'
const valid = topic => typeof topic === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(topic)
const invalid = () => new ShellError('INVALID_ARGUMENT', '需要有效的窗口和消息主题')
const post = (to, message) => nativeCall('Windows', 'post', { to, message })

async function request(options, control = {}) {
  const { to, topic, data } = options ?? {}
  if (!valid(topic) || typeof to !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(to) ||
      !Number.isInteger(control.timeoutMs ?? 10000) || (control.timeoutMs ?? 10000) < 1) throw invalid()
  const id = Array.from(window.crypto.getRandomValues(new Uint32Array(4))).join('-')
  let stop, finished = false
  try {
    return await invoke(() => new Promise((resolve, reject) => {
      listenAll('Windows', {
        message({ from, message }) {
          if (from !== to || message?.protocol !== protocol || message.id !== id || message.topic !== topic) return
          if (message.type === 'response') resolve(message.data)
          if (message.type === 'error') reject(new ShellError('REMOTE_ERROR', '目标窗口处理失败'))
        },
        closed(event) {
          if (event.id === to) reject(new ShellError('WINDOW_CLOSED', '目标窗口已关闭'))
        },
      }).then(async unsubscribe => {
        if (finished) return unsubscribe()
        stop = unsubscribe
        await post(to, { protocol, type: 'request', topic, id, data })
      }).catch(reject)
    }), { timeoutMs: 10000, ...control })
  } finally {
    finished = true
    await stop?.()
  }
}

async function handle(options) {
  const { topic, handler } = options ?? {}
  if (!valid(topic) || typeof handler !== 'function') throw invalid()
  if (!handlers.has(window)) handlers.set(window, new Set())
  const active = handlers.get(window)
  if (active.has(topic)) throw new ShellError('BUSY', '该主题已有处理器')
  active.add(topic)
  try {
    const remove = await listenAll('Windows', {
      async message({ from, message }) {
        if (message?.protocol !== protocol || message.topic !== topic || message.type !== 'request' ||
            typeof message.id !== 'string' || message.id.length > 80) return
        const reply = { protocol, topic, id: message.id }
        try {
          const data = await handler({ from, data: message.data })
          await post(from, { ...reply, type: 'response', data })
        } catch { await post(from, { ...reply, type: 'error' }).catch(() => {}) }
      },
    })
    let stopped = false
    return async () => {
      if (stopped) return
      stopped = true
      active.delete(topic)
      await remove()
    }
  } catch (error) { active.delete(topic); throw error }
}

export const channels = Object.freeze({ request, handle })
