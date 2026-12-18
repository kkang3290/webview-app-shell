'use strict'

const { BrowserWindow } = require('electron')
const MAX_WINDOWS = 4
const windows = new Set()

function allowed(value) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
}

exports.open = async ({ url }) => {
  if (!allowed(url)) throw new Error('INVALID_ARGUMENT')
  if (windows.size >= MAX_WINDOWS) throw new Error('BUSY')
  const win = new BrowserWindow({
    width: 980, height: 740, show: false, autoHideMenuBar: true,
    webPreferences: { partition: 'appshell-browser', sandbox: true, nodeIntegration: false, contextIsolation: true },
  })
  windows.add(win)
  win.once('closed', () => windows.delete(win))
  const contents = win.webContents
  contents.session.setPermissionCheckHandler(() => false)
  contents.session.setPermissionRequestHandler((_, __, respond) => respond(false))
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const name of ['will-navigate', 'will-redirect']) {
    contents.on(name, (event, next) => { if (!allowed(next)) event.preventDefault() })
  }
  contents.on('will-frame-navigate', (event, details) => {
    const next = typeof event?.url === 'string' ? event.url : typeof details === 'string' ? details : details?.url
    if (!allowed(next)) event.preventDefault()
  })
  try {
    await win.loadURL(url)
    win.show()
    return { presented: true }
  } catch {
    windows.delete(win)
    win.destroy()
    throw new Error('UNAVAILABLE')
  }
}
