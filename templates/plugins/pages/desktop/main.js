'use strict'
const { BrowserWindow } = require('electron')
let active = false

function escapeHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function requiredText(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('INVALID_ARGUMENT')
  return escapeHtml(value)
}

function optionalText(value, max) {
  if (typeof value !== 'string' || value.length > max) throw new Error('INVALID_ARGUMENT')
  return escapeHtml(value)
}

exports.open = async ({ title, rows, cancel = '返回' }) => {
  if (active) throw new Error('BUSY')
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw new Error('INVALID_ARGUMENT')
  const link = 'appshell-selection://details/'
  const items = rows.map((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('INVALID_ARGUMENT')
    return `<a href="${link}${i}">${requiredText(row.title, 100)}<small>${optionalText(row.detail ?? '', 500)}</small></a>`
  })
  const html = `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>
      :root{color-scheme:light dark}body{font:16px/1.5 system-ui;margin:1.3rem;overflow-wrap:anywhere}
      h1{font-size:1.25rem}a{display:block;padding:.8rem;text-decoration:none;border-bottom:1px solid #8885;color:inherit}
      a:hover,a:focus{background:#587ab422}small{display:block;opacity:.8}
    </style>
    <a href="${link}back">‹ ${optionalText(cancel, 40)}</a><h1>${requiredText(title, 100)}</h1>${items.join('')}`
  const owner = BrowserWindow.getFocusedWindow()
  const win = new BrowserWindow({ parent: owner ?? undefined, modal: Boolean(owner), title,
    width: 460, height: 560, show: false, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  active = true
  try {
    return await new Promise((resolve, reject) => {
      let index = null
      win.once('closed', () => resolve({ index }))
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (event, url) => {
        event.preventDefault()
        if (!url.startsWith(link)) return
        const suffix = url.slice(link.length)
        if (/^\d+$/.test(suffix)) {
          const selected = Number(suffix)
          if (Number.isInteger(selected) && selected >= 0 && selected < rows.length) index = selected
        }
        win.close()
      })
      win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
        .then(() => { if (!win.isDestroyed()) win.show() }, reject)
    })
  } finally {
    if (!win.isDestroyed()) win.destroy()
    active = false
  }
}
