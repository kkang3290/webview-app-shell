'use strict'
const { dialog, BrowserWindow } = require('electron')
let busy = false

function valid(value, max) {
  return typeof value === 'string' && value.trim() && value.length <= max
}

async function show(kind, { title, message = '', ok = '确定', cancel = '取消', choices }) {
  if (busy) throw new Error('BUSY')
  const choose = kind === 'choose'
  if (!valid(title, 100) || typeof message !== 'string' || message.length > 1000 ||
      !valid(ok, 40) || !valid(cancel, 40) ||
      (choose && (!Array.isArray(choices) || !choices.length || choices.length > 6 ||
        !choices.every(label => valid(label, 40))))) throw new Error('INVALID_ARGUMENT')
  const buttons = choose ? [...choices, cancel] : kind === 'alert' ? [ok] : [ok, cancel]
  const cancelId = buttons.length - 1
  const options = { message: title, detail: message, buttons, cancelId, defaultId: cancelId, noLink: true }
  const owner = BrowserWindow.getFocusedWindow()
  busy = true
  try {
    const { response } = await (owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options))
    return choose ? { index: response >= 0 && response < cancelId ? response : null } : { confirmed: response === 0 }
  } finally { busy = false }
}

exports.alert = data => show('alert', data)
exports.confirm = data => show('confirm', data)
exports.choose = data => show('choose', data)
