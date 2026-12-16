'use strict'
const fs = require('node:fs')
const path = require('node:path')

async function getJson(url, signal, request) {
  const response = await request(url, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' })
  if (!response.ok || !response.body) throw new Error('HTTP_ERROR')
  const parts = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 32768) throw new Error('TOO_LARGE')
    parts.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('INVALID_RESULT')
  return data
}

function createJobs(root, runtime, request = fetch) {
  const file = path.join(root, 'appshell-jobs-' + runtime.environment + '.json')
  const registry = new Map()
  const running = new Map()
  const sources = runtime.backgroundJobs ?? {}
  const publicJob = ({ id, source, dueAt, state, data }) => ({ id, source, dueAt, state, data })
  function save() {
    fs.writeFileSync(file + '.tmp', JSON.stringify([...registry.values()]), { mode: 0o600 })
    fs.renameSync(file + '.tmp', file)
  }
  function find({ id }) {
    if (!registry.has(id)) throw new Error('NOT_FOUND')
    return registry.get(id)
  }
  function arm(job) {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const timeout = setTimeout(() => controller.abort(), 15000)
      let data = null, state = 'completed'
      try {
        if (job.source) {
          if (sources[job.source] !== job.url) throw new Error('INVALID_STATE')
          data = await getJson(job.url, controller.signal, request)
        }
      } catch { state = 'failed' }
      finally { clearTimeout(timeout) }
      if (running.get(job.id)?.controller !== controller) return
      running.delete(job.id)
      Object.assign(job, { data, state })
      try { save() } catch { job.state = 'failed'; job.data = null }
    }, Math.max(0, job.dueAt - Date.now()))
    timer.unref?.()
    running.set(job.id, { timer, controller })
  }
  function stop(id) {
    const item = running.get(id)
    if (!item) return
    running.delete(id)
    clearTimeout(item.timer)
    item.controller.abort()
  }
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(saved) || saved.length > 16) throw new Error('STORAGE_ERROR')
    for (const job of saved) {
      if (typeof job?.id !== 'string' || registry.has(job.id) || !Number.isSafeInteger(job.dueAt) ||
          !['scheduled', 'cancelled', 'completed', 'failed'].includes(job.state)) throw new Error('STORAGE_ERROR')
      registry.set(job.id, job)
    }
    for (const job of registry.values()) if (job.state === 'scheduled') arm(job)
  }
  return {
    schedule({ id, source = null, delayMs }) {
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
          !Number.isInteger(delayMs) || delayMs < 1000 || delayMs > 604800000 ||
          (source !== null && (typeof source !== 'string' || !Object.hasOwn(sources, source)))) throw new Error('INVALID_ARGUMENT')
      if (registry.size >= 16 || registry.has(id)) throw new Error('BUSY')
      const job = { id, source, url: source ? sources[source] : null, dueAt: Date.now() + delayMs, state: 'scheduled', data: null }
      registry.set(id, job)
      try { save() } catch (error) { registry.delete(id); throw error }
      arm(job)
      return publicJob(job)
    },
    list: () => ({ jobs: [...registry.values()].map(publicJob) }),
    get: input => publicJob(find(input)),
    cancel(input) {
      const job = find(input)
      if (job.state === 'scheduled') {
        job.state = 'cancelled'
        try { save() } catch (error) { job.state = 'scheduled'; throw error }
        stop(job.id)
      }
      return publicJob(job)
    },
    remove(input) {
      const job = find(input)
      if (job.state === 'scheduled') throw new Error('BUSY')
      registry.delete(job.id)
      try { save() } catch (error) { registry.set(job.id, job); throw error }
    },
    stop() { for (const id of running.keys()) stop(id) },
  }
}

module.exports = { createJobs }
