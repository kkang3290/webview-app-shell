'use strict'
const { dialog, BrowserWindow } = require('electron')
const fsp = require('node:fs/promises')
const path = require('node:path')
const extensions = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif']
const LIMIT = 10485760
let busy = false

function detectImageMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes.length >= 6) {
    const head6 = bytes.subarray(0, 6).toString('ascii')
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxSize = Math.min(bytes.readUInt32BE(0), bytes.length, 64)
    const brands = [bytes.subarray(8, 12).toString('ascii')]
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
      brands.push(bytes.subarray(offset, offset + 4).toString('ascii'))
    }
    if (brands.some(b => b === 'avif' || b === 'avis')) return 'image/avif'
    if (brands.some(b => ['heic', 'heix', 'hevc', 'hevx'].includes(b))) return 'image/heic'
    if (brands.some(b => ['mif1', 'msf1', 'heif', 'heis', 'heim', 'hevm'].includes(b))) return 'image/heif'
  }
  return null
}

exports.pick = async () => {
  if (busy) throw new Error('BUSY')
  busy = true
  try {
    const owner = BrowserWindow.getFocusedWindow()
    const options = { properties: ['openFile'], filters: [{ name: '图片', extensions }] }
    const { canceled, filePaths } = await (owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options))
    if (canceled || !filePaths.length) throw new Error('CANCELLED')
    const extension = path.extname(filePaths[0]).slice(1).toLowerCase()
    if (!extensions.includes(extension)) throw new Error('UNSUPPORTED')
    const file = await fsp.open(filePaths[0], 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size === 0) throw new Error('INVALID_RESULT')
      if (stat.size > LIMIT) throw new Error('TOO_LARGE')
      const bytes = await fsp.readFile(file)
      if (!bytes.length) throw new Error('INVALID_RESULT')
      if (bytes.length > LIMIT) throw new Error('TOO_LARGE')
      const mimeType = detectImageMime(bytes)
      if (!mimeType) throw new Error('UNSUPPORTED')
      return { mimeType, data: bytes.toString('base64') }
    } finally { await file.close() }
  } finally { busy = false }
}
