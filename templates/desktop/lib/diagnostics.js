'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { atomicWrite } = require('./store')

// 只保存宿主生成的事件，不持久化页面返回的字符串、报错或地址。
const events = new Set(['navigation', 'loaded', 'content', 'ready', 'timeout', 'blank', 'inconclusive',
  'unresponsive', 'renderer_gone', 'renderer_crash', 'load_failed', 'wait', 'retry'])

function createDiagnostics({ config, userData, guard }) {
  const { appId, version, build, environment, platform, diagnostics } = config.runtime
  if (!diagnostics) return null
  const app = { appId, version, build, environment, platform }
  const file = path.join(userData, 'appshell-startup.json')
  let entries = []
  try {
    entries = JSON.parse(fs.readFileSync(file, 'utf8')).slice(-64)
      .filter(e => events.has(e?.event) && Number.isSafeInteger(e.at) && Number.isSafeInteger(e.elapsedMs))
      .map(({ event, at, elapsedMs }) => ({ event, at, elapsedMs }))
  } catch { /* 首次启动或历史不可读，诊断不应阻止启动。 */ }
  let writes = Promise.resolve()
  function save() {
    const json = JSON.stringify(entries)
    const write = writes.then(() => atomicWrite(file, json))
    writes = write.catch(() => {})
    return write
  }
  const report = () => ({ schemaVersion: 1, app, ...diagnostics, events: [...entries] })
  let current
  function handle(method, fn) {
    guard.handle('appshell:diagnostics:' + method, async (_, { windowId }) => {
      if (windowId !== 'main') throw new Error('diagnostics requires main window')
      return fn()
    })
  }
  handle('getReport', async () => { await writes; return report() })
  handle('clear', () => { entries = []; return save() })
  handle('markReady', () => current?.ready())

  function attach(win, { dialog, clipboard, retry }) {
    const wc = win.webContents
    let generation = 0, timer, controller, started = performance.now(), phase = 'idle'
    let loaded = false
    let shown = win.isVisible()
    const record = event => {
      const elapsedMs = Math.max(0, Math.round(performance.now() - started))
      entries.push({ event, at: Date.now(), elapsedMs })
      if (entries.length > 64) entries.shift()
      void save()
    }
    const cancel = () => {
      clearTimeout(timer)
      generation++
      controller?.abort()
      controller = undefined
    }
    const complete = event => {
      if (phase === 'idle' || phase === 'complete') return
      cancel()
      phase = 'complete'
      record(event)
    }
    const session = { ready: () => complete('ready') }
    current = session
    async function prompt(id) {
      while (generation === id && !win.isDestroyed()) {
        const { response } = await dialog.showMessageBox(win, {
          signal: controller.signal, type: 'warning', message: '页面未能正常启动',
          detail: '可以继续等待，或重新加载首页。重新加载可能丢失未保存的内容。',
          buttons: ['重新加载', '复制诊断', '继续等待'], defaultId: 2, cancelId: 2, noLink: true,
        })
        if (generation !== id || win.isDestroyed()) return
        if (response === 1) { clipboard.writeText(JSON.stringify(report())); continue }
        phase = 'waiting'
        record(response === 0 ? 'retry' : 'wait')
        if (response === 0) retry()
        return
      }
    }
    const active = () => !win.isMinimized() && win.isVisible()
    function fail(event) {
      if (phase === 'failed' || phase === 'prompt') return
      cancel()
      phase = 'failed'
      record(event)
      if (!shown) win.show()
      if (active()) showFailure()
    }
    function showFailure() {
      if (phase !== 'failed') return
      phase = 'prompt'
      controller = new AbortController()
      const id = generation
      void prompt(id).catch(() => { if (id === generation) phase = 'waiting' })
    }
    function schedule() {
      cancel()
      phase = 'loading'
      timer = setTimeout(check, diagnostics.startupTimeoutMs)
    }
    function check() {
      if (!shown) win.show()
      if (!active()) { phase = 'paused'; return }
      const id = generation
      timer = setTimeout(() => fail('unresponsive'), 2000)
      wc.executeJavaScript(config.startupProbe).then(result => {
        if (generation !== id) return
        if (result === 'hidden') schedule()
        else if (result === 'content' || result === 'inconclusive') complete(result)
        else fail(result === 'blank' && loaded ? 'blank' : 'timeout')
      }, () => { if (generation === id) fail('load_failed') })
    }
    wc.on('did-start-navigation', details => {
      if (!details.isMainFrame || details.isSameDocument) return
      loaded = false
      started = performance.now()
      record('navigation')
      schedule()
    })
    wc.on('did-finish-load', () => {
      if (phase === 'idle') return
      loaded = true
      record('loaded')
      // 在超时弹窗出现后加载成功，自动模式下允许新内容解除提示。
      if (phase !== 'prompt' || diagnostics.readiness !== 'auto') return
      const id = generation
      wc.executeJavaScript(config.startupProbe).then(result => {
        if (id === generation && result === 'content') complete('content')
      }, () => {})
    })
    wc.on('did-fail-load', (_, code, _description, _url, mainFrame) => {
      if (mainFrame && code !== -3 && phase !== 'idle') fail('load_failed')
    })
    wc.on('render-process-gone', (_, details) => {
      const event = details?.reason === 'crashed' ? 'renderer_crash' : 'renderer_gone'
      if (phase === 'failed' || phase === 'prompt') record(event)
      else fail(event)
    })
    function pause() {
      if (phase === 'loading') { cancel(); phase = 'paused' }
    }
    function resume() {
      shown = true
      if (phase === 'paused') schedule()
      else if (phase === 'failed' && active()) showFailure()
    }
    win.on('show', resume)
    win.on('restore', resume)
    win.on('hide', pause)
    win.on('minimize', pause)
    win.once('closed', () => {
      cancel()
      phase = 'idle'
      if (current === session) current = undefined
    })
  }
  return { attach }
}

module.exports = { createDiagnostics }
