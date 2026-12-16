import { shell, t } from './ui.js'

const el = id => document.getElementById(id)
const section = el('account')
const status = el('account-status')
const draft = el('draft')
const signedInKey = 'runtime.demo.signedIn'
const demo = { id: 'demo', scopes: ['notes.write'] }
let busy = false

// 体验账号仅演示业务接口。真实应用应由业务身份服务恢复用户和校验授权。
const provider = {
  restore: async () => (await shell.storage.get(signedInKey)) === true ? demo : null,
  async signIn() {
    await shell.storage.set(signedInKey, true)
    return demo
  },
  signOut: () => shell.storage.remove(signedInKey),
}

async function start() {
  await shell.sync.start({
    auto: false,
    async send(item) {
      // 重试同一条留言复用消息 ID，避免重复投递。
      await shell.inbox.add({ id: item.id, title: 'Note', body: item.payload.text })
      return { status: 'accepted' }
    },
  })
}

function action(operation) {
  return async () => {
    if (busy) return
    busy = true
    section.setAttribute('aria-busy', 'true')
    status.textContent = ''
    try { await operation() }
    catch (error) { status.textContent = error.message }
    finally {
      try { await render() } catch (error) { status.textContent = error.message }
      busy = false
      section.setAttribute('aria-busy', 'false')
    }
  }
}

function row(message) {
  const li = document.createElement('li')
  li.dataset.unread = String(!message.readAt)
  const body = document.createElement('span')
  body.textContent = message.body
  li.append(body)
  function button(key, name, fn) {
    const node = document.createElement('button')
    node.type = 'button'
    node.textContent = t(key)
    node.dataset.command = name
    node.className = name === 'remove' ? 'danger' : 'secondary'
    node.onclick = action(() => fn({ id: message.id }))
    li.append(node)
  }
  if (!message.readAt) button('标为已读', 'read', shell.inbox.markRead)
  button('删除', 'remove', shell.inbox.remove)
  return li
}

async function render() {
  const user = await shell.auth.current()
  const messages = user ? await shell.inbox.list() : []
  const pending = user ? (await shell.sync.list()).length : 0
  const unread = messages.filter(item => !item.readAt).length
  el('account-toggle').textContent = t(user ? '退出账号' : '登录体验账号')
  el('demo-description').textContent = t('本地演示，留言和账号数据只保存在此设备。')
  el('account-panel').hidden = !user
  el('read-all').disabled = unread === 0
  el('sync-now').disabled = pending === 0
  el('account-summary').textContent = t('待同步 {pending} · 未读 {unread}', { pending, unread })
  el('messages').replaceChildren(...messages.map(row))
  Object.assign(section.dataset, { signedIn: String(!!user), pending, unread })
}

async function setup() {
  const info = await shell.ready()
  if (!shell.supports('sync')) return
  if (await shell.auth.configure(provider)) await start()
  el('account-toggle').onclick = action(async () => {
    if (await shell.auth.current()) {
      draft.value = ''
      await shell.auth.signOut()
    } else {
      await shell.auth.signIn()
      await start()
    }
  })
  el('queue-note').onclick = action(async () => {
    const text = draft.value.trim()
    if (!text) { status.textContent = t('请先填写留言。'); return }
    await shell.auth.require({ scopes: ['notes.write'] })
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
    await shell.sync.enqueue({ id, kind: 'note', payload: { text } })
    draft.value = ''
    status.textContent = t('已保存，点击立即同步后可在消息中心查看。')
  })
  el('sync-now').onclick = action(async () => {
    const result = await shell.sync.flush()
    status.textContent = t(result.status === 'idle' ? '已同步到本地消息中心。'
      : result.status === 'offline' ? '留言已保留，请联网后重试。' : '同步未完成，请稍后重试。')
  })
  el('read-all').onclick = action(() => shell.inbox.markAllRead())
  window.addEventListener('demo:language', action(async () => {}))
  await render()
  Object.assign(section.dataset, { appId: info.appId, environment: info.environment })
  section.hidden = false
}

setup().catch(error => {
  section.hidden = false
  el('account-toggle').disabled = true
  status.textContent = error.message
})
