# 示例应用自动化检查

仓库提供一条可以复用的[页面测试流程](../examples/runtime/e2e/flow.mjs)，以及一个用 Node 调用本机 Appium 的[设备运行器](../examples/runtime/e2e/device.mjs)。脚本使用 WebView 中的 DOM 控件检查交互，适合在专用测试设备上验证打包后的 SDK、页面和原生 KV 存储。

## 运行前

1. 使用[示例构建说明](runtime.md)生成 `test` 环境调试包，将应用预先装在测试设备上。iOS 真机需要自己的开发签名和对应的应用标识。模拟器包仅供模拟器使用。
2. 启动本机 Appium 服务，为 Android 准备 UiAutomator2 和匹配 WebView 的驱动，为 iOS 准备 XCUITest 和可运行的 WebDriverAgent。确认应用可以被测试驱动识别为 WebView。设备选择使用 [Appium 的 udid 参数](https://appium.io/docs/en/latest/guides/caps/)，页面选择使用 [Appium 的上下文接口](https://appium.io/docs/en/latest/guides/context/)。
3. 让设备联网并保持解锁，示例停留在首页、体验账号已退出、没有遗留的待同步留言。测试使用本地模拟服务，SDK 仍会检查系统联网状态。

## 执行

在仓库根目录运行对应命令，替换设备标识。脚本只连接本机回环地址，默认服务端口为 4723。没有设备标识时会直接报错。

```sh
npm run test:device -- android '设备序列号'
npm run test:device -- ios '设备UDID' --port 4723
```

脚本通过示例配置选择应用，不自动安装应用或重置应用数据。找到匹配应用标识与环境的 WebView 后，登录本地体验账号，添加带唯一标记的留言，检查待同步数，手动同步，验证未读数，标记该条已读并删除本次生成的消息，最后退出体验账号。

成功时标准输出包含 JSON 结果和 `login`、`queued`、`synced`、`read`、`logout` 五步。失败返回非零退出码。若设备在保存后掉线，未完成同步的测试留言可能保留。先在测试应用中完成同步、删除相应留言并退出账号，再重试。

`npm run check` 在本机检查 SDK、类型和设备运行器与模拟 Appium 服务之间的请求，包括失败后结束测试会话。该命令不会启动或操作已连接的设备。物理点击、系统授权弹窗、厂商推送和第三方登录需要单独验收。
