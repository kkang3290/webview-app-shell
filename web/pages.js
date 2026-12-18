import { ShellError } from './bridge.js'

const routes = new WeakMap()
const active = new WeakSet()
const invalid = () => new ShellError('INVALID_ARGUMENT', '请检查原生页面名称和参数')
const valid = (value, max) => typeof value === 'string' && value.trim() && value.length <= max

function registry() {
  const w = globalThis.window
  if (!w) throw new ShellError('UNSUPPORTED', '没有窗口')
  if (!routes.has(w)) routes.set(w, new Map())
  return routes.get(w)
}

export function hasPages(supports) {
  return supports('ShellPages.open') || Boolean(routes.get(globalThis.window)?.size)
}

export function createPages(call, supports, declared) {
  return Object.freeze({
    register(options) {
      const { name, target } = options ?? {}
      if (typeof name !== 'string' || !/^[a-z][a-zA-Z0-9_.-]{0,63}$/.test(name) || name === 'details') throw invalid()
      if (typeof target !== 'string' || !declared(target) || !supports(target)) {
        throw new ShellError('UNSUPPORTED', '页面必须映射到清单内的插件方法')
      }
      const entries = registry()
      if (entries.has(name)) throw new ShellError('BUSY', '页面已登记')
      const entry = { target }
      entries.set(name, entry)
      return () => { if (entries.get(name) === entry) entries.delete(name) }
    },
    async open(options) {
      const { name, params = {} } = options ?? {}
      const entries = registry()
      const w = globalThis.window
      if (active.has(w)) throw new ShellError('BUSY', '已有原生页面打开')
      active.add(w)
      try {
        if (name !== 'details') {
          const entry = entries.get(name)
          if (!entry) throw new ShellError('NOT_FOUND', '页面未登记')
          return await call(entry.target, params)
        }
        const { title, rows, cancel = '返回' } = params
        if (!valid(title, 100) || !valid(cancel, 40) || !Array.isArray(rows) || !rows.length || rows.length > 100) throw invalid()
        const items = Array.from(rows, row => {
          if (!valid(row?.title, 100) || (row.detail !== undefined && !valid(row.detail, 500))) throw invalid()
          return { title: row.title, detail: row.detail ?? '' }
        })
        const result = await call('ShellPages.open', { title, rows: items, cancel })
        const index = result?.index
        if (index !== null && (!Number.isInteger(index) || index < 0 || index >= items.length)) {
          throw new ShellError('INVALID_RESULT', '原生页面返回了无效的行号')
        }
        return { index }
      } finally { active.delete(w) }
    },
  })
}
