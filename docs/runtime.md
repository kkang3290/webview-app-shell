# Web SDK 与独立插件

## 运行示例

在仓库根目录安装依赖后，进入 [examples/runtime](../examples/runtime)。示例不需要后台服务。Android 使用示例图标，iOS 仅提供模拟器用的图标目录，正式打包请换成自己的资源。

```sh
npm ci --ignore-scripts
cd examples/runtime
node ../../bin/appshell.mjs capabilities android --env test
node ../../bin/appshell.mjs build android --env test --type debug --allow-dirty
node ../../bin/appshell.mjs build ios --env test --type debug --simulator --allow-dirty
```

选择本机具备工具链的平台即可。启动后，页面展示原生应用信息、设备、网络和 Echo 的回传值。点击“重新检测”会增加持久化计数。页面使用标准 ES 模块，业务项目可以直接从 `webview-app-shell/web` 导入。

示例应用的“查看版本历史”展示当前版本、待启用版本和本地历史。使用更新包时可在这个页面回滚。示例采用手动检查模式，启动不会请求示例地址。

“设备功能”区域可测试拍照、选图、扫码、单次定位、生物识别、文本剪贴板和分享。选择图片后可以预览或单独分享。插件的安装方法、权限配置和错误处理见[原生插件指南](native-plugins.md)。

“文件管理”可以离线创建本地示例，也可以下载文件并重命名或删除。使用页面上的返回和前进按钮可验证宿主历史。详见[导航、应用内浏览器、下载和离线恢复](navigation-and-files.md)。

首页可切换中英文、深浅色或跟随系统。后台任务、原生预览和升级入口的使用方法见[后台下载、文件预览、应用升级与界面偏好](delivery.md)。

“消息中心”提供本地体验账号。保存留言后可重启应用，在“立即同步”后查看和标记已读。接入业务服务见[登录、消息中心与离线同步](accounts.md)，重复验证流程见[设备自动化指南](device-testing.md)。

“应用服务”支持安全存储自测、浏览器入口开关和页面性能统计。默认只加载内置配置，用户点击后才会测试安全存储或启用页面监控。接入方法见[应用服务指南](services.md)。

“应用权限”可查看当前声明的权限并按需申请。“后台调度”支持安排本地延迟任务，关闭页面后可重新查询。桌面项目启用 windows 时还支持辅助窗口通信。见[宿主能力指南](platform.md)。

“模拟支付”可以核对本地示例订单，“前台任务”可选择计时间隔。测试“断点续传”时需要服务端生成的上传会话。详见[对话框、支付、上传和任务指南](workflows.md)。

## 启动和降级

```ts
import { shell } from 'webview-app-shell/web'

const info = await shell.ready()
console.log(info.platform, info.version, info.build, info.environment)
console.log(await shell.device.getInfo())
console.log(await shell.network.getStatus())

if (shell.supports('ui.setTheme')) {
  await shell.ui.setTheme({ color: '#FFFFFF', darkIcons: true })
}

const unsubscribe = await shell.app.on('launch', event => {
  if (event.source === 'notification') console.log(event.notification.id)
  else console.log(event.source, event.url)
})
// 当路由组件卸载时
await unsubscribe()
```

- 首次调用 `ready()` 读取当前宿主的插件清单。独立插件在此后可查询。旧壳和普通网页仍可使用现有方法探测，缺失的应用信息返回 `null`，未声明协议的宿主返回 `bridgeVersion: 0`。
- `ready({ required: ['files.save', 'Echo.echo'] })` 在缺少任一方法时抛出 `MISSING_CAPABILITY`。它只检查当前运行环境。[热更新](hot-update.md) 另有版本范围、灰度和回滚机制。页面成功渲染且业务初始化完成后，再调用 `shell.hotUpdate.notifyReady()` 确认热更新。
- `supports('push')` 表示至少有一个已知方法可用。业务需要具体功能时应检查到方法级别，例如 `screenCapture.start` 和 `screenCapture.listSources`。支持某个方法不代表用户已经授予系统权限。
- 原生方法可传第二个参数 `{ timeoutMs, signal }`，动态调用使用 `shell.call('Echo.echo', { text: 'hello' }, { timeoutMs: 3000 })`。超时或取消只结束 Web 侧等待。已开始的录音、上传需显式停止或取消。
- `ShellError.code` 保留原生错误码，也可能是 `UNSUPPORTED`、`INCOMPATIBLE_BRIDGE`、`MISSING_CAPABILITY`、`TIMEOUT`、`CANCELLED`、`INVALID_ARGUMENT`、`NATIVE_ERROR`。旧版探测函数仍可返回 false、空列表、null 或 undefined。旧版异步操作在插件缺失时应通过 Promise 处理错误。
- 具体类型以 [web/index.d.ts](../web/index.d.ts) 为准。`shell.recording` 提供原生方法，需要 PCM 排序、补拉与确认时继续使用 `startNativeRecording` 等高层函数。

## 启动诊断

[启动诊断与恢复](diagnostics.md) 支持自动白屏检测和业务手动确认。示例默认启用自动模式，启动 10 秒后点“查看启动诊断”可核对结果。

## 事件与持久化

| 接口 | 语义 |
| --- | --- |
| `shell.app.on('pause' / 'resume', fn)` | Android、iOS 监听原生生命周期，其他环境使用页面可见性 |
| `shell.app.on('launch', fn)` | 排空冷启动队列并接收新入口，支持深链、Android 快捷方式及通知点击。正常打开没有额外事件 |
| `shell.network.on('change', fn)` | Android、iOS 监听系统网络变化，其他环境使用浏览器网络事件。connected 表示网络连接状态，服务是否可达要单独判断 |
| `shell.network.on('reconnect', fn)` | 离线后重新联网时回调一次，回到前台也会检查网络状态 |
| `shell.network.waitUntilOnline({ timeoutMs, signal })` | 等待网络连接，超时或取消时释放监听 |
| `shell.on('push', 'received', fn)` | 监听原生插件事件，包括提供 addListener 的移动端独立插件 |
| `shell.preferences.on('change', fn)` | 调用 `configure` 后监听主题及语言变化，回调包含用户设置和实际生效值 |
| `shell.storage.set(key, json)` | 存储可 JSON 序列化的数据，键长 1 到 256 个 UTF-16 码元 |
| `shell.storage.get(key)` | 不存在时返回 null。可通过 keys 区分缺失与手动写入的 null |
| `shell.storage.keys() / remove(key) / clear()` | 仅操作 SDK 的命名空间 |

订阅方法返回 Promise，解析为可重复调用的取消订阅函数。请在路由准备好后注册入口监听。原生链接队列与推送启动通知由 SDK 消费，同一应用应选择统一入口或自行调用旧的取件接口，避免多个消费者争用。Android 快捷方式保留既有路由行为。注册 Scheme、关联域名和业务路由校验仍由应用负责。

移动端使用 SharedPreferences 或 UserDefaults，桌面所有窗口共用 userData 下的独立文件，普通网页使用带前缀的 localStorage。适合小型偏好设置。不要写入密码、令牌等秘密。退出账号时由业务按需删除数据。

## 添加独立插件

`npx appshell plugin list` 可查看内置插件及各自的目标平台。用 `npx appshell plugin add builtin:photos` 可添加系统选图。插件清单中的 `platforms.ios.usageDescriptions` 可列出额外必填的用途说明键，应用负责在 `ios.usageDescriptions` 提供具体文案。

创建本地插件时可先用 `npx appshell plugin create LabelPrinter` 生成三端源码，再用 `npx appshell plugin add plugins/LabelPrinter` 登记。

把已经安装或复制到项目目录下的插件登记到本地配置。路径相对包含 appshell.config.json 的项目根目录。命令不下载依赖，会检查完整配置，成功后重新格式化并写入 JSON。Apollo 项目直接维护构建配置中的 plugins 数组。

```sh
npx appshell plugin add plugins/echo
npx appshell capabilities ios --env test
```

等价的配置片段为 `"plugins": ["plugins/echo"]`。也可以指向 `node_modules/<包名>` 中带有 plugin.json 的插件根目录。通过 npm 锁文件固定外部包版本。平台原生代码发生变化后需要重新构建安装包。

[Echo](../examples/runtime/plugins/echo) 展示了最小的三端插件。下面是插件根目录中的 plugin.json。

```json
{
  "schemaVersion": 1,
  "bridgeVersion": 1,
  "name": "Echo",
  "version": "1.0.0",
  "permissions": [],
  "methods": ["echo"],
  "platforms": {
    "android": { "className": "com.example.echo.EchoPlugin" },
    "ios": { "className": "EchoPlugin" },
    "desktop": {}
  }
}
```

只写有实现的平台。可选的 `minShellVersion` 是最低外壳 npm 包版本，采用三段数字。名称和方法必须与原生注册名一致。权限须由应用显式声明，已有权限校验和文案要求继续生效。构建时检查重名、协议、目录结构和权限声明，实际可调用性由宿主决定。

| 平台 | 源码和装配 |
| --- | --- |
| Android | `android/src/main/` 是独立 Gradle 库的源码，支持 Java、Kotlin、资源和 Manifest。可通过 `platforms.android.dependencies` 增加固定版本的 Maven 坐标 |
| iOS | `ios/*.swift` 直接编入主 App target，文件名不可与其他插件或业务扩展重名。插件类须可无参初始化 |
| 桌面 | `desktop/main.js` 导出 CommonJS 函数。每个方法接收 `(data, { windowId, userData })`。主进程只注册 methods 中的函数，预加载使用同一份清单 |
| 鸿蒙、小程序 | 沿用各自现有的桥接和扩展方式，不加载这些原生插件 |

需要恢复后台任务的插件可以显式登记启动回调，参见 [downloads](../templates/plugins/downloads)。

- `platforms.ios.backgroundSession: true` 要求插件类提供静态方法 `reconnect()` 和 `handleEvents(_ id: String, _ completion: @escaping () -> Void) -> Bool`。只接收自己的会话，返回 true 后在事件处理结束时调用 completion。
- `platforms.desktop.startup: true` 让主进程在注册插件时调用同步函数 `exports.onShellStart({ userData })`。此时不得把 `onShellStart` 加入 `methods`。

独立插件和原有 [业务扩展](desktop-extension.md) 可以共存。插件是随应用运行的可信原生代码。SDK 的方法列表只负责发现和转发，插件本身需验证参数、权限及资源使用。已有扩展中的业务脚本、Swift Package、entitlements 等仍使用平台 extension 字段。

## 文件示例

`files.pick` 使用网页文件选择器，需要在用户点击事件里调用。读写应用私有目录需要先登记 [builtin:files](../templates/plugins/files)，并在应用初始化时调用 `await shell.ready()`。

```ts
if (shell.supports('files.save')) {
  const { path } = await shell.files.save({ name: 'draft.txt', data: '草稿' })
  const draft = await shell.files.read('draft.txt')
  console.log(await draft.text(), await shell.files.list())
  // 若使用后台上传，可将当前路径作为 file.path，上传完成后再删除。
  await shell.files.remove('draft.txt')
}
```

支持文本或 Blob，读出 Blob。每次最多 10 MiB，同名写入会覆盖。文件名为 1 到 128 个 ASCII 字母、数字、下划线、连字符或点，首字符须为字母、数字或下划线，末尾不能为点。仅操作本插件的应用私有目录。跨启动应保存文件名，避免依赖绝对路径。
