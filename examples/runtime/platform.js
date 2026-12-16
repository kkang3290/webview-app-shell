import { shell, t } from './ui.js'

const el = id => document.getElementById(id)
const draw = []
function bind(id, output, operation) {
  const button = el(id)
  button.onclick = async () => {
    button.disabled = true
    try { await operation() }
    catch (error) { el(output).textContent = error.code ?? error.message }
    finally { button.disabled = false }
  }
}

function permissions() {
  const titles = { camera: '相机', location: '位置', notifications: '通知', microphone: '麦克风', photos: '照片' }
  const states = { prompt: '可申请', granted: '已允许', denied: '已拒绝', unsupported: '不支持' }
  const output = el('access-status')
  let snapshot
  function render() {
    el('access-note').textContent = t('查看已声明的权限。选择一项可检查授权，申请前会先询问。')
    if (!snapshot) return
    output.textContent = Object.entries(snapshot.states).map(([key, state]) =>
      t(titles[key]) + ' · ' + t(states[state])).join(' / ') || t('未声明权限')
    el('access-settings').hidden = !snapshot.denied.length || !shell.supports('permissions.openSettings')
  }
  bind('access-view', 'access-status', async () => {
    snapshot = await shell.access.snapshot()
    render()
    const names = Object.keys(snapshot.states)
    if (!names.length || !shell.supports('pages.open')) return
    const { index } = await shell.pages.open({ name: 'details', params: {
      title: t('应用权限'), cancel: t('返回'),
      rows: names.map(name => ({ title: t(titles[name]), detail: t(states[snapshot.states[name]]) })),
    } })
    if (index === null) return
    const name = names[index]
    if (snapshot.states[name] !== 'prompt' || !shell.supports('dialogs.confirm')) return
    await shell.access.ensure({ names: [name], rationale: t('允许使用{feature}？', { feature: t(titles[name]) }) })
    snapshot = await shell.access.snapshot()
    render()
  })
  bind('access-settings', 'access-status', () => shell.permissions.openSettings({ name: snapshot.denied[0] }))
  shell.app.on('resume', async () => {
    if (snapshot) { snapshot = await shell.access.snapshot().catch(() => snapshot); render() }
  }).catch(() => {})
  draw.push(render)
  el('access-panel').hidden = false
}

function jobs() {
  const id = 'example-checkpoint'
  const jobs = shell.backgroundJobs
  const states = { scheduled: '已安排', completed: '已完成', cancelled: '已取消', failed: '执行失败' }
  let job
  function render() {
    el('jobs-note').textContent = t('本地任务最早在 5 秒后执行，实际时间由系统决定。')
    el('jobs-start').hidden = job?.state === 'scheduled'
    el('jobs-cancel').hidden = job?.state !== 'scheduled'
    el('jobs-status').textContent = job ? t(states[job.state]) + ' · ' + id : t('尚未安排任务')
  }
  async function refresh() {
    job = (await jobs.list()).jobs.find(item => item.id === id)
    render()
  }
  bind('jobs-start', 'jobs-status', async () => {
    await refresh()
    if (job?.state === 'scheduled') return
    if (job) await jobs.remove({ id })
    job = await jobs.schedule({ id, delayMs: 5000 })
    render()
  })
  bind('jobs-cancel', 'jobs-status', async () => { job = await jobs.cancel({ id }); render() })
  bind('jobs-check', 'jobs-status', refresh)
  const check = () => refresh().catch(error => { el('jobs-status').textContent = error.code })
  shell.app.on('resume', check).catch(() => {})
  draw.push(render)
  el('jobs-panel').hidden = false
  check()
}

async function windows() {
  const id = 'demo-panel'
  const send = el('panel-send')
  const status = el('panel-status')
  let count = 0
  await shell.channels.handle({ topic: 'demo.ready', handler({ from }) {
    if (from !== id) return
    send.disabled = false
    status.textContent = t('辅助窗口已连接')
    return true
  } })
  await shell.on('windows', 'closed', event => {
    if (event.id !== id) return
    send.disabled = true
    status.textContent = t('辅助窗口已关闭')
  })
  bind('panel-open', 'panel-status', async () => {
    await shell.windows.open({ id, kind: 'panel', route: '/panel.html', bounds: { width: 420, height: 320, anchor: 'center' } })
  })
  bind('panel-send', 'panel-status', async () => {
    const reply = await shell.channels.request({ to: id, topic: 'demo.count', data: ++count })
    status.textContent = t('收到第 {n} 次回复', { n: reply })
  })
  el('windows-panel').hidden = false
}

if (shell.supports('access.snapshot')) permissions()
if (shell.supports('backgroundJobs.schedule')) jobs()
if (shell.supports('channels.request')) await windows()
window.addEventListener('demo:language', () => draw.forEach(update => update()))
draw.forEach(update => update())
el('platform').hidden = !draw.length && el('windows-panel').hidden
