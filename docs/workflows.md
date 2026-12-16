# 原生对话框、扫码支付、断点续传和前台任务

从 [运行示例](../examples/runtime/workflows.js) 可以直接试用模拟订单、定时计数和文件续传。模拟订单固定为 1.09 元，只在本地演示，不会扣款。扫码演示只接受内容为 `APP-SHELL-DEMO` 的二维码。上传需要自己的测试服务。

## 原生对话框

在项目根目录运行 `npx appshell plugin add builtin:dialogs` 并重新构建。Android、iOS 和 Electron 可用，无需额外权限。

```js
import { shell } from 'webview-app-shell/web'

await shell.ready({ required: ['dialogs.confirm', 'dialogs.choose'] })
const { index } = await shell.dialogs.choose({
  title: '刷新间隔', choices: ['5 秒', '15 秒', '30 秒'], cancel: '取消',
})
if (index !== null) {
  const { confirmed } = await shell.dialogs.confirm({ title: '应用新的刷新间隔？', ok: '应用' })
  if (confirmed) await shell.dialogs.alert({ title: '已确认', message: '所选秒数 ' + [5, 15, 30][index] })
}
```

`index` 从 0 开始，取消选择返回 `null`。确认框取消时 `confirmed` 为 `false`。标题限 100 字，正文限 1000 字，选项为 1 到 6 个，选项和按钮文字各限 40 字。多个对话框并发时可能收到 `BUSY`。在应用内主动操作后调用，避免启动时弹窗。

## 扫码支付

扫码使用 `builtin:scanner`，需声明相机权限及 iOS 用途文案，见[原生插件配置](native-plugins.md)。支付确认使用 `builtin:dialogs`。通用接口通过业务适配器连接订单服务和支付渠道。Android 使用微信时，还需要在[构建配置](config.md)启用 `wechat` 并设置对应的应用 ID。

下例假设业务端已经提供带身份校验的 `post(path, body)`，返回解析后的 JSON。订单服务和签名接口由接入方实现。路径可按业务调整。

```js
await shell.ready({ required: ['payments.scan', 'payments.configureWechat'] })
shell.payments.configureWechat({
  resolve: ({ code }) => post('orders/resolve', { code }),
  prepay: ({ id }) => post('orders/wechat', { id }),
  query: ({ id }) => post('orders/query', { id }),
})

// 在用户点击扫码后执行。也可以用 prepare({ code }) 处理业务页取得的码。
const order = await shell.payments.scan()
const result = await shell.payments.pay({ id: order.id })
if (result.status === 'pending') {
  // 在订单详情页或应用回到前台时，用原订单重新查询。
  console.log('等待服务端确认', order.id)
}
```

| 回调 | 返回字段 | 业务约定 |
| --- | --- | --- |
| `resolve` | `id`、`merchant`、`amountMinor`、`currency`、`expiresAt` | 扫码文本只作为不透明的查询参数。由服务端识别并验证订单归属、收款方、金额和有效期。SDK 不打开扫码内容中的地址。 |
| `prepay` | `id`、`amountMinor`、`currency`、`request` | 用户确认后由服务端生成微信调起参数。签名材料留在服务端，以订单 ID 保证幂等。 |
| `query` | `id`、`amountMinor`、`currency`、`status` | 订单服务核验渠道结果后返回 `paid`、`pending`、`failed` 或 `cancelled`。 |

本版支持人民币。金额为正安全整数，以分为单位，币种固定为 `CNY`，过期时间为 Unix 毫秒。订单 ID 为 1 到 64 个英文字母、数字、点、下划线或连字符。微信 `request` 接收 `appid`、`partnerid`、`prepayid`、`noncestr`、`package`、`timestamp`、`sign` 七个字符串字段，其中 `package` 为 `Sign=WXPay`。

其他支付渠道可调用 `shell.payments.configure({ resolve, authorize, query })`，用 `authorize({ order })` 完成渠道调起。适配器应在调起前验证服务端返回的支付参数属于当前订单。每个页面只保留一笔待确认订单。账号切换后重新配置适配器，之前的订单随之失效。

- 只有二维码格式的扫码结果可进入解析流程。核对框显示服务端返回的商户、准确金额和订单号。取消确认不会执行预下单或调起渠道。
- `pay` 的 `signal` 和 `timeoutMs` 只控制调起前的等待。已显示的原生窗口可能仍需用户关闭。渠道调起后，无论回调成功、失败或丢失，均以服务端查单为准。适配器应自行设置网络和渠道等待上限。
- 调起后会消耗待确认订单。若查单请求失败则返回 `pending`，身份或金额不匹配时报 `INVALID_RESULT`。两者都应通过 `await shell.payments.query(order)` 核实，避免重复发起支付。重启后可从业务订单列表取回原始 ID、金额和币种再查。SDK 不持久化扫码原文或签名参数。

## 文件断点续传

`shell.uploads` 使用 [tus 1.0 核心协议](https://tus.io/protocols/resumable-upload)。业务服务先为文件创建固定长度、初始偏移为 0 的独立 HTTPS 会话。上传 URL 的主机和路径须唯一标识该会话，查询参数可用于短期授权并可更新。请从可信服务取得 URL。客户端禁止重定向，不发送 Cookie。

```js
await shell.ready({ required: ['uploads.upload', 'files.pick'] })
const [file] = await shell.files.pick()
const id = 'user42-report7'
const previous = await shell.uploads.get({ id })
// 业务接口负责首次创建或取回同一会话的最新授权地址。
const { url } = await getUploadSession({ id, size: file.size })
const send = previous ? shell.uploads.resume : shell.uploads.upload
try {
  await send({ id, file, url, onProgress: ({ offset, size }) => console.log(offset, size) })
} catch (error) {
  if (error.code !== 'PAUSED') throw error
}
```

- 将 `shell.uploads.pause({ id })` 绑定到暂停按钮。收到 `PAUSED` 后可以继续，传入 `AbortSignal` 取消时返回 `CANCELLED`。首次校验文件或首次 HEAD 时中断可能尚无记录，重新调用 `upload` 即可。
- 每次先用 HEAD 获取服务端偏移，再按最多 2 MiB 的分块 PATCH。仅接受符合协议的进度回执。连接中断时服务端可能已经接收了更多数据，恢复以 HEAD 为准。不会自动重试 PATCH。
- 需要 Web Crypto、Fetch 和可用的 SDK 存储。页面会分块读取完整文件计算内容和会话摘要，首次上传也需要这一步。本地保存任务 ID、摘要、长度与已确认偏移。任务按环境隔离，建议在 ID 中区分账号。ID 限 1 到 80 位字母、数字、下划线或连字符。
- 在 `shell.uploads.list()` 查看状态。重启后重新选取原文件并提供同一会话地址。不同文件、不同路径、错误偏移或长度返回 `UPLOAD_MISMATCH`。`remove({ id })` 只清除本地记录，服务端资源由业务服务管理。清除后无法继续已有非空会话。
- 跨域服务要允许 WebView 来源、HEAD、PATCH、OPTIONS 及请求头 `Tus-Resumable`、`Upload-Offset`、`Content-Type`，暴露响应头 `Tus-Resumable`、`Upload-Offset`、`Upload-Length`。首次 HEAD 应返回已知长度。PATCH 成功返回 204。
- 传输依赖页面运行。需要系统后台整文件上传时可继续用 `shell.backgroundUpload`，两种任务独立管理。

## 前台任务

```js
await shell.tasks.schedule({
  id: 'inbox-refresh', intervalMs: 30000, onlineOnly: true,
  async run({ reason, signal }) {
    const response = await shell.http.request({ path: 'inbox' }, { signal })
    if (!signal.aborted) renderInbox(response.data, reason)
  },
})
// 页面卸载或账号退出时执行
await shell.tasks.cancel({ id: 'inbox-refresh' })
```

示例依赖已经配置的 [HTTP 客户端](services.md)。任务仅在当前页面存活期间有效，重启后需重新登记。默认立即执行，可用 `immediate: false` 推迟首次执行。每次完成后等待指定间隔，最短 1000 毫秒。切入后台或仅联网任务失去网络时停止计时并触发取消信号。回到前台或网络恢复时执行一次，尚未结束的回调会先完成。业务回调需要响应 `signal`。

用 `shell.tasks.list()` 查询 `waiting`、`running`、`paused` 和 `failed`。失败后下个周期继续。相同 ID 重复登记返回 `BUSY`。任务不会唤醒已被系统终止的应用。

## 创建独立插件

在有本地 `appshell.config.json` 的 WebView 项目根目录执行以下命令。

```sh
npx appshell plugin create LabelPrinter
npx appshell plugin add plugins/LabelPrinter
npx appshell capabilities android --env test
```

第一步生成 `plugin.json`、Android Java、iOS Swift 和 Electron CommonJS 源码。默认方法 `echo` 可在重新构建后用 `await shell.call('LabelPrinter.echo', { text: 'hello' })` 验证。生成命令不修改项目配置，也不会覆盖现有目录。新增方法时同步更新清单和各端实现，详见[独立插件说明](runtime.md)。
