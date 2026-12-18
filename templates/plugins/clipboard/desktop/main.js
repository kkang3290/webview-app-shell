'use strict'
const { clipboard } = require('electron')
const MAX_BYTES = 1024 * 1024
exports.readText = () => ({ text: clipboard.readText() })
exports.writeText = ({ text }) => {
  if (typeof text !== 'string') throw new Error('INVALID_ARGUMENT')
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('TOO_LARGE')
  clipboard.writeText(text)
}
