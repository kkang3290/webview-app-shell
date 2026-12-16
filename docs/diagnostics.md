# 启动诊断与恢复

适用于 WebView 引擎的 Android、iOS 和 Electron 主窗口。在 appshell.config.json 顶层加入以下配置并重新构建原生壳。省略 `diagnostics` 或写 `null` 时不开启检测，也不注册诊断插件。

```json
{
  "diagnostics": {
    "startupTimeoutMs": 15000,
    "readiness": "auto"
  }
}
```

`startupTimeoutMs` 必须是 3000 到 120000 之间的整数，单位为毫秒。两种就绪方式都由宿主计时，每次主文档加载重新开始。切到后台、隐藏或最小化窗口会暂停待完成的检查，回到前台会重新给予完整时限。单页应用内部路由不重启检查。

| 模式 | 适用场景 | 就绪依据 |
| --- | --- | --- |
| `auto` | 老项目、无需改业务代码 | 到期时检测视口内有尺寸的文字、图片、画布、表单等内容。业务也可提前确认 |
| `manual` | 登录、异步初始化、常驻骨架屏、特殊渲染 | 每次主文档加载后由业务明确调用 `markReady()` |

自动检测使用 DOM 启发式判断。它无法区分可交互页面、占位内容和空画布，也可能漏掉纯 CSS 绘制的页面。探测最多检查 2048 个节点，超过预算记为 `inconclusive` 并结束检查。对就绪时机要求严格的项目推荐使用手动模式。

## 页面接入

在主界面渲染、路由和必要数据准备完成后调用。新旧壳共用页面时先探测方法。

```ts
import { shell } from 'webview-app-shell/web'

await shell.ready()
await renderApplication()

if (shell.supports('diagnostics.markReady')) {
  await shell.diagnostics.markReady()
}
```

`shell.ready()` 只做桥接初始化和能力检查。启动诊断与热更新分开确认，两者不会替对方确认。启用热更新的项目仍需在业务验收通过后调用 `shell.hotUpdate.notifyReady()`。自动探测成功、重试、复制报告均不会更改热更新版本或坏包计数。

## 出错时

- 到期后宿主执行只读探测。页面为空、手动模式未确认，或探测再等 2 秒仍无响应时，宿主提供恢复提示。用户可复制诊断、继续等待或重新加载首页。重载可能丢失未保存的内容，外壳不会因检测超时自动重载。
- 加载尚未结束时，空文档记为 `timeout`。加载完成后空页面记为 `blank`。自动模式下，如果超时提示出现后页面完成加载并显示内容，宿主会关闭提示。
- 用户选择继续等待后，本次检测结束。新导航取消旧定时器，迟到的探测结果不能触发下一页的恢复。提示出现后若收到本次页面就绪确认，会关闭提示。
- Electron 还处理主文档加载失败和渲染进程退出。Android 8 及以上若 WebView 渲染进程已退出，可选择重建 Activity 或退出。iOS 保留 Capacitor 自带的 WebContent 退出重载逻辑。
- 白屏和超时恢复针对主文档启动阶段。启用诊断后，宿主也会记录系统提供的崩溃和卡死分类，详见[本地性能与崩溃记录](services.md#本地性能与崩溃记录)。

## 读取与导出

```ts
if (shell.supports('diagnostics.getReport')) {
  const report = await shell.diagnostics.getReport()
  console.table(report.events)
  const blob = await shell.diagnostics.exportReport()
  // 可选，安装了 LocalFiles 时保存到应用私有目录
  if (shell.supports('files.save')) {
    await shell.files.save({ name: 'startup.json', data: blob })
  }
}
```

`exportReport()` 生成 JSON Blob，页面可自行展示或保存。恢复提示上的“复制诊断”直接由宿主写入系统剪贴板，即便网页业务脚本没运行也能使用。示例应用里的“查看启动诊断”展示相同结构的报告。

每个应用仅在本地保留最近 64 条宿主事件，跨重启保留。报告包含当前壳的应用标识、版本、构建号、环境、平台、检测设置和事件时间线。事件用 `at` 表示 Unix 毫秒时间戳，`elapsedMs` 为从本次导航开始的耗时，含等待和后台时间。以 `navigation` 分隔各次加载。`loaded` 记录宿主收到加载结束信号，`ready` 表示业务确认，`content` 表示自动探测到内容。失败原因包括 `blank`、`timeout`、`unresponsive`、`load_failed`、`renderer_crash`、`renderer_gone`，用户选择记为 `retry` 或 `wait`。

系统补报的 `native_crash` 和 `native_hang` 与本次导航无关，`elapsedMs` 记为 0。Android 使用退出时间，iOS 使用系统报告区间结束时间。

外壳不会自动上传报告，也不采集页面原文、地址、查询参数、错误文本或用户存储数据。`await shell.diagnostics.clear()` 清空历史记录，独立于 `shell.storage.clear()`。当前尚未结束的导航仍可继续产生事件，已经复制或另存的副本不会随之删除。
