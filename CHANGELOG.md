# 更新日志

## Unreleased — 运行时与插件

- 新增 `shell.channels` 多窗口请求应答、`shell.pages` 原生页面路由和 `shell.access` 权限管理，提供三端详情页插件。
- 新增可选的 `backgroundJobs` 后台任务，支持延迟执行、公开 JSON 预取、持久化查询和取消。
- 新增 `appshell pipeline` 多目标发布流水线，统一核对提交和产物摘要。默认不上传。提供 CI 校验与业务发布模板。

- 新增三端原生对话框插件和 `appshell plugin create`，可生成 Android、iOS 和 Electron 插件。
- 新增 `shell.payments`，支持二维码订单解析、原生确认、Android 微信调起与服务端查单。运行示例使用本地模拟订单。
- 新增 `shell.uploads` 和 `shell.tasks`，支持 tus 断点续传、跨启动进度恢复、前台定时任务和联网恢复。

- 新增可选的原生安全存储插件，接入 Android Keystore、iOS Keychain 和 Electron safeStorage。
- 新增 `shell.http`、`shell.remoteConfig` 和 `appshell remote-config`，提供 JSON 请求、按平台分发的配置与功能开关。
- 新增 `shell.monitor`，支持页面错误和性能统计。宿主诊断增加原生崩溃、卡死和渲染进程崩溃事件。

- Web SDK 新增 `shell.auth`、`shell.inbox` 和 `shell.sync`。支持登录状态恢复、授权检查、按账号归档消息、离线变更队列和增量数据快照。
- 运行示例新增本地体验账号和留言同步流程，提供 Android、iOS 的 Appium 设备检查命令。
- Android、iOS 和 Electron 新增 `builtin:downloads` 后台下载队列，支持暂停、恢复、取消及跨启动查询。`builtin:files` 增加原生文件预览。
- 新增 `appshell app-update` 生成安装包版本描述。SDK 支持检查版本和打开预设商店地址。
- 新增 `shell.preferences` 管理主题、语言、翻译词典和系统偏好变化。运行示例可切换中英文与深浅色。
- 新增内置文件与浏览器插件。文件支持 HTTPS 下载、进度、取消、断网恢复、查询元数据和重命名。三端统一提供宿主导航、根页保护及网络恢复通知。
- 新增七个可选原生插件，覆盖拍照、选图、扫码、单次定位、文本剪贴板、生物识别和系统分享。使用 `appshell plugin list` 查看平台、权限、用途说明和方法。
- 热更新支持壳版本范围、固定分组灰度、最近 3 个已确认版本和主动回滚。CLI 新增独立 iOS WebBundle 及三端更新描述模板。
- Android、iOS 和 Electron 主窗口可按需开启启动诊断。支持空白页面和无响应检测、手动确认、原生恢复提示及本地 JSON 报告。
- 新增统一 shell SDK、宿主信息、事件、网络状态、KV 存储和文件接口，保留旧版具名导出。未提供的原生操作会以带错误码的 Promise 拒绝。
- Android、iOS、Electron 支持 plugin.json 独立插件。新增 plugin add、capabilities 命令、可运行示例与类型测试。
- WebView 项目仅需配置实际使用的平台和对应推送提供商。doctor 可单独检查桌面工具链。
- 热更新确认仍需业务在页面可用后显式调用。新宿主和原生插件需要重新构建安装包。

## Unreleased — 开源整理

- 使用 MIT 许可证，移除内部部署地址、业务产品标识、真实示例 AppID、内部迁移及验收记录。
- npm 包名改为 `webview-app-shell`；SDK 导入路径为 `webview-app-shell/web`。
- Android 模板命名空间改为 `org.appshell`；生成应用的 applicationId / Bundle ID 仍由配置决定。
- Android 安全区 CSS 变量改为 `--appshell-native-safe-top`，录音权限偏好存储名改为 `appshell_permissions`。
- 制品发布令牌必须通过 `--token-env` 显式指定，移除对其他工具登录状态的读取；Apollo 模式缺凭据时不回退本地环境。
- `release` 可为 `null`，本地构建不再要求配置制品服务。
- 增加通用配置示例、开源元数据和回归测试。

以上标识调整可能影响从旧外壳升级的应用；迁移时需要核对 Web 导入、CSS、扩展类引用、固定快捷方式及权限状态，不应直接覆盖已发布应用。

## 0.17.2 — 开源整理前的功能基线

保留 Android / iOS / Electron / HarmonyOS / 微信小程序及 nsh 引擎的构建实现，支持按能力组装配录音、权限、上传、推送、热更新、屏幕共享和桌面系统集成。

此版本号表示代码基线，不表示开源整理后已完成全部平台重新验收。当前验证范围和未解决事项见 [开源准备审计](docs/open-source-audit.md)。
