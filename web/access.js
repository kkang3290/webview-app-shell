import { ShellError, invoke, nativeCall, hasMethod } from './bridge.js'
import { onApp } from './events.js'
import { permissionNames } from './config-schema.js'

const permissions = new WeakMap()
const requests = new WeakMap()
export function bindPermissions(w, names) {
  if (!w) return
  if (Array.isArray(names)) permissions.set(w, new Set(names.filter(name => permissionNames.includes(name))))
  else permissions.delete(w)
}

export function supportsAccess(method) {
  if (!permissions.has(globalThis.window) || !hasMethod('Permissions', 'check')) return false
  if (method === 'ensure') return hasMethod('Permissions', 'request')
  return method === undefined || ['snapshot', 'watch'].includes(method)
}

function selection(options) {
  const declared = permissions.get(globalThis.window)
  if (!declared) throw new ShellError('UNSUPPORTED', '宿主没有提供权限清单')
  const names = options?.names ?? [...declared]
  if (!Array.isArray(names) || names.some(name => !permissionNames.includes(name))) {
    throw new ShellError('INVALID_ARGUMENT', '权限名称无效')
  }
  const all = [...new Set(names)]
  return { names: all.filter(name => declared.has(name)), undeclared: all.filter(name => !declared.has(name)) }
}

async function inspect({ names, undeclared }) {
  const result = names.length ? await nativeCall('Permissions', 'check', { names }) : {}
  const states = {}
  for (const name of names) {
    if (!['granted', 'denied', 'prompt', 'unsupported'].includes(result?.[name])) {
      throw new ShellError('INVALID_RESULT', '未返回有效的权限状态')
    }
    states[name] = result[name]
  }
  const by = value => names.filter(name => states[name] === value)
  return { states, undeclared, denied: by('denied'), prompt: by('prompt'), unsupported: by('unsupported'),
    granted: !undeclared.length && by('granted').length === names.length }
}

export function createAccess(dialogs) {
  return Object.freeze({
    async snapshot(options) { return inspect(selection(options)) },
    async ensure(options, control) {
      const selected = selection(options)
      if (!options?.names?.length) throw new ShellError('INVALID_ARGUMENT', '请明确指定需要申请的权限')
      const w = window
      // 系统弹窗串行执行，轮到当前请求后再读权限，避免反复提示。
      let expired = false
      const rationale = options.rationale
      const perform = async () => {
        if (expired) return
        const before = await inspect(selected)
        if (expired || !before.prompt.length) return before
        if (rationale !== undefined) {
          const { confirmed } = await dialogs.confirm({ title: rationale }, control)
          if (expired || !confirmed) return before
        }
        await nativeCall('Permissions', 'request', { names: before.prompt })
        return inspect(selected)
      }
      try {
        return await invoke(() => {
          const result = (requests.get(w) ?? Promise.resolve()).then(perform)
          requests.set(w, result.catch(() => {}))
          return result
        }, control)
      } finally { expired = true }
    },
    async watch(options) {
      const selected = selection(options)
      const listener = options?.listener
      if (typeof listener !== 'function') throw new ShellError('INVALID_ARGUMENT', '需要权限监听函数')
      let last, closed = false, revision = 0
      const update = async () => {
        const token = ++revision
        const result = await inspect(selected)
        const next = JSON.stringify(result.states)
        if (closed || token !== revision || next === last) return
        last = next
        listener(result)
      }
      const stop = await onApp('resume', () => update().catch(() => {}))
      try { await update() } catch (error) { await stop(); throw error }
      return async () => { closed = true; await stop() }
    },
  })
}
