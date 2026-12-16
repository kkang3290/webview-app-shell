// 以独立函数传给测试 WebView。只依赖示例页面的公开控件，不调用 SDK 内部方法。
export async function runFlow(appId, marker) {
  const el = id => document.getElementById(id)
  const area = el('account')
  const steps = []
  const wait = async (condition, step) => {
    const end = Date.now() + 4000
    while (Date.now() < end) {
      if (area.getAttribute('aria-busy') !== 'true' && condition()) return
      await new Promise(done => setTimeout(done, 50))
    }
    throw new Error('Timed out at ' + step)
  }
  const find = () => Array.from(el('messages').children).find(row => row.firstElementChild.textContent === marker)
  const signed = value => area.dataset.signedIn === String(value)
  if (!area || area.hidden || area.dataset.appId !== appId || area.dataset.environment !== 'test') {
    return { ok: false, error: 'Expected the runtime example in the test environment' }
  }
  if (!signed(false)) return { ok: false, error: 'Use a signed-out test profile' }
  let error
  try {
    el('account-toggle').click()
    await wait(() => signed(true), 'login')
    steps.push('login')
    if (area.dataset.pending !== '0') throw new Error('Existing changes in test profile')
    const unread = Number(area.dataset.unread)
    el('draft').value = marker
    el('draft').dispatchEvent(new Event('input', { bubbles: true }))
    el('queue-note').click()
    await wait(() => area.dataset.pending === '1' && !find(), 'queue')
    steps.push('queued')
    el('sync-now').click()
    await wait(() => area.dataset.pending === '0' && find()?.dataset.unread === 'true' &&
      Number(area.dataset.unread) === unread + 1, 'sync')
    steps.push('synced')
    find().querySelector('[data-command=read]').click()
    await wait(() => find()?.dataset.unread === 'false' && Number(area.dataset.unread) === unread, 'read')
    steps.push('read')
  } catch (cause) { error = cause.message }
  finally {
    if (signed(true)) {
      try {
        if (find()) {
          find().querySelector('[data-command=remove]').click()
          await wait(() => !find(), 'remove')
        }
      } catch (cause) { error ??= cause.message }
      el('account-toggle').click()
      try {
        await wait(() => signed(false), 'logout')
        steps.push('logout')
      } catch (cause) { error ??= cause.message }
    }
  }
  return { ok: !error, steps, error }
}
