'use strict'
const { dialog } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const extensions = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif']
let busy = false

exports.pick = async () => {
  if (busy) throw new Error('BUSY')
  busy = true
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'], filters: [{ name: '图片', extensions }],
    })
    if (canceled || !filePaths.length) throw new Error('CANCELLED')
    const extension = path.extname(filePaths[0]).slice(1).toLowerCase()
    if (!extensions.includes(extension)) throw new Error('UNSUPPORTED')
    const file = await fs.open(filePaths[0], 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size === 0) throw new Error('INVALID_RESULT')
      if (stat.size > 10485760) throw new Error('TOO_LARGE')
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset)
        if (!bytesRead) throw new Error('READ_FAILED')
        offset += bytesRead
      }
      return { mimeType: 'image/' + (extension === 'jpg' ? 'jpeg' : extension), data: bytes.toString('base64') }
    } finally { await file.close() }
  } finally { busy = false }
}
