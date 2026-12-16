import { shell, t } from './ui.js'

const el = id => document.getElementById(id)
const status = el('services-status')
const toggle = el('monitor-toggle')
const metrics = el('metrics')
let active = false

function button(id, handle) {
  const control = el(id)
  control.hidden = false
  control.onclick = async () => {
    control.disabled = true
    status.textContent = ''
    try { await handle() }
    catch (error) { status.textContent = error.code ?? error.message }
    finally { control.disabled = false }
  }
}

async function checkStorage() {
  const vault = shell.secureStorage
  if (!(await vault.isAvailable()).available) {
    status.textContent = t('安全存储暂不可用。')
    return
  }
  const key = 'demo.' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  await vault.set(key, 'App Shell')
  let ok
  try { ok = await vault.get(key) === 'App Shell' }
  finally { await vault.remove(key) }
  status.textContent = t(ok ? '测试数据已写入、读回并删除。' : '测试数据校验失败。')
}

async function renderFlags() {
  if (!shell.supports('remoteConfig')) return
  const { source, revision, values } = await shell.remoteConfig.snapshot()
  const label = { defaults: '内置配置', cache: '缓存配置', remote: '远程配置' }
  const parts = [t(label[source]) + (revision ? ' · v' + revision : '')]
  if (shell.supports('browser.open') && typeof values.showBrowser === 'boolean') {
    el('webpage').hidden = !values.showBrowser
    parts.push(t(values.showBrowser ? '已显示浏览器入口' : '已隐藏浏览器入口'))
  }
  el('flags-status').textContent = parts.join(' · ')
}

function renderToggle() {
  toggle.textContent = t(active ? '停止页面监控' : '开启页面监控')
  toggle.setAttribute('aria-pressed', String(active))
}

async function renderReport() {
  const { summary, events } = await shell.monitor.getReport()
  const ms = value => value == null ? '—' : value + ' ms'
  const rows = [
    ['页面加载', ms(events.filter(e => e.event === 'load').at(-1)?.durationMs)],
    ['页面错误', summary.pageErrors],
    ['请求失败 / 总数', summary.requestFailures + ' / ' + summary.requests],
    ['请求耗时 P95', ms(summary.requestP95Ms)],
    ['原生崩溃', summary.nativeCrashes],
    ['渲染进程崩溃', summary.rendererCrashes],
  ]
  metrics.replaceChildren(...rows.map(([label, value]) => {
    const item = document.createElement('div')
    const dt = document.createElement('dt')
    const dd = document.createElement('dd')
    dt.textContent = t(label)
    dd.textContent = String(value)
    item.append(dt, dd)
    return item
  }))
  metrics.hidden = false
  status.textContent = t('仅统计本机最近记录，未配置上报。')
}

async function setup() {
  if (!shell.supports('monitor')) return
  if (shell.supports('secureStorage.set')) button('secure-check', checkStorage)
  if (shell.supports('remoteConfig.refresh')) button('flags-refresh', async () => {
    await shell.remoteConfig.refresh()
    if (!metrics.hidden) await renderReport()
  })
  button('monitor-toggle', async () => {
    if (active) await shell.monitor.stop()
    else await shell.monitor.start()
    active = !active
    renderToggle()
  })
  button('monitor-report', renderReport)
  const refresh = () => renderFlags().catch(error => { status.textContent = error.code })
  if (shell.supports('remoteConfig')) await shell.remoteConfig.on('change', refresh)
  window.addEventListener('demo:language', () => {
    renderToggle()
    refresh()
    if (!metrics.hidden) renderReport().catch(error => { status.textContent = error.code })
  })
  window.addEventListener('pageshow', refresh)
  await refresh()
  el('services').hidden = false
}
setup().catch(error => { status.textContent = error.code })
