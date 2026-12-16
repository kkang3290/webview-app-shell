import { shell, ShellError, shellPermissions } from 'webview-app-shell/web'

async function example() {
  const info = await shell.ready()
  if (info.platform === 'ios' && shell.supports('Echo.echo')) {
    const result = await shell.call<{ text: string }>('Echo.echo', { text: 'ok' })
    await shell.storage.set('message', result.text)
  }
  const stop = await shell.app.on('launch', event => {
    if (event.source === 'notification') console.log(event.notification.title)
    else console.log(event.url)
  })
  await stop()
  const connected: boolean | null = (await shell.network.getStatus()).connected
  await shell.ui.setTheme({ color: '#000000', darkIcons: true })
  // @ts-expect-error invalid lifecycle name
  await shell.app.on('continue', () => {})
  // @ts-expect-error invalid permission
  await shell.permissions.request({ names: ['wifi'] })
  const permission = await shellPermissions()?.check(['camera'])
  return { connected, permission }
}
example().catch((error: ShellError) => console.error(error.code))

async function reportStartup() {
  await shell.diagnostics.markReady()
  const report = await shell.diagnostics.getReport()
  const json: Blob = await shell.diagnostics.exportReport()
  const duration: number = report.events[0].elapsedMs
  await shell.diagnostics.clear()
  return { json, duration }
}

async function updates() {
  const state = await shell.hotUpdate.history()
  const status: string = (await shell.hotUpdate.check()).status
  if (state.history.length) await shell.hotUpdate.rollback({ version: state.history[0] })
  await shell.hotUpdate.rollback()
  return status
}

async function nativeKit() {
  const photo: Blob = await shell.camera.takePhoto()
  const selected: Blob = await shell.photos.pick()
  const scan: string = (await shell.scanner.scan()).text
  const accuracy: number = (await shell.location.getCurrentPosition({ enableHighAccuracy: true })).accuracy
  await shell.clipboard.writeText(scan)
  const text: string = await shell.clipboard.readText()
  if ((await shell.biometrics.isAvailable()).available) await shell.biometrics.authenticate({ reason: '查看草稿' })
  await shell.share.open({ image: selected, text })
  // @ts-expect-error provide a reason
  await shell.biometrics.authenticate()
  return { photo, accuracy }
}

async function transfers(signal: AbortSignal) {
  await shell.network.waitUntilOnline({ signal })
  const remove = await shell.network.on('reconnect', status => console.log(status.connected))
  const file = await shell.files.download({ url: 'https://example.org/file', name: 'in.bin',
    onProgress: ({ received, total }) => console.log(received, total) }, { timeoutMs: 10000, signal })
  const { modifiedAt } = await shell.files.stat('in.bin')
  await shell.files.rename({ name: 'in.bin', to: 'out.bin' })
  await remove()
  return { file, modifiedAt }
}

async function navigation() {
  const stop = await shell.navigation.on('back', event => event.preventDefault())
  await shell.navigation.push({ path: '/about' })
  await shell.navigation.replace({ path: '/article' })
  if ((await shell.navigation.getState()).canGoBack) await shell.navigation.back()
  await shell.navigation.forward()
  await stop()
  return shell.browser.open({ url: 'https://example.org' })
}

async function delivery() {
  const item = await shell.downloads.enqueue({ name: 'guide.pdf', url: 'https://example.org/guide.pdf' })
  await shell.downloads.pause({ id: item.id })
  await shell.downloads.resume({ id: item.id })
  if ((await shell.downloads.get({ id: item.id })).state === 'completed') await shell.files.preview(item.name)
  if ((await shell.appUpdate.check()).status === 'required') await shell.appUpdate.open()
  await shell.preferences.configure({ messages: { en: { hello: 'Hello' } }, fallback: 'en' })
  await shell.preferences.set({ theme: 'dark', locale: 'en' })
  return shell.preferences.t('hello')
}

async function accountServices() {
  await shell.auth.configure({
    signIn: async ({ method, signal }) => ({ id: 'a', displayName: method, scopes: signal.aborted ? [] : ['write'] }),
    restore: () => null,
    refresh: ({ user }) => user,
    signOut: async () => {},
  })
  await shell.auth.signIn({ method: 'demo' })
  const id: string = (await shell.auth.require({ scopes: ['write'] })).id
  const stop = await shell.inbox.on('change', ({ unread }) => console.log(unread))
  await shell.inbox.add({ id, title: 'Hi' })
  const readAt: number | null = (await shell.inbox.list())[0].readAt
  await shell.inbox.markRead({ id })
  await stop()
  await shell.sync.start({
    async send(item, { user, signal }) {
      console.log(item.kind, user.id, signal.aborted)
      return { status: 'accepted' }
    },
    pull: ({ cursor }) => ({ cursor: cursor ?? 'initial', changes: [{ id, value: 1 }, { id, deleted: true }] }),
  })
  const snapshotCursor: string | null = (await shell.sync.snapshot()).cursor
  await shell.sync.on('snapshot', snapshot => console.log(snapshotCursor, snapshot.items.length))
  await shell.sync.enqueue({ id, kind: 'demo', payload: { readAt } })
  const status: 'idle' | 'offline' | 'retry' | 'conflict' = (await shell.sync.flush()).status
  if (status === 'conflict') await shell.sync.resolve({ id, action: 'retry' })
  // @ts-expect-error operation must include a stable ID
  await shell.sync.enqueue({ kind: 'read', payload: null })
  // @ts-expect-error scopes must be an array
  await shell.auth.require({ scopes: 'write' })
  await shell.auth.signOut()
}

async function services(signal: AbortSignal) {
  if (shell.supports('secureStorage') && (await shell.secureStorage.isAvailable()).available) {
    await shell.secureStorage.set('sample', 'demo')
    const text: string | null = await shell.secureStorage.get('sample')
    await shell.secureStorage.remove('sample')
  }
  await shell.http.configure({ baseUrl: 'https://api.example.org' })
  const { data } = await shell.http.request<{ id: number }>({ path: 'items', retries: 1 }, { signal })
  // @ts-expect-error only GET can be retried
  await shell.http.request({ path: 'items', method: 'POST', retries: 1 })
  const yes: boolean = await shell.remoteConfig.enabled('showBrowser')
  await shell.remoteConfig.on('change', snapshot => console.log(snapshot.revision))
  await shell.monitor.start()
  const report: Blob = await shell.monitor.exportReport()
  const time: number | null = (await shell.monitor.getReport()).summary.requestP95Ms
  await shell.monitor.stop()
  return { data, report, time, yes }
}

async function workflows(file: File) {
  const { index } = await shell.dialogs.choose({ title: 'Pick', choices: ['a', 'b'] })
  await shell.dialogs.confirm({ title: 'Confirm', ok: 'Yes', cancel: 'No' })
  shell.payments.configure({
    async resolve({ code }) { return { id: code, merchant: 'Demo', currency: 'CNY', amountMinor: 101, expiresAt: Date.now() + 60000 } },
    async authorize({ order }) { console.log(order.id) },
    async query({ id }) { return { id, amountMinor: 101, currency: 'CNY', status: 'pending' } },
  })
  const order = await shell.payments.scan()
  // @ts-expect-error an order cannot be changed by the checkout page
  order.amountMinor = 1
  const result = await shell.payments.pay({ id: order.id })
  if (result.status === 'pending') await shell.payments.query(order)
  const upload = await shell.uploads.resume({ file, url: 'https://upload.invalid/1', id: 'one',
    onProgress({ size, offset }) { console.log(size, offset) } })
  await shell.tasks.schedule({ id: 'poll', intervalMs: 5000, async run({ signal }) {
    if (!signal.aborted) await shell.uploads.get({ id: upload.id })
  } })
  await shell.tasks.cancel({ id: 'poll' })
  return index
}

async function platformFeatures() {
  const permissions = await shell.access.ensure({ names: ['camera'], rationale: '拍照' })
  const stop = await shell.access.watch({ listener: snapshot => console.log(snapshot.granted) })
  await stop()
  if (permissions.granted) await shell.pages.open({ name: 'details', params: { title: '权限', rows: [{ title: '相机' }] } })
  const unregister = shell.pages.register({ name: 'pick', target: 'Picker.open' })
  unregister()
  const { id } = await shell.windows.self()
  const unsubscribe = await shell.channels.handle<string, string>({ topic: 'hello', handler: ({ from, data }) => from + data })
  const response: string = await shell.channels.request<string>({ to: id, topic: 'hello', data: 'there' })
  await unsubscribe()
  const job = await shell.backgroundJobs.schedule({ id: 'refresh', source: 'feed', delayMs: 15000 })
  await shell.backgroundJobs.cancel({ id: job.id })
  await shell.backgroundJobs.remove({ id: job.id })
  return response
}
