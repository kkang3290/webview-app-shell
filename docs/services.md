# 安全存储、网络请求、远程配置与监控

[运行示例](runtime.md) 的“应用服务”区域提供安全存储自测、功能开关状态和本地性能统计。打开页面不会自动写入安全存储或请求远程配置。所有示例先初始化 SDK。

```ts
import { shell } from 'webview-app-shell/web'

const info = await shell.ready()
```

## 原生安全存储

在业务项目运行 `npx appshell plugin add builtin:secure-storage`，或将该标识加入 `plugins`，再重新构建安装包。插件支持 Android、iOS 和 Electron。

```ts
const vault = shell.secureStorage
if (shell.supports('secureStorage.set') && (await vault.isAvailable()).available) {
  await vault.set('example', '演示值')
  const value = await vault.get('example')
  await vault.remove('example')
}
```

键名由 1 到 96 个 ASCII 字母、数字、点、下划线或连字符组成。值为最多 4096 个 UTF-8 字节的文本。读不到对应记录时返回 `null`。SDK 按构建环境区分键名，账号切换时由应用自行分区和删除。普通 `shell.storage.clear()` 不会删除安全存储中的数据。

| 宿主 | 实现和边界 |
| --- | --- |
| Android | 使用 [Android Keystore](https://developer.android.com/privacy-and-security/keystore) 管理 AES 密钥，AES-GCM 关联键名和密文，文件存入应用的非备份目录 |
| iOS | 使用 [Keychain](https://developer.apple.com/documentation/security/adding-a-password-to-the-keychain) 通用密码条目，设置为本机解锁时可用，关闭同步 |
| Electron | 主进程使用 [safeStorage 异步接口](https://www.electronjs.org/docs/latest/api/safe-storage) 加密，应用目录只保存密文。操作系统密钥服务不可用时拒绝写入 |

未安装插件会返回 `UNSUPPORTED`。设备状态变化时，实际操作仍可能返回 `UNAVAILABLE` 或 `STORAGE_ERROR`。应用应处理失败并允许用户重新确认身份，避免将同一内容转存到普通 KV。示例的“测试安全存储”仅在点击后生成独立测试键，写入并读回一段固定文本，随后删除该键。

这些接口保护落盘数据。拥有桥接权限的页面可以调用读取接口，业务仍需控制可加载的页面和脚本。SDK 不会自动迁移普通 KV，也不会将安全存储内容自动附加到网络请求。

## JSON 请求

```ts
await shell.http.configure({ baseUrl: 'https://api.example.org/v1/' })
const controller = new AbortController()
const result = await shell.http.request<{ items: string[] }>({
  path: 'notes',
  query: { page: 1, archived: false },
  retries: 1,
}, { timeoutMs: 8000, signal: controller.signal })
console.log(result.status, result.data.items.length)
```

- 基地址使用 HTTPS，不接受凭据、查询参数或片段。`path` 使用基地址目录下的相对路径，查询参数单独放进 `query`。支持 `headers`。请求通过页面 Fetch 执行，跨域时需服务端允许页面来源。默认不携带浏览器凭据，不跟随重定向。
- GET 默认不重试，可将 `retries` 设为 1 或 2，适用于网络错误以及 HTTP 408、502、503、504。POST、PUT、PATCH、DELETE 支持 JSON `body`，不自动重发。需要离线提交时使用[同步队列](accounts.md)。
- 默认 15 秒总时限，包含重试等待和响应读取。设为 0 可以取消时限。外部调用 `controller.abort()` 会中止请求。请求体和响应体各限 1 MiB。204 和 205 的 `data` 为 `null`。
- 非成功状态返回 `ShellError`，错误码为 `HTTP_ERROR`，状态码见 `error.status`。其他错误包括 `NETWORK_ERROR`、`INVALID_RESPONSE`、`TOO_LARGE`、`TIMEOUT` 和 `CANCELLED`。泛型只提供类型提示，业务负责校验 JSON 字段。

## 远程配置与功能开关

在 `environments.test` 或其他环境中加入以下字段并重新构建宿主。配置随应用分发，适合公开参数。开关用于控制界面和业务流程，服务端应独立校验权限。

```json
{
  "remoteConfig": {
    "url": "https://config.example.org/test/android.json",
    "ttlSeconds": 3600,
    "defaults": { "showBrowser": true }
  }
}
```

`url` 设为 `null` 时只使用本地默认值，示例采用该设置。多个平台共用环境时可用下面的映射替换单个 URL。构建时只写入当前平台的地址。未列出的平台使用本地默认值。

```json
{
  "url": {
    "android": "https://config.example.org/test/android.json",
    "ios": "https://config.example.org/test/ios.json"
  }
}
```

TTL 为 1 到 86400 秒。默认值必须提供 1 到 100 个布尔值、有限数字或短字符串，每个字符串最长 512 个 UTF-16 代码单元。整个内置配置不超过 8 KiB。

在项目目录准备覆盖值并生成描述文件。CLI 校验字段名、类型和正整数版本号，输出到标准输出。按实际项目替换目标平台和环境。

```sh
printf '%s\n' '{"showBrowser":false}' > values.json
npx appshell remote-config android --env test --revision 2 --values values.json > android.json
```

将生成的文件发布到指定 HTTPS 地址，允许应用跨域读取。响应上限 64 KiB。CLI 不上传文件。每次变更都要递增版本号，需要恢复旧值时也发布更高版本。SDK 校验 `schemaVersion`、`appId`、`environment`、`platform`、`revision` 和 `values`。未覆盖的字段使用内置值。跨应用、跨环境、字段类型不符、版本回退或同版本不同内容都会返回 `INVALID_MANIFEST`。

```ts
if (shell.supports('remoteConfig')) {
  const flags = shell.remoteConfig
  const render = async () => {
    const entry = document.querySelector<HTMLElement>('#browser-entry')
    if (entry) entry.hidden = !(await flags.enabled('showBrowser'))
  }
  await render()
  const stop = await flags.on('change', render)
  if (shell.supports('remoteConfig.refresh')) {
    try { await flags.refresh() }
    catch { await render() }
  }
  // 页面销毁时调用 await stop()
}
```

`get(key)` 读取单个配置项，`enabled(key)` 仅接受布尔项。`snapshot()` 返回 `values`、`revision` 和来源 `defaults`、`cache` 或 `remote`。只有显式调用 `refresh()` 才发出请求，同一窗口的并发刷新复用一次请求。成功后写入本地缓存并通知订阅者。过期时下一次读取使用内置值，保留最后确认过的版本用于防止回退。可在回到前台时重新读取。SDK 不启动后台轮询。

## 本地性能与崩溃记录

```ts
await shell.monitor.start()
// 需要查看统计时
const report = await shell.monitor.getReport()
console.table(report.summary)
const json = await shell.monitor.exportReport()
await shell.monitor.stop()
```

页面监控每次启动默认关闭。调用 `start()` 后记录 JS 错误、未处理的 Promise 拒绝、DOM 就绪、页面加载，以及浏览器支持的首次内容绘制、最大内容绘制和长任务。使用统一请求层的调用会记录一次总耗时和成败，包含重试时间。最近 64 条记录使用普通 KV 按环境保存。只记录分类、时间和耗时，不保存原始错误、调用栈、地址或请求内容。

[原生诊断](diagnostics.md) 由构建配置 `diagnostics` 单独启用。Android 11 及以上读取[主进程历史退出原因](https://developer.android.com/reference/android/app/ApplicationExitInfo)，iOS 接收 [MetricKit 诊断报告](https://developer.apple.com/documentation/metrickit/mxdiagnosticpayload)，Android 和 Electron 区分渲染进程崩溃与其他退出。系统可能延迟投递或不提供记录。报告不含原生堆栈，不能代替符号化崩溃分析。

`summary` 统计当前保留记录中的页面错误、请求数、失败请求数、请求耗时 P95、原生崩溃、渲染进程崩溃和系统报告的卡死。没有请求样本时 P95 为 `null`。原生诊断不可用时 `nativeEvents` 为空，计数为零只表示未读到对应记录。报告只在本机生成，`exportReport()` 返回 JSON Blob。`monitor.clear()` 清除页面记录，`diagnostics.clear()` 单独清除原生记录。
