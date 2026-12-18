'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { atomicWrite } = require('./store')

// 所有窗口共享同一队列，端口或页面变化不影响 KV。写入成功后才向调用方确认。
function storageHandler(file) {
  let tail = Promise.resolve()
  async function access({ action, key, value }) {
    const data = new Map(await fs.readFile(file, 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT') return []
      throw error
    }))
    if (action === 'keys') return { keys: [...data.keys()] }
    if (action !== 'clear' && (typeof key !== 'string' || !key || key.length > 256)) throw new Error('invalid key')
    if (action === 'get') return { value: data.get(key) ?? null }
    if (action === 'set' && typeof value === 'string') data.set(key, value)
    else if (action === 'remove') data.delete(key)
    else if (action === 'clear') data.clear()
    else throw new Error('invalid storage action')
    await atomicWrite(file, JSON.stringify([...data]))
  }
  return request => {
    const task = tail.then(() => access(request))
    tail = task.catch(() => {})
    return task
  }
}

function registerRuntime({ guard, config, userData }) {
  let jobs = null
  if (config.runtime.capabilities?.includes('backgroundJobs')) {
    const initialize = () => {
      try { jobs = require('./jobs').createJobs(userData, config.runtime) } catch { /* 保留损坏的记录，其他能力仍然可用。 */ }
    }
    initialize()
    for (const method of ['schedule', 'list', 'get', 'remove', 'cancel']) {
      guard.handle('appshell:jobs:' + method, data => {
        if (!jobs) initialize()
        if (!jobs) throw new Error('STORAGE_ERROR')
        return jobs[method](data)
      })
    }
  }
  guard.handle('appshell:runtime:getInfo', () => config.runtime)
  guard.handle('appshell:runtime:getDevice', () => ({ os: process.platform, osVersion: os.release() }))
  guard.handle('appshell:runtime:openUpdate', async () => {
    const url = config.runtime.appUpdate?.storeUrl
    if (!url) throw new Error('UNSUPPORTED')
    await require('electron').shell.openExternal(url)
    return { opened: true }
  })
  guard.handle('appshell:runtime:navigation', ({ action }, { sender }) => {
    const history = sender.navigationHistory
    // 应用路由需要逐项出栈，浏览器默认后退可能跳过未经用户点击的 pushState 记录。
    const index = history.getActiveIndex()
    const canGoBack = index > 0
    const canGoForward = index >= 0 && index + 1 < history.length()
    switch (action) {
      case 'state': return { canGoBack, canGoForward }
      case 'back':
        if (canGoBack) history.goToIndex(index - 1)
        return { performed: canGoBack }
      case 'forward':
        if (canGoForward) history.goToIndex(index + 1)
        return { performed: canGoForward }
      case 'reload':
        setImmediate(() => { if (!sender.isDestroyed()) sender.reload() })
        return { performed: true }
      default: throw new Error('INVALID_ARGUMENT')
    }
  })
  guard.handle('appshell:runtime:storage', storageHandler(path.join(userData, 'appshell-kv.json')))
  for (const { name, methods } of config.runtime.plugins) {
    const handlers = require('./plugins/' + name + '/main.js')
    if (config.startupPlugins?.includes(name)) handlers.onShellStart({ userData })
    for (const method of methods) {
      if (!Object.hasOwn(handlers, method) || typeof handlers[method] !== 'function') {
        throw new Error('Missing plugin method ' + name + '.' + method)
      }
      guard.handle('appshell:plugin:' + name + ':' + method,
        (data, { windowId }) => handlers[method](data, { windowId, userData }))
    }
  }
  return {
    stop() {
      jobs?.stop()
    },
  }
}

module.exports = { registerRuntime }
