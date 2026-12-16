import { shell, t } from './ui.js'

const el = id => document.getElementById(id)
const redraw = []
const showError = (id, error) => { el(id).textContent = error.code ?? error.message }
const dialogs = shell.supports('dialogs.confirm')

function checkout() {
  const code = 'APP-SHELL-DEMO'
  const scan = shell.supports('payments.scan')
  const order = { id: 'DEMO-001', amountMinor: 109, currency: 'CNY' }
  let status
  shell.payments.configure({
    resolve(input) {
      if (input.code !== code) throw new Error(t('请使用演示码。'))
      return { ...order, merchant: t('演示商户（不会扣款）'), expiresAt: Date.now() + 60000 }
    },
    authorize() {},
    query: () => ({ ...order, status: 'paid' }),
  })
  function render() {
    el('pay-note').textContent = t('本地演示，不会扣款。') + (scan ? ' ' + t('仅识别内容为 APP-SHELL-DEMO 的二维码。') : '')
    if (status) el('pay-status').textContent = t(status) + ' · CNY 1.09'
  }
  async function review(useScanner) {
    el('demo-pay').disabled = el('scan-pay').disabled = true
    el('pay-status').textContent = ''
    status = null
    try {
      const prepared = useScanner ? await shell.payments.scan() : await shell.payments.prepare({ code })
      const result = await shell.payments.pay({ id: prepared.id })
      status = result.status === 'paid' ? '模拟支付完成' : '已取消'
      render()
    } catch (error) { showError('pay-status', error) }
    finally { el('demo-pay').disabled = el('scan-pay').disabled = false }
  }
  el('demo-pay').onclick = () => review(false)
  el('scan-pay').hidden = !scan
  el('scan-pay').onclick = () => review(true)
  el('checkout').hidden = false
  redraw.push(render)
}

function counter() {
  const id = 'demo-counter'
  const toggle = el('task-toggle')
  let interval = 0, count = 0
  function render() {
    toggle.textContent = t(interval ? '停止任务' : '设置间隔')
    el('task-status').textContent = interval
      ? t('每 {n} 秒执行，已运行 {count} 次。', { n: interval, count })
      : t('回到前台时继续计数。')
  }
  toggle.onclick = async () => {
    toggle.disabled = true
    try {
      if (interval) {
        await shell.tasks.cancel({ id })
        interval = 0
      } else {
        const values = [5, 15, 30]
        let index = 0
        if (shell.supports('dialogs.choose')) {
          const choice = await shell.dialogs.choose({ title: t('选择执行间隔'), cancel: t('取消'),
            choices: values.map(n => t('{n} 秒', { n })) })
          if (choice.index === null) return
          index = choice.index
        }
        count = 0
        await shell.tasks.schedule({ id, intervalMs: values[index] * 1000, run() { count++; render() } })
        interval = values[index]
      }
      render()
    } catch (error) { showError('task-status', error) }
    finally { toggle.disabled = false }
  }
  el('foreground').hidden = false
  redraw.push(render)
}

async function transfer() {
  const id = 'demo-upload'
  const input = el('upload-file')
  const url = el('upload-url')
  const start = el('upload-start')
  const pause = el('upload-pause')
  const remove = el('upload-remove')
  const meter = el('upload-meter')
  const status = el('upload-status')
  let record = await shell.uploads.get({ id })
  let running = false
  function render() {
    const complete = record?.state === 'complete'
    el('upload-note').textContent = t('使用服务端创建的 tus 会话。重启后，请再次填写地址并选择原文件。')
    url.disabled = input.disabled = running
    start.disabled = running || !url.value.trim() || !input.files.length
    start.hidden = complete || running
    start.textContent = t(record ? '继续上传' : '开始上传')
    pause.hidden = !running
    remove.hidden = running || !record
    meter.hidden = !record
    if (record) {
      meter.max = record.size
      meter.value = record.offset
      const state = { complete: '上传完成', paused: '已暂停', uploading: '上传中' }[record.state]
      status.textContent = t(state) + ' · ' + Math.floor(record.offset / record.size * 100) + '% · ' +
        record.offset.toLocaleString() + ' / ' + record.size.toLocaleString() + ' B'
    } else status.textContent = ''
  }
  input.onchange = url.oninput = render
  start.onclick = async () => {
    running = true
    render()
    status.textContent = t('正在校验文件…')
    const upload = record ? shell.uploads.resume : shell.uploads.upload
    let failure
    try {
      record = await upload({ id, url: url.value.trim(), file: input.files[0],
        onProgress(progress) { record = progress; render() } })
    } catch (error) {
      failure = error
      record = await shell.uploads.get({ id }).catch(() => null)
    } finally {
      running = false
      render()
    }
    if (failure?.code === 'UPLOAD_MISMATCH') status.textContent = t('文件或会话不匹配。')
    else if (failure && failure.code !== 'PAUSED') showError('upload-status', failure)
    else if (failure && !record) status.textContent = t('已暂停')
  }
  pause.onclick = () => shell.uploads.pause({ id })
  remove.onclick = async () => {
    try {
      const title = t('仅移除本地记录？')
      if (dialogs ? !(await shell.dialogs.confirm({ title })).confirmed : !window.confirm(title)) return
      await shell.uploads.remove({ id })
      record = null
      url.value = input.value = ''
      render()
    } catch (error) { showError('upload-status', error) }
  }
  redraw.push(render)
  el('transfer').hidden = false
}

if (dialogs) checkout()
if (shell.supports('tasks.schedule')) counter()
if (shell.supports('uploads.upload')) {
  try { await transfer() } catch (error) {
    el('transfer').hidden = false
    showError('upload-status', error)
  }
}
const render = () => redraw.forEach(update => update())
render()
window.addEventListener('demo:language', render)
el('workflows').hidden = !redraw.length
