// 发版：app-shell 是唯一的发布入口，直接调 Artifact Service（不可变版本 + 环境渠道）。
// 发布版本格式：<版本>-<lane>.<artifact 环境>。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import { buildWeb, listFiles } from './web.mjs'
import { BRIDGE_VERSION } from './plugins.mjs'
import { fail, log, run, outDir, artifactName, writeSha256 } from './util.mjs'
import { createClient, publishRelease } from './artifact.mjs'
import { operationContext } from './context.mjs'
import { buildAndroid } from './android.mjs'
import { buildDesktop } from './desktop.mjs'
import { buildNsh } from './nsh.mjs'
import { buildHarmony } from './harmony.mjs'
import { buildIos, uploadTestFlight } from './ios.mjs'
import { publishMiniprogram } from './miniprogram.mjs'

/**
 * Artifact Service 使用的桌面平台标识：
 * macos / windows / linux，而不是 Node 的 darwin / win32。已安装的客户端按这个名字找新版本。
 */
export function artifactPlatform(os) {
  if (os === 'darwin') return 'macos'
  if (os === 'win32') return 'windows'
  if (os === 'linux') return 'linux'
  fail(`不支持的桌面系统 ${os}`)
}

export function releaseVersion(version, lane, artifactEnvironment) {
  return `${version}-${lane}.${artifactEnvironment}`
}

function updateRules(hot) {
  return { bridgeVersion: BRIDGE_VERSION, ...hot.compatibility }
}

function splitUstarPath(relative) {
  if (Buffer.byteLength(relative, 'utf8') <= 100) return { prefix: '', name: relative }
  let split = relative.lastIndexOf('/')
  while (split > 0) {
    const prefix = relative.slice(0, split)
    const name = relative.slice(split + 1)
    if (name && Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100) {
      return { prefix, name }
    }
    split = relative.lastIndexOf('/', split - 1)
  }
  fail(`桌面热更新包内路径超出 ustar 限制（prefix ≤ 155 / name ≤ 100 字节）：${relative}`)
}

function ustarHeader(relative, size) {
  if (size > 0o77777777777) fail(`文件过大，超出 ustar 限制：${relative}`)
  const { prefix, name } = splitUstarPath(relative)
  const header = Buffer.alloc(512, 0)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header[156] = 0x30 // '0' regular file
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write('0000000\0', 329, 8, 'ascii')
  header.write('0000000\0', 337, 8, 'ascii')
  if (prefix) header.write(prefix, 345, 155, 'utf8')
  let checksum = 0
  for (let i = 0; i < 512; i++) checksum += header[i]
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

/**
 * 纯 Node 确定性 POSIX ustar + gzip 打包：不依赖外部 tar，在 macOS / Linux / Alpine / Windows 上完全一致，
 * 且严格兼容桌面端 extractTarGz（无 GNU 'L' 或 pax 'x'/'g' 扩展）。
 */
export function writeUstarTarGz(sourceDir, targetFile) {
  const chunks = []
  for (const relative of listFiles(sourceDir)) {
    const data = fs.readFileSync(path.join(sourceDir, ...relative.split('/')))
    chunks.push(ustarHeader(relative, data.length), data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad) chunks.push(Buffer.alloc(pad, 0))
  }
  chunks.push(Buffer.alloc(1024, 0))
  const gz = zlib.gzipSync(Buffer.concat(chunks))
  // 归零 gzip 头里的 OS 字节（offset 9），确保跨平台确定性输出
  if (gz.length >= 10) gz[9] = 0xff
  fs.writeFileSync(targetFile, gz)
}

function finishBundle(file, manifest, hot) {
  const sha256 = writeSha256(file)
  const latest = { version: manifest.webVersion, url: '/' + encodeURIComponent(path.basename(file)),
    compatibility: manifest.compatibility, rollout: hot.rollout ?? 100 }
  fs.writeFileSync(file + '.latest.json', JSON.stringify(latest, null, 2) + '\n')
  log(`热更新包 ${file}\nSHA-256 ${sha256}\n更新描述模板 ${file}.latest.json`)
  return { file, version: latest.version, sha256, latest }
}

/**
 * 桌面热更新包：桌面用的网页构建（与安装包里烘进去的同一种）+ 清单，打成 ustar 格式的 tar.gz。
 * 只能是 ustar：桌面端的解包器不认长名扩展。
 */
export function buildDesktopWebBundle(config, env) {
  if (!config.desktop) fail('appshell.config.json 没有配置 desktop')
  if (!config.capabilities.includes('hotUpdate')) fail('未启用 hotUpdate 能力，不产出热更新包')
  const web = buildWeb(config, {
    platform: 'desktop', env, appId: config.desktop.appId, build: 0, allowDirty: false,
    web: config.desktop.web, buildEnv: env.desktop.buildEnv, appVersion: config.desktop.version,
    compatibility: updateRules(config.desktop.hotUpdate),
  })
  const version = web.manifest.webVersion
  const target = path.join(outDir(config), artifactName(config, 'webbundle-desktop', version, env.name, '.tar.gz'))
  fs.rmSync(target, { force: true })
  writeUstarTarGz(web.dir, target)
  return finishBundle(target, web.manifest, config.desktop.hotUpdate)
}

/** 热更新包：Web 产物 + 外壳清单打成 zip。只收干净源码。 */
export function buildWebBundle(config, env, platform) {
  if (platform === 'miniprogram') fail('miniprogram 不支持 webbundle：网页走网站部署，小程序代码走微信上传')
  if (platform === 'harmony') fail('harmony 尚未实现热更新包（webbundle）')
  if (!['android', 'ios', 'desktop'].includes(platform)) fail(`不支持的热更新平台 ${platform}`)
  if (platform === 'desktop') return buildDesktopWebBundle(config, env)
  const targetConfig = config[platform]
  if (!targetConfig) fail('没有配置 ' + platform)
  if (!config.capabilities.includes('hotUpdate')) fail('未启用 hotUpdate 能力，不产出热更新包')
  const hot = targetConfig.hotUpdate
  const web = buildWeb(config, {
    platform, env, allowDirty: false, compatibility: updateRules(hot),
    appId: platform === 'ios' ? hot.bundleAppId : targetConfig.applicationId,
    appVersion: platform === 'ios' ? targetConfig.version : config.app.version,
    build: platform === 'ios' ? targetConfig.buildNumber : targetConfig.versionCode,
  })
  const version = web.manifest.webVersion
  const target = path.join(outDir(config), artifactName(config, `webbundle-${platform}`, version, env.name, '.zip'))
  fs.rmSync(target, { force: true })
  run('zip', ['-q', '-r', '-X', target, '.'], { cwd: web.dir })
  return finishBundle(target, web.manifest, hot)
}

function nshArtifact(config, env, { platform, kind, os }) {
  if (kind !== 'app') fail('nsh 引擎的 --kind 只能是 app（nsh 0.4.0 还没有 OTA 热更新包）')
  if (platform === 'ios') fail('iOS 安装包走 App Store Connect / TestFlight，不经 Artifact Service')
  if (platform === 'web') fail('nsh web 静态站点请直接部署静态目录，不经 Artifact Service 发布')
  const built = buildNsh(config, env, platform, { type: 'release', allowDirty: false, os })
  const osName = platform === 'desktop' ? artifactPlatform(os) : platform
  return { version: config.app.version, lane: `nsh-${osName}`, files: built.artifacts.map(a => ({
    // nsh 0.4.0 桌面包只含构建机本身的架构（没有 --arch）；Android APK 默认带 arm64-v8a + armeabi-v7a
    file: a.file, sha256: a.sha256, platform: osName,
    architecture: osName === 'android' ? 'universal' : process.arch === 'arm64' ? 'arm64' : 'x64',
    format: a.format,
  })) }
}

export async function publish(config, env, { platform, kind, dryRun, notes, tokenEnv, candidate = false, os, robot, prepareOnly = false }) {
  if (platform === 'miniprogram') {
    if (config.engine !== 'webview') fail('miniprogram 只支持 webview 引擎')
    if (kind !== 'app') fail('miniprogram 的 --kind 只能是 app；网页更新使用网站部署')
    // tokenEnv is accepted and unused: the upload goes to WeChat, not Artifact Service (same as iOS).
    if (candidate || os !== undefined) fail('miniprogram 不支持 --candidate / --os；上传后在微信后台管理版本')
    return publishMiniprogram(config, env, { dryRun, notes, robot, prepareOnly })
  }
  if (robot !== undefined) fail('--robot 只用于 publish miniprogram')
  os ??= process.platform
  const ctx = operationContext()
  if (config.engine !== 'nsh' && platform === 'ios' && kind === 'app') {
    // iOS 安装包不经 Artifact Service：传到 App Store Connect，由 TestFlight / App Store 分发
    if (candidate) fail('iOS 没有 --candidate：上传后在 App Store Connect 里决定给哪些测试员、是否提交审核')
    if (!ctx.hasAscKey()) fail(ctx.source === 'apollo'
      ? '上传 TestFlight 需要 App Store Connect API 密钥：Apollo 构建配置的 _credentials 里没有 appleAsc'
      : '上传 TestFlight 需要 App Store Connect API 密钥：设置 APPSHELL_ASC_KEY_PATH / APPSHELL_ASC_KEY_ID / APPSHELL_ASC_ISSUER_ID')
    const built = buildIos(config, env, { type: 'release', allowDirty: false, simulator: false })
    if (dryRun) {
      log(`dry-run，未上传。将传到 App Store Connect：${config.ios.bundleId} ${config.ios.version} (${config.ios.buildNumber})：${built.file}`)
      return { artifact: { file: built.file, sha256: built.sha256 } }
    }
    const dispatch = () => ctx.withAscKey(key => uploadTestFlight(built.file, key))
    if (prepareOnly) return { artifact: { file: built.file, sha256: built.sha256 }, dispatch }
    dispatch()
    return { artifact: { file: built.file, sha256: built.sha256 } }
  }
  if (config.release === null && !(prepareOnly && dryRun)) fail('release 为 null：Artifact 发布需要配置 release.artifactService / artifactProject；本地构建可用 build 或 webbundle')
  let artifact
  if (config.engine === 'nsh') {
    artifact = nshArtifact(config, env, { platform, kind, os })
  } else if (platform === 'harmony') {
    if (kind !== 'app') fail('harmony 的 --kind 只能是 app（尚未实现热更新包）')
    const built = await buildHarmony(config, env, { type: 'release', allowDirty: false })
    if (!built.signed) fail('未签名的 HAP 不能发布')
    artifact = { version: config.harmony.version, lane: 'harmony', file: built.file, sha256: built.sha256, platform: 'harmony',
      architecture: 'universal', format: 'hap' }
  } else if (kind === 'app' && platform === 'desktop') {
    const built = buildDesktop(config, env, { type: 'release', allowDirty: false, os })
    const osName = artifactPlatform(os)
    artifact = { version: config.desktop.version, lane: `desktop-${osName}`,
      files: built.artifacts.map(a => ({ file: a.file, sha256: a.sha256, platform: osName, architecture: a.arch, format: a.format })) }
  } else if (kind === 'app' && platform === 'android') {
    const built = buildAndroid(config, env, { type: 'release', allowDirty: false })
    artifact = { version: config.app.version, lane: 'android', file: built.file, sha256: built.sha256, platform: 'android',
      architecture: 'universal', format: 'apk' }
  } else if (kind === 'webbundle') {
    const bundle = buildWebBundle(config, env, platform)
    artifact = { version: bundle.version, lane: `${platform}-webbundle`, file: bundle.file, sha256: bundle.sha256,
      platform: `${platform}-webbundle`, architecture: 'universal', format: platform === 'desktop' ? 'tar.gz' : 'zip' }
  } else if (kind === 'app') {
    fail(`不支持发布平台 ${platform}`)
  } else {
    fail('--kind 只能是 app 或 webbundle')
  }
  const files = artifact.files ?? [{ file: artifact.file, sha256: artifact.sha256, platform: artifact.platform, architecture: artifact.architecture, format: artifact.format }]
  const plan = {
    project: config.release?.artifactProject,
    version: releaseVersion(artifact.version, artifact.lane, env.artifactEnvironment),
    environment: env.artifactEnvironment,
    notes: notes ?? `${config.app.name} ${artifact.lane} ${env.name}`,
    files,
    candidate,
  }
  if (dryRun) {
    if (config.release) log(`dry-run，未上传。将发布到 ${config.release.artifactService}：${plan.project}/${plan.version} → ${candidate ? '候选（不上线）' : `${plan.environment}/stable`}`)
    for (const f of files) log(`  ${f.platform}/${f.architecture}/${f.format}：${f.file}`)
    return { artifact, plan }
  }
  const client = createClient(config.release.artifactService, ctx.artifactToken({ tokenEnv }))
  const dispatch = () => publishRelease(client, plan)
  if (prepareOnly) return { artifact, plan, dispatch }
  return { artifact, plan, urls: await dispatch() }
}
