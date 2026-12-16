'use strict'
const { clipboard } = require('electron')
exports.readText = () => ({ text: clipboard.readText() })
exports.writeText = ({ text }) => {
  if (typeof text !== 'string') throw new Error('需要文本')
  clipboard.writeText(text)
}
