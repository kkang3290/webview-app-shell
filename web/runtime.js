import { appUpdate, bindAppUpdate, hasAppUpdate } from './app-update.js'
import { preferences } from './preferences.js'
import { auth, bindAccount } from './auth.js'
import { inbox } from './inbox.js'
import { sync } from './sync.js'
import { hasMethod, nativeCall, shellPlatform, harmonyShellInfo, ShellError, listenAll, invoke } from './bridge.js'
import { onApp, networkStatus } from './events.js'
import { onNetwork, waitUntilOnline } from './connectivity.js'
import { navigation, configureNavigation } from './navigation.js'
import { createKit, kitNames } from './kit.js'
import { createPayments } from './payments.js'
import { bindUploads, supportsUploads, uploads } from './uploads.js'
import { tasks } from './tasks.js'
import { channels } from './channels.js'
import { bindPermissions, createAccess, supportsAccess } from './access.js'
import { createPages, hasPages } from './pages.js'
import { createFiles } from './files.js'
import { storage, storageAvailable } from './storage.js'
import { bindSecureStorage } from './secure-storage.js'
import { http } from './http.js'
import { bindMonitor, monitor } from './monitor.js'
import { bindRemoteConfig, remoteConfig, supportsRemote } from './remote-config.js'

const descriptions = new WeakMap()

async function getInfo() {
  const w = globalThis.window
  const platform = shellPlatform()
  let host = harmonyShellInfo()
  if (!host && hasMethod('ShellRuntime', 'getInfo')) host = await nativeCall('ShellRuntime', 'getInfo', {}, { timeoutMs: 10000 })
  else if (!host && platform === 'desktop' && hasMethod('App', 'getInfo')) host = await nativeCall('App', 'getInfo')
  if (host?.bridgeVersion != null && host.bridgeVersion !== 1) {
    throw new ShellError('INCOMPATIBLE_BRIDGE', '不支持的原生桥版本')
  }
  const harmonyMethods = {
    App: ['getInfo', 'getInfoSync'],
    Permissions: ['check', 'request', 'openSettings'],
    WebRecording: ['setState', 'addListener'],
  }
  const registry = w?.appshell?.plugins
  const plugins = Array.from(host?.plugins ?? []).flatMap(item => {
    if (typeof item === 'string' && item) {
      const impl = registry && Object.hasOwn(registry, item) ? registry[item] : null
      const methods = impl ? Object.keys(impl).filter(k => typeof impl[k] === 'function') : (harmonyMethods[item] ?? [])
      return [Object.freeze({ name: item, version: String(host?.protocolVersion ?? 1), methods: Object.freeze(methods) })]
    }
    if (typeof item?.name === 'string' && Array.isArray(item.methods)) {
      return [Object.freeze({ name: item.name, version: item.version, methods: Object.freeze([...item.methods]) })]
    }
    return []
  })
  if (w) descriptions.set(w, new Map(plugins.map(plugin => [plugin.name, plugin])))
  configureNavigation(w, host?.navigation)
  bindAccount(w, host?.environment ?? null)
  bindUploads(w, host?.environment)
  bindPermissions(w, host?.permissions)
  bindSecureStorage(w, host?.environment)
  bindMonitor(w, host)
  const appId = host?.appId ?? host?.id ?? null
  const version = host?.version ?? host?.appVersion ?? null
  const target = host ? { ...host, platform, appId, version } : null
  bindAppUpdate(w, target)
  bindRemoteConfig(w, target)
  const info = {
    platform, bridgeVersion: host?.bridgeVersion ?? host?.protocolVersion ?? 0,
    appId, name: host?.name ?? host?.appName ?? null,
    version, build: host?.build ?? null,
    environment: host?.environment ?? null, capabilities: Object.freeze([...(host?.capabilities ?? [])]), plugins: Object.freeze(plugins),
  }
  if (Array.isArray(host?.permissions)) info.permissions = Object.freeze([...host.permissions])
  return info
}

async function deviceInfo() {
  const w = globalThis.window
  const native = hasMethod('ShellRuntime', 'getDevice') ? await nativeCall('ShellRuntime', 'getDevice') : {}
  return {
    os: native.os ?? w?.appshell?.os ?? w?.navigator?.platform ?? 'unknown',
    osVersion: native.osVersion ?? null, model: native.model ?? null,
    language: w?.navigator?.language ?? null, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    darkMode: w?.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
    width: w?.screen?.width ?? null, height: w?.screen?.height ?? null, pixelRatio: w?.devicePixelRatio ?? 1,
  }
}

// 键是公共 SDK 的命名空间，值是原生插件及其允许调用的方法。
const groups = {
  permissions: ['Permissions', 'check request openSettings'],
  hotUpdate: ['WebBundleUpdater', 'getInfo notifyReady pending install activate check history rollback'],
  ui: ['StatusBarTheme', 'setTheme'],
  appControl: ['AppControl', 'shareText shareImage saveImage exitApp'],
  recording: ['NativeRecorder', 'start pause resume stop getStatus readChunks ack listSessions discard listInputs setInput'],
  backgroundUpload: ['BackgroundUpload', 'enqueue get list cancel remove'],
  push: ['Push', 'register unregister getToken getLaunchNotification clearAll setBadge'],
  screenCapture: ['ScreenCapture', 'capabilities start stop state listSources snapshot select'],
  windows: ['Windows', 'self open close setVisible setBounds setIgnoreMouse setFocusable list post capturePage'],
  backgroundJobs: ['BackgroundJobs', 'schedule get list cancel remove'],
  system: ['SystemShell', 'setTray mainWindow setHideBehavior preventQuit openPrivacySettings'],
  wechatAuth: ['WechatAuth', 'isAvailable authorize'],
  wechatPay: ['WechatPay', 'isAvailable pay'],
  wechatShare: ['WechatShare', 'isAvailable shareMiniProgram'],
}
const routes = new Map()
const api = {}
for (const [group, [plugin, methods]] of Object.entries(groups)) {
  const entries = methods.split(' ').map(method => {
    routes.set(group + '.' + method, plugin)
    return [method, (data, control) => nativeCall(plugin, method, data, control)]
  })
  api[group] = Object.freeze(Object.fromEntries(entries))
}

function declared(path) {
  const [group, method, ...rest] = path.split('.')
  return !rest.length && descriptions.get(globalThis.window)?.get(group)?.methods.includes(method)
}

function resolve(path) {
  const [group, method] = path.split('.')
  const plugin = routes.get(path) ?? (declared(path) && group)
  if (plugin && hasMethod(plugin, method)) return { plugin, method }
}

const diagnostics = Object.freeze({
  markReady: (_, control) => nativeCall('ShellDiagnostics', 'markReady', {}, control),
  getReport: (_, control) => nativeCall('ShellDiagnostics', 'getReport', {}, control),
  clear: (_, control) => nativeCall('ShellDiagnostics', 'clear', {}, control),
  async exportReport(_, control) {
    const report = await diagnostics.getReport(undefined, control)
    return new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
  },
})

const kit = createKit(call)
const local = {
  channels, access: createAccess(kit.dialogs),
  pages: createPages(call, supports, declared),
  ...kit, payments: createPayments(kit, api.wechatPay), uploads, tasks,
  appUpdate, preferences, auth, inbox, sync, http, monitor, remoteConfig,
  diagnostics,
  app: Object.freeze({ getInfo, on: onApp }),
  device: Object.freeze({ getInfo: deviceInfo }),
  navigation,
  network: Object.freeze({ getStatus: networkStatus, on: onNetwork, waitUntilOnline }),
  storage,
  files: Object.freeze(createFiles(call, supports)),
}

function supports(path) {
  if (typeof path !== 'string') return false
  const [group, method, ...rest] = path.split('.')
  if (rest.length || !group) return false
  if (Object.hasOwn(local, group)) {
    if (method !== undefined && !Object.hasOwn(local[group], method)) return false
    if (Object.hasOwn(kitNames, group)) {
      const implemented = name => Boolean(resolve(kitNames[group] + '.' + name))
      return method === undefined ? Object.keys(local[group]).some(implemented) : implemented(method)
    }
    if (group === 'appUpdate') return hasAppUpdate(method)
    if (group === 'channels') return hasMethod('Windows', 'post') && hasMethod('Windows', 'addListener')
    if (group === 'access') return supportsAccess(method)
    if (group === 'pages') return method === 'register' ? Boolean(descriptions.get(globalThis.window)?.size) : hasPages(supports)
    if (group === 'uploads') return supportsUploads(method)
    if (group === 'tasks' && !globalThis.window?.document?.addEventListener && !hasMethod('ShellRuntime', 'addListener')) return false
    if (group === 'payments') {
      if (method === 'configureWechat') return supports('wechatPay.pay') && supports('wechatPay.isAvailable') && supports('dialogs.confirm')
      if (method === 'scan') return supports('scanner.scan')
      if (method === 'pay' || method === undefined) return supports('dialogs.confirm')
      return Boolean(globalThis.window)
    }
    if (group === 'remoteConfig') return supportsRemote(method)
    if (group === 'preferences' || group === 'monitor') return Boolean(globalThis.window?.addEventListener)
    if (group === 'navigation') return hasMethod('ShellRuntime', 'navigation')
    if (group === 'diagnostics') {
      if (method === undefined) return hasMethod('ShellDiagnostics', 'getReport')
      return hasMethod('ShellDiagnostics', method === 'exportReport' ? 'getReport' : method)
    }
    if (group === 'files') {
      const picker = typeof globalThis.window?.document?.createElement === 'function'
      if (method === undefined) return picker || supports('LocalFiles')
      if (method === 'pick') return picker
      if (method === 'download') return supports('LocalFiles.save') && typeof globalThis.window?.fetch === 'function'
      return supports('LocalFiles.' + method)
    }
    if (['storage', 'inbox', 'sync'].includes(group) && !storageAvailable()) return false
    if (group === 'auth' && !globalThis.window) return false
    if (group === 'http' && typeof globalThis.window?.fetch !== 'function') return false
    if (path === 'inbox.watchPush') return hasMethod('Push', 'addListener')
    return true
  }
  if (method !== undefined) return Boolean(resolve(path))
  const methods = Object.hasOwn(api, group) ? Object.keys(api[group])
    : descriptions.get(globalThis.window)?.get(group)?.methods
  return methods?.some(name => Boolean(resolve(group + '.' + name))) ?? false
}

// 这些方法自己管理超时与取消，避免外层重复计时。
const controlled = new Set([
  'http.request', 'channels.request', 'access.ensure', 'payments.pay', 'uploads.upload', 'uploads.resume', 'files.download',
])

async function call(path, data, control) {
  if (!supports(path) || !path.includes('.')) throw new ShellError('UNSUPPORTED', `${path} 不可用`)
  const target = resolve(path)
  if (target) return nativeCall(target.plugin, target.method, data, control)
  const [group, method] = path.split('.')
  if (Object.hasOwn(kitNames, group)) {
    if (group === 'secureStorage') {
      if (method === 'set') return local.secureStorage.set(data?.key, data?.value, control)
      return local.secureStorage[method](data?.key, control)
    }
    const argument = path === 'clipboard.writeText' ? data?.text : data
    return local[group][method](argument, control)
  }
  if (method === 'on') throw new ShellError('INVALID_ARGUMENT', '事件请使用 shell.on 订阅')
  if (group === 'appUpdate' || group === 'navigation' || controlled.has(path)) return local[group][method](data, control)
  if (path === 'remoteConfig.refresh') return remoteConfig.refresh(control)
  if (group === 'remoteConfig') return invoke(() => remoteConfig[method](data?.key), control)
  if (path === 'preferences.t') return preferences.t(data?.name, data?.params)
  if (path === 'files.preview') return local.files.preview(data?.name, control)
  if (path === 'network.waitUntilOnline') return waitUntilOnline(control ?? data)
  if (group === 'files' && ['read', 'remove', 'stat'].includes(method)) return invoke(() => local.files[method](data?.name), control)
  if (group === 'storage') return invoke(() => storage[method](data?.key, data?.value), control)
  return invoke(() => local[group][method](data), control)
}

async function ready({ required = [] } = {}) {
  const info = await getInfo()
  if (!Array.isArray(required) || required.some(key => typeof key !== 'string')) {
    throw new ShellError('INVALID_ARGUMENT', 'required 应为字符串数组')
  }
  const missing = required.filter(key => !supports(key))
  if (missing.length) throw new ShellError('MISSING_CAPABILITY', '缺少外壳能力 ' + missing.join(', '))
  return info
}

export const shell = Object.freeze({
  ...api, ...local, ready, supports, call,
  async on(group, event, listener) {
    if (Object.hasOwn(local, group) && Object.hasOwn(local[group], 'on')) return local[group].on(event, listener)
    const plugin = Object.hasOwn(groups, group) ? groups[group][0]
      : descriptions.get(globalThis.window)?.get(group)?.name
    if (!plugin) throw new ShellError('UNSUPPORTED', `${group} 不可用`)
    return listenAll(plugin, { [event]: listener })
  },
})
