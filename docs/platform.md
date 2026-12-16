# 窗口通信、原生页面、权限和后台任务

接入方先执行 `await shell.ready()`，再用 `shell.supports('命名空间.方法')` 检查当前宿主。修改能力组、插件或权限声明后重新构建原生包。可运行代码见[示例页](../examples/runtime/platform.js)和[桌面辅助窗口](../examples/runtime/panel.html)。

## 窗口通信

Electron 的 `windows` 能力组提供窗口管理和消息投递。原有的 `shell.windows.post` 支持单向通知和广播，`shell.channels` 支持一对一的异步请求。使用 `await shell.windows.self()` 可以得到当前窗口的 ID。

主窗口在打开辅助窗口前登记就绪处理器。辅助窗口登记自己的处理器后通知主窗口，避免加载阶段丢失消息。

```js
import { shell } from 'webview-app-shell/web'
await shell.ready({ required: ['channels.request', 'windows.open'] })

const stop = await shell.channels.handle({
  topic: 'panel.ready',
  handler({ from }) {
    if (from !== 'report') throw Error('Unexpected window')
    enableSendButton()
    return true
  },
})
await shell.windows.open({
  id: 'report', route: '/report.html', kind: 'panel',
  bounds: { width: 460, height: 360, anchor: 'center' },
})

// 发送按钮的回调
async function send() {
  return shell.channels.request({ to: 'report', topic: 'report.select', data: 7 }, { timeoutMs: 3000 })
}
// 页面销毁时调用 await stop()
```

辅助窗口可以按下面的方式回复。

```js
await shell.ready({ required: ['channels.handle'] })
const stop = await shell.channels.handle({
  topic: 'report.select',
  handler({ from, data }) {
    if (from !== 'main' || !Number.isInteger(data)) throw Error('Invalid selection')
    return { selected: data }
  },
})
await shell.channels.request({ to: 'main', topic: 'panel.ready' })
```

每个窗口的同一主题只能登记一次。主进程提供 `from`，处理器仍需检查来源和消息字段。只接受目标窗口发来的同一请求和主题的回复。默认等待 10 秒，支持 `AbortSignal`。窗口关闭、处理器失败、等待超时和取消分别返回 `WINDOW_CLOSED`、`REMOTE_ERROR`、`TIMEOUT`、`CANCELLED`。停止等待不会撤销对方已开始的操作。窗口参数和事件见[桌面多窗口指南](capabilities-v2.md)。

## 原生页面路由

运行 `npx appshell plugin add builtin:pages`，重新构建后即可使用内置的 `details` 页面。Android 使用全屏 Dialog 和系统列表，iOS 使用导航控制器和表格，Electron 打开隔离的详情窗口。标题和行标题限 100 字，行详情限 500 字，允许 1 到 100 行。选中后返回从 0 开始的行号，返回或关闭时为 `null`。

```js
const { index } = await shell.pages.open({
  name: 'details',
  params: {
    title: '选择门店', cancel: '返回',
    rows: [{ title: '东城店', detail: '一层' }, { title: '西城店', detail: '三层' }],
  },
})
```

业务自定义页面可通过[独立插件](runtime.md)返回任意结构化结果。下面假设项目已实现并登记 `StorePicker.select`。插件在页面退出时结束调用，路由层在等待期间拒绝第二次打开并返回 `BUSY`。使用自定义路由无需安装 `builtin:pages`。

```js
const unregister = shell.pages.register({ name: 'stores', target: 'StorePicker.select' })
try {
  const selected = await shell.pages.open({ name: 'stores', params: { region: 'east' } })
  console.log(selected)
} finally {
  unregister()
}
```

目标必须是当前平台插件清单内的可用方法。SDK 保留 `details` 名称。没有登记的页面会返回 `NOT_FOUND`。WebView 内的站内路径继续使用 `shell.navigation`。

## 应用权限

`shell.access` 从当前安装包获取权限声明。需要查询、监听或按需申请时，先选择业务实际使用的权限。旧版宿主没有提供权限清单时可继续使用原有的 `shell.permissions`。

```js
const snapshot = await shell.access.snapshot()
const stop = await shell.access.watch({
  names: ['camera'],
  listener({ states }) { renderCameraState(states.camera) },
})

// 只在用户点击拍照时调用
const access = await shell.access.ensure({ names: ['camera'], rationale: '允许使用相机拍摄头像？' })
if (access.granted) await shell.camera.takePhoto()
if (access.denied.length) showSettingsButton()
await stop()
```

- `snapshot()` 默认查询全部已声明权限。`watch` 首次返回快照，应用回到前台时重新检查，只在状态变化时通知。
- `ensure` 要求显式提供非空的 `names`。传入 `rationale` 时需要 `builtin:dialogs`，用户同意后才发起系统申请。队列串行执行，每次申请前重新查询，只申请处于 `prompt` 状态的权限。
- `states` 保存已声明项的原生状态。未声明、当前不可用和已拒绝的权限分别列在 `undeclared`、`unsupported`、`denied`。全部目标获准时 `granted` 为真。
- 用户主动点击设置按钮时调用 `shell.permissions.openSettings({ name: 'camera' })`。系统已经展示的权限框仍需用户自行处理。

## 系统后台任务

在 `appshell.config.json` 的 `capabilities` 数组中加入 `backgroundJobs`。如需预取公开数据，在对应环境中登记 HTTPS 地址。下面只展示需要合并的字段。

```json
{
  "capabilities": ["backgroundJobs"],
  "environments": {
    "test": {
      "backgroundJobs": { "news": "https://example.org/public/news.json" }
    }
  }
}
```

```js
await shell.ready({ required: ['backgroundJobs.schedule'] })
const jobs = shell.backgroundJobs
const task = await jobs.schedule({ id: 'news-1', source: 'news', delayMs: 60000 })

// 可在重启或返回前台后再次查询
const latest = await jobs.get({ id: task.id })
if (latest.state === 'completed') renderNews(latest.data)
const { jobs: all } = await jobs.list()
```

省略 `source` 会安排一条本地任务，到期后写入完成状态，便于在应用重新打开时处理。指定 `source` 时，宿主会读取配置中对应的公开 JSON 并保存结果。地址变更后旧任务会失败。每个环境最多 32 个数据源，URL 禁止嵌入账号、密码或查询参数。返回内容须为不超过 32 KiB 的 JSON 对象，不跟随重定向。结果保存在应用本地，请勿放入敏感内容。

任务 ID 由 1 到 64 位英文字母、数字、下划线或连字符组成。延迟范围为 1 秒到 7 天。每个环境最多保留 16 条记录，包括已结束任务。状态为 `scheduled`、`completed`、`failed` 或 `cancelled`。用 `cancel({ id })` 停止未完成任务，再用 `remove({ id })` 清理记录。记录清除后才可复用 ID。系统可能中断任务并重新调度，预取接口应允许重复读取。

| 宿主 | 实现与限制 |
| --- | --- |
| Android | [JobScheduler](https://developer.android.com/reference/android/app/job/JobScheduler) 持久化调度，网络预取要求联网。构建时声明 JobService 和开机恢复所需的 RECEIVE_BOOT_COMPLETED。 |
| iOS | [BGTaskScheduler](https://developer.apple.com/documentation/backgroundtasks/refreshing-and-maintaining-your-app-using-background-tasks) 共用一个刷新入口，构建自动配置 fetch 和标识符。系统不接受请求时返回 `UNAVAILABLE`。后台唤醒需在真机验证。 |
| Electron | 主进程在页面关闭或隐藏后仍可调度。应用退出时暂停，重启后恢复到期任务。 |

`dueAt` 是最早执行时间，单位为 Unix 毫秒。系统调度没有准点保证。后台任务不运行任意网页 JavaScript。页面内的定期回调继续使用[前台任务](workflows.md#前台任务)。
