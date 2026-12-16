# 后台下载、文件预览、应用升级与界面偏好

[运行示例](runtime.md) 的首页可切换外观和语言。“文件管理”支持创建本地文本、预览文件和管理后台任务。示例默认不访问应用升级服务，配置地址后可点击“检查应用升级”。

## 后台下载与续传

在项目的 `plugins` 数组加入 `"builtin:downloads"` 和 `"builtin:files"`，然后重新构建宿主。下载插件管理任务，文件插件访问已保存的文件。Android、iOS 和 Electron 均支持，无需额外存储权限。

| 需求 | 接口 | 注意事项 |
| --- | --- | --- |
| 页面内下载小文件 | [`shell.files.download`](navigation-and-files.md) | 上限 10 MiB，服务端需允许页面跨域读取，同名覆盖 |
| 大文件、离开页面继续下载 | `shell.downloads.enqueue` | 宿主直接写入应用私有目录，受可用空间和系统调度限制，拒绝同名覆盖 |

```ts
import { shell } from 'webview-app-shell/web'

await shell.ready({ required: ['downloads.enqueue', 'files.preview'] })
const task = await shell.downloads.enqueue({
  url: 'https://files.example.org/guide.pdf',
  name: 'guide.pdf',
})
const latest = await shell.downloads.get({ id: task.id })
console.log(latest.state, latest.received, latest.total)
```

`enqueue` 返回任务。完成后才会在 `shell.files.list()` 看到文件。用 `shell.downloads.list()` 重新获取任务列表，或按 ID 调用 `get`。任务包含 `id`、`name`、`state`、`received`、`total` 和 `error`。进度单位为字节，总长度未知时为 `null`。示例仅在文件页有活动任务时每秒刷新一次，见 [workspace.js](../examples/runtime/workspace.js)。

| 当前状态 | 可调用的方法 | 结果 |
| --- | --- | --- |
| `queued`、`running` | `pause({ id })`、`cancel({ id })` | 暂停以便稍后继续，或取消并丢弃临时数据 |
| `paused`、`failed` | `resume({ id })`、`cancel({ id })` | 重试原地址，或取消并释放文件名 |
| `completed`、`cancelled`、`failed` | `remove({ id })` | 清理记录及残余临时数据，已完成的文件保留 |

请等待上一次操作返回后再操作同一任务。若任务已结束，暂停可能返回 `INVALID_STATE`，此时重新查询状态。取消 JS 等待不会停止宿主任务。删除已保存文件用 `shell.files.remove(name)`。重命名和删除文件不改写历史记录。

下载使用不含用户名、密码的 HTTPS 文件直链，无需页面 CORS 授权。任务不复用网页登录状态。为支持重启，宿主会将未完成任务的地址保存在应用私有目录，任务查询不返回地址。避免在链接中放入长期凭据。临时地址失效后，可取消旧任务并用新地址重新入队。

- Android 使用 JobScheduler。系统中断后可重新调度，重启设备后再次打开应用会检查遗留任务。
- Electron 主进程存活时可继续下载，完全退出后，未暂停的活动任务在下次启动时恢复。
- Android 和 Electron 使用强 ETag 或 Last-Modified 配合 Range 和 If-Range。服务端应提供未压缩文件和正确的 Content-Range。返回完整的 200 响应会从头写入，分段不匹配会报告 `INVALID_RANGE`。
- iOS 使用后台 URLSession。系统提供续传数据时才可尝试续传。系统回收临时文件、用户强制退出或服务端不支持续传时，任务可能失败或重新下载。

## 原生预览

```ts
// 在用户点击文件时调用
if (shell.supports('files.preview')) {
  await shell.files.preview('guide.pdf')
}
```

只接受应用私有目录的单个文件名，支持 PDF、TXT、JPG、JPEG、PNG、GIF、WebP。无需先将文件读入 WebView，`files.read` 和 `files.save` 的 10 MiB 限制仍保留。文件命名规则见[文件示例](runtime.md#文件示例)。

iOS 使用 Quick Look。Android 通过 FileProvider 给查看器授予该文件的临时读取权限。macOS 优先使用当前窗口的系统预览，其他桌面环境使用系统关联程序。返回 `{ presented: true }` 表示预览请求已交给系统，实际显示取决于设备和文件内容。

## 应用安装包升级

在 `environments.test` 等已配置的环境里按平台加入以下字段，替换为自己的 HTTPS 地址后重新构建。平台键可选 `ios`、`android`、`desktop`。只会把所选环境和平台的配置写入宿主。

```json
{
  "appUpdate": {
    "ios": {
      "manifestUrl": "https://updates.example.org/test/ios.json",
      "storeUrl": "https://apps.apple.com/app/id1234567890"
    }
  }
}
```

在准备发布的新版本项目目录中生成描述文件。CLI 只写标准输出。确认安装包已可用后，将生成的文件放到对应的 `manifestUrl`，允许应用页面跨域读取，避免重定向。

```sh
npx appshell app-update ios --env test --minimum-version 0.9.0 --notes "新增文件预览" > ios.json
```

用示例项目生成的内容如下。

```json
{
  "schemaVersion": 1,
  "appId": "org.appshell.runtimeexample",
  "platform": "ios",
  "environment": "test",
  "version": "1.0.0",
  "minimumVersion": "0.9.0",
  "notes": "新增文件预览"
}
```

版本号按三段数字比较。Android 取 `app.version`，iOS 取 `ios.version`，桌面取 `desktop.version`。`minimumVersion` 默认为 `0.0.0`，不得高于发布版本。应用标识、平台或环境不匹配时，检查返回 `INVALID_MANIFEST`。

```ts
await shell.ready()
if (shell.supports('appUpdate.check')) {
  const release = await shell.appUpdate.check()
  if (release.status !== 'current' && shell.supports('appUpdate.open')) {
    const title = release.status === 'required' ? '需要升级' : '发现新版本'
    if (confirm([title, release.version, release.notes].join('\n'))) {
      await shell.appUpdate.open()
    }
  }
}
```

`check()` 在调用时请求描述文件，默认超时 15 秒。当前版本低于最低版本时返回 `required`，低于发布版本且达到最低版本时返回 `optional`，其余为 `current`。业务自行决定是否限制旧版操作及网络失败时的处理方式。`open()` 只打开构建时固定的 `storeUrl`，不会自动安装或替换 Web 资源。页面资源升级另见[热更新指南](hot-update.md)。

## 主题与多语言

```ts
await shell.ready()
const prefs = shell.preferences
const state = await prefs.configure({
  messages: { zh: { greeting: '你好，{name}' }, en: { greeting: 'Hello, {name}' } },
  fallback: 'zh',
  colors: { light: '#ffffff', dark: '#111827' },
})
const render = () => { document.title = prefs.t('greeting', { name: 'Alex' }) }
render()
const stop = await prefs.on('change', render)
console.log(state.resolvedTheme, state.resolvedLocale)
// 用户手动选择时调用，传入 system 可重新跟随系统
await prefs.set({ theme: 'dark', locale: 'en' })
// 页面销毁时调用 await stop()
```

每个页面初始化时调用一次 `configure`，再用 `get()` 读取当前偏好。主题支持 `system`、`light` 和 `dark`，语言支持 `system` 或已登记的语言代码。两项默认跟随系统。系统语言依次匹配完整代码、同语言词典和 `fallback`。缺失文案先查回退词典，仍缺失时返回原键。使用 `textContent` 等纯文本接口展示翻译结果。

SDK 在可用时使用 `shell.storage` 的 `appshell.preferences` 键保存用户选择。应用会更新根元素的 `lang`、`dir`、`data-theme`、`color-scheme`，并在宿主支持时同步状态栏。页面配色用 CSS 定义。系统权限提示、启动画面和原生文案继续使用各平台配置。

```css
:root { background: #fff; color: #111827 }
:root[data-theme="dark"] { background: #111827; color: #f3f4f6 }
```
