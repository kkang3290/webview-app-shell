# Web 热更新

Android、iOS 和 Electron 主窗口支持按壳版本选择更新、按安装实例灰度放量、查询本机历史和主动回滚。首次接入需要重新构建并分发安装包。更新包只能替换 Web 资源，无法新增原生插件或系统权限。

## 配置和打包

在 `capabilities` 中启用 `hotUpdate`，为每个启用的目标配置 `hotUpdate`。[示例](../examples/runtime/appshell.config.json) 使用 `prompt`，两个移动端的示例地址需换成实际更新服务。以下是只有 test 环境时的 Android 示例。

```json
{
  "apply": "prompt",
  "latestUrl": { "test": "https://updates.example.com/android/test/latest.json" },
  "compatibility": {
    "minShellVersion": "1.0.0",
    "maxShellVersion": "1.9.9",
    "bridgeVersion": 1
  },
  "rollout": 10
}
```

- iOS 额外填写 `bundleAppId`。独立更新包使用这个值作为清单 appId。要复用 Android 的 ZIP，设置为 Android 的 applicationId，更新地址指向相同的描述，确保网页和壳版本范围适用于两端。
- 桌面端将 `latestUrl` 替换为 `latestPath` 和 `endpointPrefix`，参见[配置表](config.md)。桌面包采用 ustar 格式的 tar.gz。
- `compatibility` 可省略。版本号为三段数字，上下限均包含端点，可只配置其中一项。Android 使用 `app.version`，iOS 使用 `ios.version`，桌面使用 `desktop.version`。当前桥协议为 1，打包时自动写入。这里的版本范围只约束本次构建的更新包。
- `rollout` 为 0 到 100 的整数，默认 100。这个配置只给本地生成的更新描述提供初值，运行时读取更新服务实际返回的值。

在干净的业务 Git 工作区执行所需平台的命令。

```sh
npx appshell webbundle android --env test
npx appshell webbundle ios --env test
npx appshell webbundle desktop --env test
```

在 `.appshell/out` 会看到更新包、旁挂的 `.sha256` 和 `.latest.json` 模板。使用 `publish ios --kind webbundle` 时走制品服务的 `ios-webbundle` 通道，`publish ios --kind app` 仍走 TestFlight。发布命令不会部署或修改应用后端的 latest 接口。

## 分批放量

应用后端或静态托管服务提供更新描述。将模板中的 `url` 指向实际文件，支持绝对 HTTPS URL 或站点根路径。将 SHA-256 文件放在同一地址加 `.sha256` 的位置。使用不可变的三段 Web 版本号，每次更新内容都要升版。

```json
{
  "version": "2.3.4",
  "url": "/bundles/app-2.3.4.zip",
  "compatibility": { "minShellVersion": "1.0.0", "bridgeVersion": 1 },
  "rollout": 10
}
```

安装实例本地随机生成一个 0 到 99 的固定整数，不使用账号或设备标识。小于 `rollout` 的实例入选。可将同一个描述由 10 逐步调整到 30、100，无需重新打包。设为 0 会阻止新的命中。下次成功检查到同一版本已不符合条件时，会撤销该版本的待启用状态。

**停止放量不会远程卸载已启用的版本。** 离线设备和已下载且未再次检查的设备仍可能在下次启动启用缓存包。如需撤回已生效的版本，可在应用内主动回滚，或发布修复后的更高版本。

旧描述只含 `version` 和 `url` 时视为全量。新壳下载前检查描述，安装、启用、恢复时复查包内清单的版本、来源、标识、环境和兼容范围。旧壳可能忽略新字段，迁移期间请为旧壳保留独立的查询地址或由后端筛选。直接调用移动端旧接口 `install({url, version, sha256})` 不请求 latest，业务自行控制分发。需要统一灰度行为时使用 `check()`。

## 检查、激活与确认

`next-launch` 在后台检查并暂存更新，在下一次冷启动时选择可用包。手机端 `prompt` 由业务调用 `check()`，桌面端维持启动及周期检查。两种模式都可以主动检查。

```ts
import { shell } from 'webview-app-shell/web'

await shell.ready()
await renderAndInitializeApplication()
// 每次成功启动都要做。可在内置版本上调用。
if (shell.supports('hotUpdate.notifyReady')) await shell.hotUpdate.notifyReady()

// 放在“检查更新”按钮的回调中
if (shell.supports('hotUpdate.check')) {
  const { status } = await shell.hotUpdate.check()
  if (status === 'installed' || status === 'already-installed') {
    const { pending } = await shell.hotUpdate.pending()
    if (pending && confirm('加载版本 ' + pending.version + '？')) {
      await shell.hotUpdate.activate({ version: pending.version })
    }
  }
}
```

`check()` 会下载符合条件的版本。`deferred` 表示未命中灰度，`incompatible` 表示描述中的版本约束不匹配，`known-bad` 表示本机已阻止该版本，`up-to-date` 表示没有更高版本。其他结果及错误见 [SDK 类型](../web/index.d.ts)。业务需处理调用失败。页面切换会重载，请先保存草稿、结束录音等操作。启动诊断的 `markReady()` 不会确认热更新。

## 查看历史与回滚

```ts
if (shell.supports('hotUpdate.history')) {
  const state = await shell.hotUpdate.history()
  console.log(state.active, state.baked, state.confirmed, state.pending)
  console.log(state.history, state.blocked)
}
```

| 操作 | 效果 |
| --- | --- |
| `await shell.hotUpdate.rollback()` | 选择最近一个仍可用的已确认版本，无可用历史时返回内置版本 |
| `await shell.hotUpdate.rollback({ version: '2.3.3' })` | 指定本地历史版本，目标不存在或校验失败时保留当前版本并报错 |
| `await shell.hotUpdate.rollback({ version: 'baked' })` | 直接恢复当前安装包内置的 Web 资源 |

当前已是内置版本时无需回滚。每次正常升级时，已经确认过的旧版本才进入历史，最多保留 3 个。未确认的版本连续启动失败时优先回到最近可用的历史版本，文件丢失或不兼容时继续向前选择，最后回到内置版本。回滚会撤销待启用版本，阻止自动装回刚撤回和跳过的版本，阻止列表最多保留 20 项。历史只在本机保存，重新安装或更换原生包后可能被清除。回滚不会还原数据库或业务存储，请确保业务数据能够被旧版本读取。

## 本地验证

`npm run check` 覆盖配置、构建、灰度边界、历史裁剪、主动回滚、自动恢复和桌面桥接。macOS 上可运行 `APPSHELL_TEST_SWIFT=1 npm run check`，额外用 Swift 解开 CLI 生成的 iOS 包并运行版本状态测试。Android 测试位于生成工程的 `:app:testDebugUnitTest`。
