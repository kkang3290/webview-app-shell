import { shell, t } from './ui.js'

const el = selector => document.querySelector(selector)
const status = el('#file-status')
const tools = el('#tool-status')
const filesPanel = '/?panel=files'
let transfer
let revision = 0

function updateConnection({ connected }) {
  const badge = el('#connection')
  badge.textContent = connected === false ? t('离线') : connected ? t('已连接') : t('网络状态未知')
  badge.className = connected === false ? 'offline' : ''
  if (connected === false && transfer) status.textContent = t('网络断开，等待重连…')
}

function report(target, error) {
  target.textContent = error.code === 'CANCELLED' ? t('已取消。') : error.message
}

async function listFiles() {
  const version = ++revision
  const names = await shell.files.list()
  const rows = await Promise.all(names.map(async name => {
    const { size } = await shell.files.stat(name)
    const row = document.createElement('div')
    row.className = 'file-row'
    const label = document.createElement('span')
    label.textContent = name + ' · ' + size + ' B'
    row.append(label)
    if (shell.supports('files.preview') && /\.(pdf|txt|jpe?g|png|gif|webp)$/i.test(name)) {
      const preview = document.createElement('button')
      preview.className = 'secondary'
      preview.textContent = t('预览')
      preview.onclick = async () => {
        try { await shell.files.preview(name) } catch (error) { report(status, error) }
      }
      row.append(preview)
    }
    for (const rename of [true, false]) {
      const button = document.createElement('button')
      button.textContent = rename ? t('重命名') : t('删除')
      button.className = rename ? 'secondary' : 'danger'
      button.onclick = async () => {
        try {
          if (rename) {
            const to = prompt(t('新的文件名'), name)
            if (!to || to === name) return
            await shell.files.rename({ name, to })
          } else {
            if (!confirm(t('删除 {name}？', { name }))) return
            await shell.files.remove(name)
          }
          status.textContent = rename ? t('已重命名。') : t('已删除。')
          await listFiles()
        } catch (error) { report(status, error) }
      }
      row.append(button)
    }
    return row
  }))
  if (version === revision) el('#saved').replaceChildren(...(rows.length ? rows : [t('暂无文件')]))
}

async function save(local) {
  if (transfer) return
  const name = el('#filename').value.trim()
  const url = el('#file-url').value.trim()
  const controller = new AbortController()
  transfer = controller
  el('#cancel').hidden = local
  el('#download').disabled = el('#local').disabled = true
  try {
    if ((await shell.files.list()).includes(name) && !confirm(t('覆盖 {name}？', { name }))) return
    if (local) {
      await shell.files.save({ name, data: t('App Shell 本地文件示例') })
    } else {
      status.textContent = t('等待网络或服务器响应…')
      await shell.files.download({
        url, name,
        onProgress({ received, total }) {
          status.textContent = t('已接收') + ' ' + received + (total === null ? '' : ' / ' + total) + ' B'
        },
      }, { signal: controller.signal })
    }
    status.textContent = t('已保存 {name}', { name })
    await listFiles()
  } catch (error) { report(status, error) }
  finally {
    transfer = undefined
    el('#cancel').hidden = true
    el('#download').disabled = el('#local').disabled = false
  }
}

let timer
let taskRevision = 0
let previous = new Map()
const labels = { queued: '等待中', running: '下载中', paused: '已暂停', failed: '下载失败', completed: '下载完成', cancelled: '已取消' }
const commands = { pause: '暂停', resume: '继续', cancel: '取消', remove: '移除记录' }

async function refreshTasks() {
  clearTimeout(timer)
  const revision = ++taskRevision
  const items = await shell.downloads.list()
  if (revision !== taskRevision || el('#file-page').hidden) return
  const rows = items.map(task => {
    const row = document.createElement('div')
    row.className = 'task'
    row.textContent = [task.name, t(labels[task.state]), task.received + ' B', task.error].filter(Boolean).join(' · ')
    const bar = document.createElement('progress')
    if (task.total) { bar.max = task.total; bar.value = task.received }
    if (task.state === 'queued' || task.state === 'running') row.append(bar)
    else row.append(document.createElement('br'))
    const actions = ['running', 'queued'].includes(task.state) ? ['pause', 'cancel']
      : ['failed', 'paused'].includes(task.state) ? ['resume', 'cancel'] : ['remove']
    for (const action of actions) {
      const button = document.createElement('button')
      button.textContent = t(commands[action])
      button.className = action === 'cancel' ? 'danger' : 'secondary'
      button.onclick = async () => {
        button.disabled = true
        try {
          await shell.downloads[action]({ id: task.id })
          await refreshTasks()
        } catch (error) { report(status, error); button.disabled = false }
      }
      row.append(button)
    }
    return row
  })
  el('#queue').hidden = !items.length
  el('#tasks').replaceChildren(...rows)
  const changed = items.some(item => item.state === 'completed' && previous.get(item.id) !== 'completed')
  previous = new Map(items.map(task => [task.id, task.state]))
  if (items.some(item => ['running','queued'].includes(item.state))) {
    timer = setTimeout(() => refreshTasks().catch(error => report(status, error)), 1000)
  }
  if (changed) await listFiles()
}

async function setup() {
  const browser = shell.supports('browser.open')
  const navigation = shell.supports('navigation.getState')
  const files = navigation && ['download', 'list', 'save', 'stat', 'rename', 'remove'].every(key => shell.supports('files.' + key))
  el('#tools').hidden = !browser && !files
  el('#webpage').hidden = !browser
  el('#open-files').hidden = !files
  el('#browse').onclick = async () => {
    tools.textContent = ''
    try { await shell.browser.open({ url: el('#address').value.trim() }) }
    catch (error) { report(tools, error) }
  }
  el('#download').onclick = () => save(false)
  el('#local').onclick = () => save(true)
  el('#cancel').onclick = () => transfer?.abort()
  const background = files && shell.supports('downloads.enqueue')
  el('#background').hidden = !background
  el('#background').onclick = async () => {
    try {
      await shell.downloads.enqueue({ url: el('#file-url').value.trim(), name: el('#filename').value.trim() })
      status.textContent = t('已加入下载队列')
      await refreshTasks()
    } catch (error) { report(status, error) }
  }
  if (navigation) {
    const render = async () => {
      const child = files && new URLSearchParams(window.location.search).get('panel') === 'files'
      el('#home').hidden = child
      el('#file-page').hidden = !child
      try {
        clearTimeout(timer)
        if (child) {
          await listFiles()
          if (background) await refreshTasks()
        }
        else el('#forward').hidden = !(await shell.navigation.getState()).canGoForward
      } catch (error) { report(child ? status : tools, error) }
    }
    window.addEventListener('popstate', render)
    window.addEventListener('demo:language', () => {
      shell.network.getStatus().then(updateConnection)
      render()
    })
    window.addEventListener('pageshow', render)
    window.addEventListener('pagehide', () => clearTimeout(timer))
    el('#open-files').onclick = () => shell.navigation.push({ path: filesPanel }).catch(error => report(tools, error))
    el('#forward').onclick = () => shell.navigation.forward().catch(error => report(tools, error))
    el('#go-back').onclick = async () => {
      try {
        if (!(await shell.navigation.back()).performed) await shell.navigation.replace({ path: '/' })
      } catch (error) { report(status, error) }
    }
    await render()
  }
  updateConnection(await shell.network.getStatus())
  await shell.network.on('change', updateConnection)
  await shell.network.on('reconnect', () => {
    if (transfer) status.textContent = t('网络已恢复，正在等待下载…')
  })
}

setup().catch(error => report(tools, error))
