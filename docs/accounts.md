# 登录、消息中心与离线同步

[运行示例](runtime.md) 的“消息中心”可以离线保存留言、退出再登录、手动同步、标记已读和删除。体验账号和接收留言的服务都在本机，示例不会将数据发往外部。接入业务时替换[示例适配器](../examples/runtime/account.js)，保留相同的页面调用。

## 身份与授权

在主窗口调用 `shell.ready()` 后配置一次身份服务。以下 `identity` 指应用自己的登录模块。它负责交互、恢复、续期和服务器端退出。可以在 `signIn` 中接入已有的登录页或平台授权流程。

```ts
import { shell } from 'webview-app-shell/web'

await shell.ready()
const restored = await shell.auth.configure({
  signIn: ({ method, signal }) => identity.signIn(method, signal),
  restore: ({ signal }) => identity.currentUser(signal),
  refresh: ({ user, signal }) => identity.renew(user.id, signal),
  signOut: () => identity.signOut(),
})
const unsubscribe = await shell.auth.on('change', user => renderAccount(user))
renderAccount(restored)

// 登录按钮
async function login() {
  await shell.auth.signIn({ method: 'company' })
}

// 保存前检查界面所需权限，服务端仍应验证请求
async function edit() {
  const user = await shell.auth.require({ scopes: ['notes.write'] })
  return user.id
}
```

登录模块返回形如 `{ id: 'user-42', displayName: '小林', scopes: ['notes.write'], expiresAt: 1893456000000 }` 的公开资料。仅 `id` 必填，过期时间为 Unix 毫秒。用户 ID、授权项、登录方式、消息 ID、操作 ID 和种类均接受 1 到 96 个 ASCII 字母、数字及 `_ @ . : -`。使用稳定 ID，避免使用会变化的显示名。

- `restore` 和 `refresh` 允许返回 `null`，表示没有有效身份。`current()` 只读取内存中的有效资料，过期时返回 `null`。`require()` 会尝试续期，并发刷新共用一次请求。未登录返回 `AUTH_REQUIRED`，缺少授权项返回 `FORBIDDEN`。
- `auth.signOut()` 立即清空当前身份，通知订阅者，取消正在进行的身份操作、推送订阅和同步工作，再调用业务退出逻辑。切换账号前等待退出结束。业务适配器应响应传入的 `AbortSignal`。
- SDK 不持久化身份服务返回的凭据。不要把密码、凭据或敏感内容写入消息、队列或普通 KV。账号分区用于防止误读，不能替代服务端的权限校验。

## 消息中心

登录后调用 `inbox`。消息按创建时间倒序排列。相同 ID 的更新保留已读状态。消息内容应使用 `textContent` 等纯文本接口呈现。

```ts
const stopInbox = await shell.inbox.on('change', ({ unread, total }) => renderCount(unread, total))
await shell.inbox.add({ id: 'notice-1', title: '同步完成', body: '可以离线查看。' })
const unread = await shell.inbox.list({ unreadOnly: true })
await shell.inbox.markRead({ id: 'notice-1' })
await shell.inbox.markAllRead()
await stopInbox()
```

`inbox.list()` 返回全部本地消息，`readAt` 为 `null` 表示未读。`remove({ id })` 删除单条，`clear()` 清空当前账号消息。已读状态和系统通知角标由不同接口管理。

有推送插件时可在登录后启用 `watchPush()`，接收 `received`、`message` 和 `opened`。它不主动申请权限、不注册推送、不消费冷启动队列。要求通知的 `data.accountId` 与当前用户 ID 完全匹配。只保存消息 ID、标题、正文和时间。缺少收件人或收件人不匹配时，`receive` 返回 `false`。

```ts
const stopPush = shell.supports('inbox.watchPush') ? await shell.inbox.watchPush() : null
// 将这段判断并入已有的统一入口监听。在恢复账号后再处理冷启动通知。
const stopLaunch = await shell.app.on('launch', async event => {
  if (event.source === 'notification') {
    await shell.inbox.receive({ notification: event.notification, opened: true })
  }
})
// 销毁页面或切换账号时调用 await stopLaunch() 和 await stopPush?.()
```

## 离线写入和增量读取

为当前账号启动一次同步。这里的 `notes` 是业务数据服务。服务端应按用户和操作 ID 去重，客户端在收到确认后才从队列移除对应项。若网络在服务端提交后断开，重试可能再次发出相同的操作。

```ts
await shell.sync.start({
  async send(item, { user, signal }) {
    return notes.commit(user.id, item.id, item.kind, item.payload, signal)
  },
  async pull({ user, cursor, signal }) {
    return notes.changes(user.id, cursor, signal)
  },
})
const cached = await shell.sync.snapshot()
const stop = await shell.sync.on('snapshot', next => renderNotes(next.items))
renderNotes(cached.items)

await shell.sync.enqueue({
  id: 'edit-42', kind: 'note.update', payload: { id: 'n1', title: '会议记录' },
})
```

`enqueue` 成功表示操作已写入本地。每次编辑使用独立 ID，重复入队返回 `ALREADY_EXISTS`。同一账号按写入顺序发送。默认在启动、入队、网络重连或回到前台时尝试同步。可指定 `auto: false` 并显式调用 `flush()`。`stop()` 停止监听和当前请求，保留待发送记录。页面关闭后不会继续发送，下次登录需再次调用 `start`。

| 发送结果 | SDK 行为 |
| --- | --- |
| `{ status: 'accepted' }` | 移除该操作，继续发送下一条 |
| `{ status: 'retry' }` 或抛出异常 | 保留队首、累计失败次数，本轮停止。下次触发时重试 |
| `{ status: 'conflict' }` | 阻塞队列。业务确认后调用 `resolve({ id, action: 'retry' })` 重试原操作，或用 `'discard'` 放弃该项 |

`sync.list()` 返回待发送记录。`sync.on('change', fn)` 通知待处理数量和队列是否被冲突阻塞。`flush()` 的 `status` 可为 `idle`、`offline`、`retry` 或 `conflict`。

配置了可选的 `pull` 时，每轮清空发送队列后请求一次增量。首次游标为 `null`。业务返回非空字符串游标和按顺序应用的变更，如下例所示。

```json
{
  "cursor": "revision-17",
  "changes": [
    { "id": "n1", "value": { "title": "会议记录" } },
    { "id": "n2", "deleted": true }
  ]
}
```

`value` 替换整条记录，`deleted: true` 删除记录。快照和游标以同一个 KV 值提交。拉取失败、返回结构无效或写入失败都不会推进游标。若服务端分页，在业务适配器里聚合本轮需要的页面。离线时可以读取 `snapshot()`，未确认的编辑从 `list()` 读取。

## 数据边界

- 消息、发送队列、快照按构建环境和账号分开，使用应用的 `shell.storage`。普通网页没有宿主环境标识时使用当前站点的存储。每类上限为 200 条和 256 KiB 的 UTF-8 JSON，适用于小型结构化数据。超限返回 `TOO_LARGE`，保留原记录。
- 退出后保留本地记录，方便同一账号恢复。应用若使用 `shell.storage.clear()` 会同时清空这些数据和其他 SDK 偏好。业务应根据共享设备场景决定是否允许本地留存。
- 同一窗口的读改写会排队。多窗口应用应由主窗口维护账号与同步，其他窗口通过应用消息获取结果。网络可用状态不能保证服务器可达。
- `payload` 和 `value` 只传 JSON 数据。大文件使用[文件和后台下载](delivery.md)接口。设备测试见[自动化检查](device-testing.md)。
