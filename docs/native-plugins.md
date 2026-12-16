# 按需接入原生功能

外壳随包提供十三个独立插件，默认不启用。Android 和 iOS 支持全部十三个，Electron 支持详情页、原生对话框、选图、文本剪贴板、安全存储、文件管理、后台下载与应用内浏览器。HarmonyOS、微信小程序和普通网页目前没有这些宿主插件。

## 选择插件

```sh
npx appshell plugin list
npx appshell plugin add builtin:photos
npx appshell capabilities android --env test
```

第一条命令在项目外也能运行。第二条把选图插件写入本地配置，先校验整个项目，失败时保留原文件。最后一条查看选定环境的构建清单。插件使用原生代码，增删插件后需要重新构建并安装应用。

可直接编辑 `appshell.config.json`，在一次修改中合并插件、权限和用途文案。下面是启用全部十三个插件的配置片段，保留原有的其他字段。Apollo 项目在构建配置中作同样的修改。

```json
{
  "plugins": [
    "builtin:camera", "builtin:photos", "builtin:scanner", "builtin:location",
    "builtin:clipboard", "builtin:biometrics", "builtin:share",
    "builtin:browser", "builtin:files", "builtin:downloads", "builtin:secure-storage", "builtin:dialogs", "builtin:pages"
  ],
  "permissions": ["camera", "location"],
  "ios": {
    "usageDescriptions": {
      "NSCameraUsageDescription": "点击拍照或扫码时访问相机。",
      "NSLocationWhenInUseUsageDescription": "点击定位时获取一次当前位置，显示附近门店。",
      "NSFaceIDUsageDescription": "打开本机私密相册时使用面容 ID 验证身份。"
    }
  }
}
```

只保留实际需要的权限和说明，文案要对应应用的实际用途。未配置 iOS 目标时省略 iOS 说明。启用生物识别时应同时登记插件和 Face ID 文案，配置会检查多余或缺失的用途说明。

| 插件 | Web SDK | 接入要求与返回值 |
| --- | --- | --- |
| `builtin:camera` | `shell.camera.takePhoto()` | 声明 `camera` 和 iOS 相机用途。返回 JPEG Blob，不自动保存到系统相册 |
| `builtin:photos` | `shell.photos.pick()` | 通过系统选择器选择一张图片，返回 Blob。无需申请整个图库的读取权限。配置中的 `photos` 权限用于写入相册 |
| `builtin:scanner` | `shell.scanner.scan()` | 声明 `camera` 和 iOS 相机用途。识别一次，返回 `{ text, format }`，不会自动打开链接 |
| `builtin:location` | `shell.location.getCurrentPosition({ timeoutMs, enableHighAccuracy })` | 声明 `location` 和 iOS 前台定位用途。返回 `{ latitude, longitude, accuracy, timestamp }`，精度单位是米，时间戳为 Unix 毫秒 |
| `builtin:clipboard` | `shell.clipboard.readText()`、`writeText(text)` | 读写纯文本。没有可读文本时返回空字符串。系统可能提示用户确认粘贴 |
| `builtin:biometrics` | `shell.biometrics.isAvailable()`、`authenticate({ reason })` | iOS 声明 Face ID 用途。先检查 `{ available }`，验证成功返回 `{ verified: true }`。原因长度为 1 到 128 个 UTF-16 代码单元 |
| `builtin:share` | `shell.share.open({ title, text, url, image })` | 至少提供文字、HTTP(S) 链接、图片 Blob 中的一项。标题可选。返回 `{ presented: true }` 表示系统分享面板已经打开，无法据此判断是否发送成功 |
| `builtin:browser` | `shell.browser.open({ url })` | 在独立浏览界面打开 HTTP 或 HTTPS 链接 |
| `builtin:files` | `shell.files.download`、`preview`、`stat`、`rename`、`save`、`read`、`list`、`remove` | 操作应用私有目录，无需额外存储权限 |
| `builtin:secure-storage` | `shell.secureStorage.isAvailable`、`get`、`set`、`remove` | [原生安全存储](services.md#原生安全存储)，每项最多 4096 个 UTF-8 字节 |
| `builtin:pages` | `shell.pages.open` | [原生详情页](platform.md#原生页面路由)，返回选择结果，无需权限 |
| `builtin:dialogs` | `shell.dialogs.alert`、`confirm`、`choose` | [系统提示、确认与单选](workflows.md#原生对话框)，无需权限 |
| `builtin:downloads` | `shell.downloads.enqueue`、`list`、`get`、`pause`、`resume`、`cancel`、`remove` | 后台下载 HTTPS 文件，支持持久化任务和断点续传 |

详见[导航、下载与离线恢复指南](navigation-and-files.md)和[后台下载与文件预览](delivery.md)。

## 在用户点击时调用

```ts
import { shell, ShellError } from 'webview-app-shell/web'

await shell.ready()
const pick = document.querySelector<HTMLButtonElement>('#pick')!
const share = document.querySelector<HTMLButtonElement>('#share')!
let selected: Blob | undefined

pick.hidden = !shell.supports('photos.pick')
share.hidden = !shell.supports('share.open')
share.disabled = true

pick.onclick = async () => {
  try {
    selected = await shell.photos.pick()
    share.disabled = false
  } catch (error) {
    if (error instanceof ShellError && error.code === 'CANCELLED') return
    console.error(error)
  }
}

share.onclick = async () => {
  if (selected) await shell.share.open({ image: selected })
}
```

[权限详情页](../examples/runtime/platform.js)、[对话框与支付](../examples/runtime/workflows.js)、[应用服务](../examples/runtime/services.js)、[设备功能](../examples/runtime/kit.js) 和[文件管理页](../examples/runtime/workspace.js) 演示全部十三个插件。拍照、定位和读取剪贴板等操作由按钮触发。`supports` 表示宿主提供该方法，设备是否有相机、用户是否授权等仍需在调用时处理。动态接口沿用同一套参数校验，例如 `shell.call('clipboard.writeText', { text: '你好' })`。

- 选图和分享支持 JPEG、PNG、GIF、WebP、HEIC、HEIF、AVIF，单张上限 10 MiB。能否选取、预览或接收某种格式还取决于系统和目标应用。选图保留文件内容，可能包含拍摄信息。Android 分享图片使用应用缓存，下一次分享图片时清理一天前的旧文件。
- 扫码支持 QR_CODE、CODE_39、CODE_128、EAN_8、EAN_13、UPC_E、AZTEC、DATA_MATRIX 和 PDF_417。请将识别结果作为输入文本处理。
- 单次定位的 `timeoutMs` 范围为 1000 到 60000 毫秒，默认 15000，包含等待授权时间。默认不请求高精度，开启后仍尊重系统的模糊定位选择。取得结果、失败或超时后结束本次定位。
- 本机验证使用 iOS 生物识别或 Android 强生物识别，不回退到设备密码。结果仅用于本机交互，服务端仍须独立验证用户身份。
- 常见错误码有 `CANCELLED`、`BUSY`、`PERMISSION_DENIED`、`UNAVAILABLE`、`UNSUPPORTED`、`AUTH_FAILED`、`TIMEOUT` 和 `TOO_LARGE`。用户取消时无需自动重试。SDK 第二个参数中的超时或取消信号只结束网页等待，无法关闭已经展示的系统界面。
