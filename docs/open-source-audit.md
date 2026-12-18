# 开源准备审计

日期：2026-12-18（基于 2026-11-18 初版更新）。范围：当前仓库的第一方源代码、原生模板、内置插件、文档、示例、npm 锁文件与打包文件列表。结论：**已完成依赖瘦身、核心安全与跨端稳定性加固及本地自动化回归；不应据此宣称已完成全平台真机验收或法律许可全量审查。**

## 已完成

- **信息清理与标识规范化**：清除内部服务域名、私有地址、业务产品名与真实 AppID；统一包名为 `webview-app-shell`、Android 命名空间为 `org.appshell`；添加 MIT、贡献/安全说明、第三方组件清单与通用配置示例。
- **依赖链瘦身与安装脚本防护**：将 `miniprogram-ci@2.1.31` 移出默认 `dependencies` 改为可选 `peerDependencies`（仅真实上传微信小程序时按需安装），`node_modules` 从 1,368 包 / 405 MB 降至 345 包 / 137 MB，`npm audit` 条目从 105（42 critical / 20 high）降至 17（1 critical / 1 high / 15 moderate）；`.npmrc` 与 CI/发布模板统一启用 `--ignore-scripts`。
- **凭据与构建路径加固**：
  - 拆分 `src/env-credentials.mjs` 与 `src/schema.mjs`，消除 `src/` 5 路循环依赖；
  - Apollo 签名/上传凭据改为作用域化瞬时落盘（`with*`），不再在 `web.command` / `extension.command` / `pod install` 执行前暴露在临时目录；`run()` 支持敏感参数脱敏；
  - 统一 `.appshell` 父路径符号链接检查（`safeSubpath`）并阻止 `copyDir` 符号链接越界；
  - `artifact.mjs` 对上传票据与下载地址强制校验 HTTPS、禁用自动重定向、增加请求超时，并改为 `fs.openAsBlob` 流式上传；
  - `ios.mjs` 调试开关由硬编码 `env.name !== 'prod'` 改为绑定 `type === 'debug'`；支持 Windows `gradlew.bat` / `junction` / 纯 Node `ustar` 归档。
- **桌面、移动、鸿蒙与插件安全/稳定性加固**：
  - Web SDK 隔离公共 `shell.storage` 与内部 SDK 存储命名空间，修复 `sync`、`preferences`、`waitForBackgroundUpload`、`timeoutMs: undefined`、`http` 路径校验与 SSR 全局引用问题；
  - Electron 校验 iframe `requestingOrigin` 与 `mainFrame`，收紧 `site.js` 热更端点主窗口校验与流错误处理，收窄三端 `BackgroundUpload` 可读取目录至 `appshell-recordings/` 与 `appshell-files/`；
  - 三端热更新与下载均补齐网络/解压/流式字节上限（iOS `ShellZip` 改为流式 `compression_stream`；Desktop 改为异步流式 `createGunzip`）；Android/iOS `WebBundleUpdater.install()` 锁定到构建期 `latestUrl` 主机；
  - 修复 iOS `downloads` 重定向绕过、iOS `share` 允许 `image/svg+xml`、iOS `scanner` 摄像头竞态、Android 10 个内置插件 `getActivity()` 空指针、Android 录屏回放目录名不一致、Android `WXEntryActivity` 签名校验、HarmonyOS `BRIDGE_SCRIPT` 注入时机及小程序 `%20` 路径校验。
- **跨平台 CI 与语法/类型校验**：`npm run check` 覆盖全量 JS/MJS/CJS 语法检查、TypeScript 严格类型检查与 Node/Swift 回归测试；`.github/workflows/check.yml` 升级为 `ubuntu` / `macos` / `windows` 三平台矩阵并校验 `configure.rb`、iOS 插件 Swift 语法与 `npm pack --dry-run`。

## 当前验证结果

| 检查 | 结果 / 边界 |
| --- | --- |
| `npm run check`（含 `APPSHELL_TEST_SWIFT=1`） | 覆盖全量 JS/MJS/CJS 语法检查、`test/runtime.types.ts` 严格类型检查及 18 个测试套件（159 项 Node 测试 + Swift 更新/下载专项测试） |
| Ruby & iOS 插件语法 | `templates/ios/configure.rb` 通过 `ruby -c`；15 个 `templates/plugins/*/ios/*.swift` 通过 `swiftc -parse` |
| `npm ci --ignore-scripts` | 成功；345 个包（137 MB），未执行依赖 lifecycle scripts |
| `npm pack --dry-run` | 已校验白名单文件列表，含 `templates/plugin-scaffold`、不含 `node_modules` / `.appshell` / 密钥 |
| `npm audit --json` | 剩余 17 项（1 critical、1 high、15 moderate），主要来自 `@capacitor/cli` 与 `electron-builder` 传递依赖；如业务按需安装 `miniprogram-ci@2.1.31`，仍须在隔离 runner 中运行 |
| 平台完整编译与真机验收 | 尚未在本次本地检查中执行完整 Gradle APK、Xcode 真机 IPA、Hvigor HAP 或微信真机上传 |

## 遗留设计边界与发布前事项

1. **热更新独立发布者签名（设计边界，待按协议演进）**：Android/iOS `install()` 已锁定构建期更新源主机并补齐三端资源上限，但 `.sha256` 仍与包体来自同一更新信任边界，尚无独立非对称签名（如 Ed25519 公钥验签）。更新服务与存储仍属于信任边界。
2. **鸿蒙命令行密码限制**：`hap-sign-tool sign-app` 仍通过参数传递密钥库密码，签名 runner 需保持单租户隔离。
3. **剩余 17 项传递依赖告警**：来自 `@capacitor/cli@8.5.3` 与 `electron-builder@26.18.0` 传递链，升级需配合 Android/iOS/Desktop 真实编译回归。
4. **代码权属、第三方许可与公开渠道**：`THIRD_PARTY_NOTICES.md` 仍需结合最终锁文件完成法务/SBOM 核验；公开发布前需在 `package.json` 补齐 `repository` / `bugs` 并在 `SECURITY.md` 配置私密漏洞接收渠道。
5. **全平台编译与设备验收**：修改原生模板后，仍需在 Android/iOS/Desktop/HarmonyOS/小程序目标环境完成编译、签名与真机验收（含 Android 生成工程的 `./gradlew testDebugUnitTest`）。
