'use strict'

const path = require('node:path')
const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const limit = 10 * 1024 * 1024

async function directory({ userData }) {
  const root = path.join(userData, 'appshell-files')
  await fs.mkdir(root, { recursive: true })
  return root
}

async function file(ctx, name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(name) || name.endsWith('.')) {
    throw new Error('Invalid file name')
  }
  return path.join(await directory(ctx), name)
}

exports.save = async ({ name, data }, ctx) => {
  const target = await file(ctx, name)
  if (typeof data !== 'string' || data.length > 4 * Math.ceil(limit / 3)) throw new Error('Invalid file data')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > limit) throw new Error('File too large')
  const tmp = path.join(path.dirname(target), '.' + randomUUID())
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })
    await fs.rename(tmp, target)
  } finally { await fs.rm(tmp, { force: true }) }
  return { path: target }
}

exports.read = async ({ name }, ctx) => {
  const target = await file(ctx, name)
  const stat = await fs.lstat(target)
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid file')
  return { data: await fs.readFile(target, 'base64') }
}

exports.list = async (_, ctx) => {
  const entries = await fs.readdir(await directory(ctx), { withFileTypes: true })
  return { names: entries.filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => entry.name) }
}

exports.remove = async ({ name }, ctx) => fs.rm(await file(ctx, name), { force: true })

exports.stat = async ({ name }, ctx) => {
  const source = await file(ctx, name)
  try {
    const meta = await fs.lstat(source)
    if (!meta.isFile()) throw new Error('FILE_ERROR')
    return { name, size: meta.size, modifiedAt: Math.trunc(meta.mtimeMs) }
  } catch (error) {
    throw new Error(error.code === 'ENOENT' ? 'NOT_FOUND' : 'FILE_ERROR')
  }
}

exports.rename = async ({ name, to }, ctx) => {
  const source = await file(ctx, name)
  const target = await file(ctx, to)
  try {
    if (!(await fs.lstat(source)).isFile()) throw new Error('FILE_ERROR')
    // 同一私有目录内先建立新名称，若其他窗口抢先创建了目标则保留两份原文件。
    await fs.link(source, target)
    await fs.unlink(source)
    return { path: target }
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('ALREADY_EXISTS')
    throw new Error(error.code === 'ENOENT' ? 'NOT_FOUND' : 'FILE_ERROR')
  }
}

exports.preview = async ({ name }, ctx) => {
  const source = await file(ctx, name)
  if (!/\.(pdf|txt|png|jpe?g|gif|webp)$/i.test(name)) throw new Error('UNSUPPORTED')
  if (!(await fs.lstat(source).catch(() => null))?.isFile()) throw new Error('NOT_FOUND')
  const { BrowserWindow, shell } = require('electron')
  const owner = BrowserWindow.getFocusedWindow()
  if (process.platform === 'darwin' && owner) owner.previewFile(source)
  else if (await shell.openPath(source)) throw new Error('UNAVAILABLE')
  return { presented: true }
}
