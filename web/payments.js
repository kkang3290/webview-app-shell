import { invoke, ShellError } from './bridge.js'

const sessions = new WeakMap()
const invalid = () => new ShellError('INVALID_RESULT', '订单信息无效')
const busy = () => new ShellError('BUSY', '正在处理另一笔订单')

function identity(value) {
  const { id, amountMinor, currency } = value ?? {}
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(id) ||
      !Number.isSafeInteger(amountMinor) || amountMinor < 1 || currency !== 'CNY') throw invalid()
  return { id, amountMinor, currency }
}

function checkExpiry(order) {
  if (order.expiresAt <= Date.now()) throw new ShellError('EXPIRED', '订单已过期')
}

function session() {
  const state = sessions.get(globalThis.window)
  if (!state) throw new ShellError('INVALID_STATE', '请先配置订单服务')
  return state
}

async function exclusive(action) {
  const state = session()
  if (state.busy) throw busy()
  state.busy = true
  try { return await action(state) } finally { state.busy = false }
}

async function prepare(state, code) {
  if (typeof code !== 'string' || !code.trim() || code.length > 4096) {
    throw new ShellError('INVALID_ARGUMENT', '需要有效的二维码内容')
  }
  const data = await invoke(() => state.adapter.resolve({ code }))
  const { merchant, expiresAt } = data ?? {}
  if (typeof merchant !== 'string' || !merchant.trim() || merchant.length > 80 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(merchant) || !Number.isSafeInteger(expiresAt)) throw invalid()
  const order = Object.freeze({ ...identity(data), merchant: merchant.trim(), expiresAt })
  checkExpiry(order)
  state.order = order
  return order
}

function match(expected, reply) {
  const actual = identity(reply)
  if (Object.keys(actual).some(key => actual[key] !== expected[key])) throw invalid()
  return actual
}

async function reconcile(adapter, order, pendingOnError) {
  const expected = identity(order)
  let reply
  try { reply = await invoke(() => adapter.query({ id: expected.id })) }
  catch (error) {
    if (pendingOnError) return { ...expected, status: 'pending' }
    throw error
  }
  const actual = match(expected, reply)
  if (!['paid', 'pending', 'failed', 'cancelled'].includes(reply.status)) throw invalid()
  return { ...actual, status: reply.status }
}

function configure(adapter, wechat = false) {
  const w = globalThis.window
  if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
  if (sessions.get(w)?.busy) throw busy()
  if (!['resolve', wechat ? 'prepay' : 'authorize', 'query'].every(key => typeof adapter?.[key] === 'function')) {
    throw new ShellError('INVALID_ARGUMENT', '需要提供完整的订单服务')
  }
  sessions.set(w, { adapter, wechat, busy: false, order: null })
}

function wechatRequest(order, result) {
  match(order, result)
  const fields = ['appid', 'partnerid', 'prepayid', 'noncestr', 'package', 'timestamp', 'sign']
  const request = result?.request
  if (fields.some(field => typeof request?.[field] !== 'string' || !request[field]) ||
      request.package !== 'Sign=WXPay') throw invalid()
  return Object.fromEntries(fields.map(key => [key, request[key]]))
}

export function createPayments({ scanner, dialogs }, wechatPay) {
  return Object.freeze({
    configure: adapter => configure(adapter),
    configureWechat: adapter => configure(adapter, true),
    prepare(options) {
      return exclusive(state => {
        state.order = null
        return prepare(state, options?.code)
      })
    },
    scan() {
      return exclusive(async state => {
        state.order = null
        const result = await scanner.scan()
        if (result?.format !== 'QR_CODE') throw invalid()
        return prepare(state, result.text)
      })
    },
    pay(options, control) {
      return exclusive(async state => {
        const { adapter, order, wechat } = state
        if (!order || options?.id !== order.id) throw new ShellError('INVALID_STATE', '请重新核对订单')
        checkExpiry(order)
        const digits = String(order.amountMinor).padStart(3, '0')
        const amount = digits.slice(0, -2) + '.' + digits.slice(-2)
        const started = Date.now()
        const task = new AbortController()
        const abort = () => task.abort()
        if (control?.signal?.aborted) task.abort()
        else control?.signal?.addEventListener('abort', abort, { once: true })
        const remainingControl = () => {
          if (!control?.timeoutMs) return { ...control, signal: task.signal }
          const remaining = control.timeoutMs - (Date.now() - started)
          if (remaining <= 0) throw new ShellError('TIMEOUT', '调用超时')
          return { ...control, signal: task.signal, timeoutMs: remaining }
        }
        // 取消或超时只允许发生在调起支付之前。迟到的确认或预下单响应不能触发支付。
        let launch
        try {
          launch = await invoke(async () => {
            if (wechat && !(await wechatPay.isAvailable(undefined, remainingControl()))?.available) {
              throw new ShellError('UNAVAILABLE', '微信支付不可用')
            }
            const english = globalThis.window?.document?.documentElement?.lang?.startsWith('en')
            const title = english ? 'Confirm payment' : '确认支付'
            const { confirmed } = await dialogs.confirm({
              title, message: order.merchant + '\nCNY ' + amount + '\n' + order.id, ok: title,
              cancel: english ? 'Cancel' : '取消',
            }, remainingControl())
            if (!confirmed) return null
            checkExpiry(order)
            if (!wechat) return () => adapter.authorize({ order })
            const request = wechatRequest(order, await adapter.prepay({ id: order.id, signal: task.signal }))
            return () => wechatPay.pay(request)
          }, control)
        } finally {
          task.abort()
          control?.signal?.removeEventListener('abort', abort)
        }
        if (!launch) return { ...identity(order), status: 'cancelled' }
        state.order = null
        checkExpiry(order)
        // 从调用渠道开始，回调丢失或失败也可能已扣款。只向订单服务查单。
        try { await launch() } catch {}
        return reconcile(adapter, order, true)
      })
    },
    async query(order) { return reconcile(session().adapter, order, false) },
  })
}
