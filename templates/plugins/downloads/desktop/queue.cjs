'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const MAX_BYTES = 512 * 1024 * 1024
const active = state => state === 'running' || state === 'queued'
const publicTask = ({ id, name, received, total, state, error }) => ({ id, name, received, total, state, error })
const validName = name => typeof name === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(name) && !name.endsWith('.')
function validUrl(url) {
  if (typeof url !== 'string' || !URL.canParse(url)) return false
  const parsed = new URL(url)
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password
}

function parseContentLength(header) {
  if (header == null) return null
  const trimmed = header.trim()
  if (!/^\d+$/.test(trimmed)) return NaN
  const value = Number(trimmed)
  return Number.isSafeInteger(value) ? value : NaN
}

function publishFile(temp, target) {
  try {
    fs.linkSync(temp, target)
    fs.unlinkSync(temp)
    return
  } catch (error) {
    if (!['EPERM', 'EXDEV', 'ENOTSUP'].includes(error.code)) throw error
  }
  try {
    fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL)
  } catch (error) {
    if (error.code !== 'EEXIST') fs.rmSync(target, { force: true })
    throw error
  }
  fs.unlinkSync(temp)
}

function restore(file) {
  const row = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!row || path.basename(file) !== row.id + '.json' || !validName(row.name) ||
      !Number.isSafeInteger(row.received) || row.received < 0 ||
      (row.total != null && (!Number.isSafeInteger(row.total) || row.total < 0))) return
  const task = { ...publicTask(row), total: row.total ?? null, error: row.error ?? null }
  if (['completed', 'cancelled'].includes(row.state)) return task
  if (!(active(row.state) || ['paused', 'failed'].includes(row.state)) || !validUrl(row.url)) return
  return { ...task, url: row.url, validator: typeof row.validator === 'string' ? row.validator : null }
}

function createQueue(userData, request = fetch) {
  const dir = path.join(userData, 'appshell-downloads')
  const files = path.join(userData, 'appshell-files')
  for (const folder of [dir, files]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const jobs = new Map()
  const targets = row => path.join(files, row.name)
  const part = row => path.join(dir, row.id + '.part')
  const record = row => path.join(dir, row.id + '.json')

  function persist(row) {
    const { controller, work, ...data } = row
    const dest = record(row)
    try {
      fs.writeFileSync(dest + '.new', JSON.stringify(data), { mode: 0o600 })
      fs.renameSync(dest + '.new', dest)
    } catch { throw new Error('FILE_ERROR') }
  }

  function get({ id }) {
    if (!jobs.has(id)) throw new Error('NOT_FOUND')
    return jobs.get(id)
  }

  async function transfer(row, signal) {
    const temp = part(row)
    const size = fs.existsSync(temp) ? fs.statSync(temp).size : 0
    const offset = row.validator ? size : 0
    const headers = { 'accept-encoding': 'identity' }
    if (offset) {
      headers.range = 'bytes=' + offset + '-'
      headers['if-range'] = row.validator
    }
    const res = await request(row.url, { headers, signal, redirect: 'error', credentials: 'omit' })
    signal.throwIfAborted()
    const tag = res.headers.get('etag')
    const validator = tag && !tag.startsWith('W/') ? tag : res.headers.get('last-modified')
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range'))
    const append = res.status === 206
    const encoding = res.headers.get('content-encoding')
    const hasLength = res.headers.has('content-length')
    const contentLength = hasLength ? parseContentLength(res.headers.get('content-length')) : null
    if ((encoding && encoding !== 'identity') || !res.body || Number.isNaN(contentLength) || (append
      ? !offset || !range || +range[1] !== offset || +range[2] + 1 !== +range[3] || +range[3] <= offset ||
        (contentLength != null && contentLength !== +range[3] - offset) ||
        (validator && validator !== row.validator) || (row.total != null && row.total !== +range[3])
      : res.status !== 200)) {
      await res.body?.cancel()
      throw new Error(append ? 'INVALID_RANGE' : 'HTTP_ERROR')
    }
    const expectedTotal = append ? +range[3] : contentLength
    if ((expectedTotal != null && expectedTotal > MAX_BYTES) || (append && offset > MAX_BYTES)) {
      await res.body?.cancel()
      throw new Error('TOO_LARGE')
    }
    signal.throwIfAborted()
    const stream = await fs.promises.open(temp, append ? 'a' : 'w', 0o600)
    try {
      signal.throwIfAborted()
      row.total = expectedTotal
      row.validator = append ? row.validator : validator
      row.received = append ? offset : 0
      persist(row)
      for await (const bytes of res.body) {
        signal.throwIfAborted()
        if (row.received + bytes.length > MAX_BYTES) {
          await res.body.cancel()
          throw new Error('TOO_LARGE')
        }
        await stream.writeFile(bytes)
        row.received += bytes.length
      }
      if (row.total != null && row.total !== row.received) throw new Error('INCOMPLETE')
      await stream.sync()
    } finally { await stream.close() }
    signal.throwIfAborted()
    publishFile(temp, targets(row))
    row.state = 'completed'
    row.total = row.received
    delete row.url
  }

  function start(row) {
    persist({ ...row, state: 'running', error: null })
    row.controller = new AbortController()
    row.state = 'running'
    row.error = null
    row.work = transfer(row, row.controller.signal).catch(error => {
      if (!row.controller.signal.aborted) {
        row.state = 'failed'
        row.error = error.code === 'EEXIST' ? 'ALREADY_EXISTS'
          : ['INVALID_RANGE', 'INCOMPLETE', 'HTTP_ERROR', 'FILE_ERROR', 'TOO_LARGE'].includes(error.message) ? error.message : 'DOWNLOAD_ERROR'
      }
    }).finally(() => {
      delete row.controller
      delete row.work
      // 传输已在后台脱离 IPC 调用，磁盘写入失败也应允许用户查询任务。
      try { persist(row) } catch { row.error = 'FILE_ERROR' }
    })
    return publicTask(row)
  }

  for (const filename of fs.readdirSync(dir)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(filename)) continue
    let row
    try { row = restore(path.join(dir, filename)) } catch { continue }
    if (!row) continue
    jobs.set(row.id, row)
    if (active(row.state)) {
      try { start(row) } catch { row.state = 'failed'; row.error = 'FILE_ERROR' }
    }
  }

  return {
    async enqueue({ name, url }) {
      if (!validName(name) || !validUrl(url)) throw new Error('INVALID_ARGUMENT')
      if (fs.existsSync(path.join(files, name)) || [...jobs.values()].some(job => job.name === name &&
        !['completed', 'cancelled'].includes(job.state))) throw new Error('ALREADY_EXISTS')
      const row = { id: randomUUID(), url, name, total: null, received: 0 }
      const result = start(row)
      jobs.set(row.id, row)
      return result
    },
    async list() { return { tasks: [...jobs.values()].map(publicTask) } },
    async get(input) { return publicTask(get(input)) },
    async pause(input) {
      const row = get(input)
      if (!active(row.state)) throw new Error('INVALID_STATE')
      row.state = 'paused'
      row.controller.abort()
      await row.work
      return publicTask(row)
    },
    async resume(input) {
      const row = get(input)
      if (row.work || !['paused', 'failed'].includes(row.state)) throw new Error('INVALID_STATE')
      return start(row)
    },
    async cancel(input) {
      const row = get(input)
      if (['completed', 'cancelled'].includes(row.state)) throw new Error('INVALID_STATE')
      row.state = 'cancelled'
      row.controller?.abort()
      await row.work
      fs.rmSync(part(row), { force: true })
      delete row.url
      row.received = 0
      row.error = null
      persist(row)
      return publicTask(row)
    },
    async remove(input) {
      const row = get(input)
      if (row.work || !['cancelled','completed','failed'].includes(row.state)) throw new Error('INVALID_STATE')
      fs.rmSync(part(row), { force: true })
      fs.unlinkSync(record(row))
      jobs.delete(row.id)
    },
  }
}

module.exports = { createQueue }
