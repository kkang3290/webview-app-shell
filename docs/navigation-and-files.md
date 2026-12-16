# 导航、应用内浏览器、文件下载与离线恢复

Android、iOS 和 Electron 的新宿主内置导航和网络状态接口。文件与浏览器由两个可选插件提供。可在[示例应用](../examples/runtime/workspace.js)中验证完整流程。

```sh
npx appshell plugin add builtin:files
npx appshell plugin add builtin:browser
npx appshell capabilities android --env test
```

以上命令适用于本地配置。也可在项目的 `plugins` 数组登记 `"builtin:files"` 和 `"builtin:browser"`。重新构建原生应用后生效，无需添加存储权限。原先复制了示例 LocalFiles 的项目，升级时将插件目录条目替换为 `"builtin:files"`，保留既有私有目录及文件名。不要重复注册同名插件。

## 页面导航

```ts
import { shell } from 'webview-app-shell/web'

await shell.ready()
if (shell.supports('navigation.push')) {
  await shell.navigation.push({ path: '/?panel=files' })
}

const stop = await shell.navigation.on('back', event => {
  const dialog = document.querySelector('dialog[open]')
  if (dialog instanceof HTMLDialogElement) {
    event.preventDefault()
    dialog.close()
  }
})
// 组件卸载时调用 await stop()
```

| 接口 | 作用 |
| --- | --- |
| `navigation.push({ path })` | 添加站内路由并触发 popstate。路径从单个斜杠开始，可含查询参数和片段 |
| `navigation.replace({ path })` | 替换当前路由并触发 popstate。页面组件由业务路由渲染 |
| `navigation.getState()` | 读取宿主历史及根页规则，返回 `{ canGoBack, canGoForward }` |
| `navigation.back()`、`forward()`、`reload()` | 调用系统 WebView 或当前 Electron 窗口的历史与刷新接口。返回 `{ performed }` 表示是否安排了操作，页面重载可能中断当前 JS 上下文 |

在 `navigation.rootPages` 配置 `{ "path": "/", "childQuery": ["panel=files", "id"] }` 时，首页属于根页。带有 `panel=files` 或任意 `id` 参数时属于子页。SDK 在根页返回时不会回到已关闭的子页。Android 的系统返回键继续保留根页双击回桌面的行为。

`navigation.on('back', listener)` 和 `shell.on('navigation', 'back', listener)` 监听同一个可取消事件，名称取自 `navigation.nativeBackEvent`。调用 SDK 返回或按 Android 系统返回键时，监听器都可以**同步**调用 `event.preventDefault()`。iOS 系统侧滑手势及直接调用 History API 不经过该事件。

## 应用内浏览器

```ts
if (shell.supports('browser.open')) {
  await shell.browser.open({ url: 'https://example.org/' })
}
```

在用户点击时传入绝对 HTTP 或 HTTPS 地址，禁止内嵌用户名或密码。iOS 使用 Safari 视图，Android 使用 Custom Tabs，系统没有合适的 Custom Tabs 提供方时可能交由默认浏览器打开。Electron 使用隔离的内存会话和独立窗口，禁用 Node 和额外弹窗，不加载外壳的预加载脚本。返回 `{ presented: true }` 表示已打开，网页的后续行为由用户控制。

## 前台下载与文件管理

需要跨页面下载、暂停或断点续传时，启用 `builtin:downloads`。大文件可直接交给原生查看器，见[后台下载与文件预览](delivery.md)。

```ts
const controller = new AbortController()
// 在取消按钮里调用 controller.abort()
if (shell.supports('files.download')) {
  const saved = await shell.files.download({
    url: 'https://example.org/manual.pdf',
    name: 'manual.pdf',
    onProgress({ received, total }) {
      console.log(received, total)
    },
  }, { timeoutMs: 60000, signal: controller.signal })
  console.log(saved.path, saved.size)
}
```

请将示例地址换成实际文件直链。下载使用当前页面的 Fetch，要求服务器允许跨域读取。仅接受 HTTPS GET，默认不携带凭据，不跟随重定向。服务器应返回 200 和完整文件。收到的数据按字节计量，无法确定总长度时 `total` 为 `null`。对于压缩传输，请同时向跨域页面暴露 Content-Encoding，避免将压缩前后的长度误判为不一致。

- 这是单文件上限 10 MiB 的前台下载。网络等待、接收和编码共用默认 60 秒时限，`timeoutMs: 0` 取消时限。超时或取消会停止等待和网络请求。完成接收与校验后才提交原生保存，已提交的本地写入不能通过信号撤销。
- 同名保存会覆盖，交互页面应先确认。下载超限、HTTP 错误或接收失败时不会提交新文件。常见错误码为 `TOO_LARGE`、`HTTP_ERROR`、`INCOMPLETE`、`NETWORK_ERROR`、`CANCELLED` 和 `TIMEOUT`。
- `files.list()` 返回文件名数组。`files.stat(name)` 返回 `{ name, size, modifiedAt }`，分别是文件名、字节数和 Unix 毫秒时间戳。`files.rename({ name, to })` 返回新路径，目标存在时以 `ALREADY_EXISTS` 拒绝，缺少源文件时以 `NOT_FOUND` 拒绝。
- 私有目录支持 [save、read、remove](runtime.md#文件示例)。每次启动后用文件名访问，不要依赖上次取得的绝对路径。动态接口可用 `shell.call('files.stat', { name })`。

## 断网恢复

```ts
const stopReconnect = await shell.network.on('reconnect', status => {
  console.log('网络已恢复', status.type)
})
await shell.network.waitUntilOnline({ timeoutMs: 15000 })
// 页面卸载时调用 await stopReconnect()
```

`waitUntilOnline` 在已联网时立即返回状态，离线时等待网络变化或回到前台后的重新检查。支持超时和 AbortSignal，未给时限时持续等待。`reconnect` 只在观测到离线后再联网时通知一次，首次联网和重复在线信号不触发。联网状态不保证目标服务器可达。

前台下载请求遇到明确断网时会释放旧请求，恢复后从头重试一次，进度重新计数。HTTP 错误、未明确断网的失败和其他业务请求均不会自动重试。页面重载或进程结束会终止本次前台任务。
