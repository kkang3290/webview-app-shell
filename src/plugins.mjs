// Shared build-time registry. Only serializable public metadata crosses into the WebView.
import fs from 'node:fs'
import path from 'node:path'
import { PACKAGE_ROOT, fail, isInsidePath } from './util.mjs'

export const BRIDGE_VERSION = 1

let cachedVersion = null
function shellVersion() {
  if (cachedVersion === null) {
    cachedVersion = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version
  }
  return cachedVersion
}

const targets = {
  android: ['recording', 'hotUpdate', 'wechat', 'push', 'backgroundUpload', 'screenCapture', 'backgroundJobs'],
  ios: ['recording', 'hotUpdate', 'push', 'backgroundUpload', 'screenCapture', 'backgroundJobs'],
  desktop: ['recording', 'hotUpdate', 'backgroundUpload', 'windows', 'system', 'screenCapture', 'backgroundJobs'],
  harmony: ['recording'],
  miniprogram: [],
}
export const CAPABILITIES = [...new Set(Object.values(targets).flat())]
export const supportsGroup = (platform, name) => Boolean(targets[platform]?.includes(name))
export const enabledGroups = (config, platform) => platform === 'harmony' ? config.harmony?.capabilities ?? []
  : config.capabilities.filter(name => supportsGroup(platform, name))

const reserved = new Set(('App Permissions ShellRuntime ShellDiagnostics WebRecording AppControl StatusBarTheme WebBundleUpdater NativeRecorder ' +
  'RecordingKeepAlive RecordingLocalFile SystemAudio Push BackgroundUpload ScreenCapture WechatAuth WechatPay WechatShare ' +
  'Windows SystemShell ShellMicrophone SimulatorMicrophone CapacitorHttp CapacitorCookies WebView Console BackgroundJobs').toLowerCase().split(' '))
const semver = /^\d+\.\d+\.\d+$/
const isObject = value => value && typeof value === 'object' && !Array.isArray(value)
const list = value => Array.isArray(value) && value.every(item => typeof item === 'string')
function newer(a, b) {
  const parts = b.split('.').map(Number)
  for (const [i, n] of a.split('.').map(Number).entries()) if (n !== parts[i]) return n > parts[i]
  return false
}

const bundled = path.join(PACKAGE_ROOT, 'templates', 'plugins')
const scaffold = path.join(PACKAGE_ROOT, 'templates', 'plugin-scaffold')
let cachedBuiltinIds = null
function getBuiltinIds() {
  if (cachedBuiltinIds === null) {
    cachedBuiltinIds = fs.readdirSync(bundled, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
  }
  return cachedBuiltinIds
}

export function builtinCatalog() {
  return getBuiltinIds().map(id => {
    const spec = JSON.parse(fs.readFileSync(path.join(bundled, id, 'plugin.json'), 'utf8'))
    return { id: 'builtin:' + id, name: spec.name, version: spec.version, platforms: Object.keys(spec.platforms),
      permissions: spec.permissions, iosUsageDescriptions: spec.platforms.ios?.usageDescriptions ?? [], methods: spec.methods }
  })
}

function checkName(name, invalid) {
  if (typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]{0,47}$/.test(name)) invalid('name 应为大写字母开头的插件名')
  if (reserved.has(name.toLowerCase())) invalid('保留插件名 ' + name)
}

export function createPlugin(root, name, existing) {
  checkName(name, fail)
  const lower = name.toLowerCase()
  if ([...builtinCatalog(), ...existing].some(item => item.name.toLowerCase() === lower)) fail('插件名已占用 ' + name)
  const parent = path.join(root, 'plugins')
  fs.mkdirSync(parent, { recursive: true })
  if (!fs.lstatSync(parent).isDirectory()) fail('plugins 应为项目内目录')
  const dest = path.join(parent, name)
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) fail('插件目录已存在 ' + name)
  const namespace = 'org.appshell.generated.p' + lower
  const render = text => text.replaceAll('com.example.echo', namespace)
    .replaceAll('com/example/echo', namespace.replaceAll('.', '/')).replaceAll('Echo', name)
  fs.mkdirSync(dest)
  try {
    for (const file of ['plugin.json', 'android/src/main/java/com/example/echo/EchoPlugin.java',
      'ios/EchoPlugin.swift', 'desktop/main.js']) {
      const target = path.join(dest, render(file))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, render(fs.readFileSync(path.join(scaffold, file), 'utf8')), { flag: 'wx' })
    }
    readPlugin(root, 'plugins/' + name, { permissions: [] })
  } catch (error) {
    fs.rmSync(dest, { recursive: true, force: true })
    throw error
  }
  return 'plugins/' + name
}

function readPlugin(root, dir, config) {
  const invalid = reason => fail(`plugins: ${dir}/plugin.json ${reason}`)
  const builtin = dir.startsWith('builtin:')
  if (builtin && !getBuiltinIds().includes(dir.slice('builtin:'.length))) invalid('未知内置插件')
  if (!dir || path.isAbsolute(dir) || dir.split(/[\\/]/).some(part => !part || part === '..')) {
    invalid('需要项目相对目录')
  }
  const base = builtin ? path.join(bundled, dir.slice('builtin:'.length)) : path.join(root, dir)
  if (!builtin) {
    let realRoot
    let realBase
    try {
      realRoot = fs.realpathSync(root)
      realBase = fs.realpathSync(base)
    } catch {
      invalid('缺少或无法读取 JSON')
    }
    if (!isInsidePath(realRoot, realBase)) invalid('插件目录不能指向项目目录之外')
    let realManifest
    try {
      realManifest = fs.realpathSync(path.join(base, 'plugin.json'))
    } catch {
      invalid('缺少或无法读取 JSON')
    }
    if (!isInsidePath(realBase, realManifest)) invalid('plugin.json 不能指向插件目录之外')
  }
  let spec
  try { spec = JSON.parse(fs.readFileSync(path.join(base, 'plugin.json'), 'utf8')) }
  catch { invalid('缺少或无法读取 JSON') }
  function fields(value, keys, label) {
    if (!isObject(value) || Object.keys(value).some(key => !keys.includes(key))) invalid(label + ' 字段不合法')
  }
  fields(spec, ['schemaVersion', 'bridgeVersion', 'name', 'version', 'minShellVersion', 'permissions', 'methods', 'platforms'], '插件')
  if (spec.schemaVersion !== 1 || spec.bridgeVersion !== BRIDGE_VERSION) invalid('schemaVersion / bridgeVersion 不兼容')
  checkName(spec.name, invalid)
  if (typeof spec.version !== 'string' || !semver.test(spec.version)) invalid('version 不是三段版本号')
  if ('minShellVersion' in spec && (typeof spec.minShellVersion !== 'string' ||
      !semver.test(spec.minShellVersion) || newer(spec.minShellVersion, shellVersion()))) invalid('minShellVersion 与当前外壳不兼容')
  if (!list(spec.permissions)) invalid('permissions 应为字符串数组')
  for (const permission of spec.permissions) if (!config.permissions.includes(permission)) invalid('请显式声明权限 ' + permission)
  if (!list(spec.methods) || !spec.methods.length || spec.methods.some(method => !/^[a-z][a-zA-Z0-9]*$/.test(method) ||
      method in Object.prototype || ['then', 'addListener', 'removeListener', 'removeAllListeners'].includes(method))) invalid('方法列表不合法')
  if (new Set(spec.methods).size !== spec.methods.length) invalid('方法重复')
  fields(spec.platforms, ['android', 'ios', 'desktop'], 'platforms')
  if (!Object.keys(spec.platforms).length) invalid('未声明平台')
  for (const [platform, options] of Object.entries(spec.platforms)) {
    const folder = path.join(base, platform)
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) invalid('缺少目录 ' + platform)
    if (platform === 'android') {
      fields(options, ['className', 'dependencies'], platform)
      if (typeof options.className !== 'string' || !/^[a-z]\w*(\.[a-z]\w*)+\.[A-Z]\w*$/.test(options.className)) invalid('android.className 不合法')
      if ('dependencies' in options && (!list(options.dependencies) ||
          options.dependencies.some(d => !/^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[0-9][A-Za-z0-9_.+-]*$/.test(d)))) invalid('android.dependencies 必须固定 Maven 版本')
      if (!fs.statSync(path.join(folder, 'src/main'), { throwIfNoEntry: false })?.isDirectory()) invalid('缺少 android/src/main')
    } else if (platform === 'ios') {
      fields(options, ['className', 'usageDescriptions', 'backgroundSession'], platform)
      if ('backgroundSession' in options && typeof options.backgroundSession !== 'boolean') invalid('ios.backgroundSession 需要布尔值')
      if ('usageDescriptions' in options && (!list(options.usageDescriptions) ||
          options.usageDescriptions.some(key => !/^NS[A-Za-z]+UsageDescription$/.test(key)))) invalid('ios.usageDescriptions 不合法')
      if (typeof options.className !== 'string' || !/^[A-Z]\w*$/.test(options.className)) invalid('ios.className 不合法')
      if (!fs.readdirSync(folder).some(file => file.endsWith('.swift'))) invalid('缺少 ios/*.swift')
    } else {
      fields(options, ['startup'], platform)
      if ('startup' in options && typeof options.startup !== 'boolean') invalid('desktop.startup 需要布尔值')
      if (options.startup && spec.methods.includes('onShellStart')) invalid('desktop.startup 不能向页面暴露 onShellStart')
      if (!fs.statSync(path.join(folder, 'main.js'), { throwIfNoEntry: false })?.isFile()) invalid('缺少 desktop/main.js')
    }
  }
  return { ...spec, dir, base }
}

export function loadPlugins(config, root) {
  if (!('plugins' in config)) return []
  if (!list(config.plugins)) fail('plugins 必须是插件目录数组')
  const names = new Set()
  const classes = { android: new Set(config.android?.extension?.plugins), ios: new Set(config.ios?.extension?.plugins) }
  return config.plugins.map(dir => {
    const spec = readPlugin(root, dir, config)
    if (names.has(spec.name.toLowerCase())) fail('重复的插件名 ' + spec.name)
    names.add(spec.name.toLowerCase())
    for (const platform of ['android', 'ios']) {
      const className = spec.platforms[platform]?.className
      if (!className) continue
      if (classes[platform].has(className)) fail('重复的插件类名 ' + className)
      classes[platform].add(className)
    }
    return spec
  })
}

export function pluginsFor(config, platform) {
  return (config.pluginSpecs ?? []).filter(spec => spec.platforms[platform])
}

export function runtimePlan(config, platform) {
  return {
    bridgeVersion: BRIDGE_VERSION, platform, capabilities: enabledGroups(config, platform),
    ...(config.diagnostics && ['android', 'ios', 'desktop'].includes(platform) ? { diagnostics: config.diagnostics } : {}),
    plugins: pluginsFor(config, platform).map(({ name, version, methods }) => ({ name, version, methods })),
  }
}

export function runtimeInfo(config, platform, env) {
  const meta = {
    android: [config.android?.applicationId, config.app.version, config.android?.versionCode],
    ios: [config.ios?.bundleId, config.ios?.version, config.ios?.buildNumber],
    desktop: [config.desktop?.appId, config.desktop?.version, 0],
  }
  if (!Object.hasOwn(meta, platform)) fail(`不支持的运行时平台：${platform}`)
  const [appId, version, build] = meta[platform]
  const { rootPages, nativeBackEvent } = config.navigation
  const appUpdate = env.appUpdate?.[platform]
  const settings = env.remoteConfig
  const remoteConfig = settings && { ...settings,
    url: typeof settings.url === 'string' ? settings.url : settings.url?.[platform] ?? null }
  return { ...runtimePlan(config, platform), permissions: config.permissions, ...(appUpdate && { appUpdate }),
    ...(config.capabilities.includes('backgroundJobs') && { backgroundJobs: env.backgroundJobs ?? {} }),
    ...(remoteConfig && { remoteConfig }),
    navigation: { rootPages, nativeBackEvent }, appId, name: config.app.name, version, build, environment: env.name }
}
