export function shellPlatform(): 'ios' | 'android' | 'desktop' | 'harmony' | 'miniprogram' | 'web'

export interface HarmonyShellInfo {
  protocolVersion: 1
  platform: 'harmony'
  id: string
  name: string
  appVersion: string
  build: number
  siteOrigin: string
  environment: string
  plugins: readonly ('App' | 'Permissions' | 'WebRecording')[]
  permissions?: readonly ShellPermissionName[]
}
/** Synchronous, origin-validated host identity; undefined outside the trusted Harmony main frame. */
export function harmonyShellInfo(): HarmonyShellInfo | undefined
/** WebRecording manages Web capture leases, not native PCM recording. */
export function webRecordingAvailable(): boolean
export function setWebRecordingState(state: { active: boolean; finishing: boolean }): Promise<void>
export interface WebRecordingInterruption { reason: string }
export function onWebRecordingInterrupted(listener: (event: WebRecordingInterruption) => void): Promise<{ remove(): Promise<void> }>

export interface NativeRecorderChunk {
  seq: number
  sampleRate: number
  /** 峰值电平 0..1 */
  level: number
  /** 16 位单声道 PCM */
  pcm: Int16Array
}

export interface NativeRecorderState {
  state: 'recording' | 'paused' | 'interrupted' | 'idle'
  reason: string
  sessionId?: string
  lastSeq?: number
}

export interface NativeRecordingSummary {
  sessionId: string
  filePath: string
  durationMs: number
  lastSeq: number
  interruptions: number
}

export interface NativeRecordingSessionInfo {
  sessionId: string
  label: string
  state: string
  lastSeq: number
  sampleRate: number
  startedAt: string
  durationMs: number
  interruptions: number
  filePath: string
  active: boolean
}

export interface NativeRecordingController {
  readonly sessionId: string
  readonly deliveredSeq: number
  pause(): Promise<unknown>
  resume(): Promise<unknown>
  stop(): Promise<NativeRecordingSummary>
  setInput(inputId?: string): Promise<{ inputs: NativeInput[] }>
}

export interface NativeInput {
  id: string
  type: 'builtin' | 'bluetooth' | 'wired' | 'usb' | 'other'
  name: string
  active: boolean
}
export function listNativeInputs(): Promise<NativeInput[]>
export function onNativeInputsChanged(callback: (inputs: NativeInput[]) => void): Promise<Unsubscribe>

export function nativeRecorderAvailable(): boolean
export function startNativeRecording(options: {
  sampleRate: 8000 | 16000 | 24000 | 48000
  chunkMs: number
  label?: string
  /** listNativeInputs() 返回的 id；不传则用系统默认麦克风 */
  inputId?: string
  onChunk(chunk: NativeRecorderChunk): void | Promise<void>
  onState?(state: NativeRecorderState): void
}): Promise<NativeRecordingController>
export function listNativeRecordings(): Promise<NativeRecordingSessionInfo[]>
export function recoverNativeRecording(sessionId: string, onChunk: (chunk: NativeRecorderChunk) => void | Promise<void>): Promise<number>
export function discardNativeRecording(sessionId: string): Promise<void>

export type ShellPermissionName = 'microphone' | 'camera' | 'notifications' | 'photos' | 'location'
export type ShellPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported'
export function shellPermissions(): {
  check(names: ShellPermissionName[]): Promise<Partial<Record<ShellPermissionName, ShellPermissionState>>>
  request(names: ShellPermissionName[]): Promise<Partial<Record<ShellPermissionName, ShellPermissionState>>>
  openSettings(): Promise<void>
} | undefined

export interface BackgroundUploadRecord {
  id: string
  method: 'PUT' | 'POST'
  label: string
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  sent: number
  total: number
  attempts: number
  status?: number
  error?: string
  responseHeaders: Record<string, string>
  createdAt: string
  finishedAt?: string
}
export function backgroundUploadAvailable(): boolean
export function enqueueBackgroundUpload(options: {
  id?: string
  url: string
  method: 'PUT' | 'POST'
  /** 必须包含 Content-Type */
  headers: Record<string, string>
  file: { path: string } | { data: string }
  label?: string
}): Promise<BackgroundUploadRecord>
export function listBackgroundUploads(): Promise<BackgroundUploadRecord[]>
export function cancelBackgroundUpload(id: string): Promise<BackgroundUploadRecord>
export function removeBackgroundUpload(id: string): Promise<void>
export function onBackgroundUpload(handlers: {
  onProgress?(event: { id: string; sent: number; total: number }): void
  onState?(record: BackgroundUploadRecord): void
}): Promise<Unsubscribe>
export function waitForBackgroundUpload(id: string, options?: { pollMs?: number }): Promise<BackgroundUploadRecord>

export interface PushToken { provider: 'jpush' | 'getui' | 'apns'; token: string; environment?: 'development' | 'production' }
export interface PushNotification { id: string; openId?: string; title: string; body: string; data: Record<string, unknown> }
export function pushAvailable(): boolean
export function registerPush(): Promise<PushToken>
export function getPushToken(): Promise<Partial<PushToken>>
export function unregisterPush(): Promise<void>
export function takeLaunchNotification(): Promise<PushNotification | null>
export function clearNotifications(): Promise<void>
export function setBadge(count: number): Promise<void>
export function onPush(handlers: {
  onToken?(token: PushToken): void
  onReceived?(notification: PushNotification): void
  onOpened?(notification: PushNotification): void
  /** Android 透传消息（极光 / 个推，不弹通知） */
  onMessage?(message: PushNotification): void
}): Promise<Unsubscribe>

export type ScreenCaptureState = 'requesting' | 'sharing' | 'stopped' | 'failed' | 'denied'
export interface ScreenCaptureCapabilities {
  platform: 'ios' | 'android' | 'desktop'
  screens: boolean
  windows: boolean
  /** 原生推流协议；空数组 = 由页面自己采集（桌面） */
  stream: 'rtmps'[]
  replay: boolean
  /** 桌面 macOS 屏幕录制授权：granted / denied / not-determined / restricted */
  permission?: string
}
export interface ScreenCaptureStart {
  stream: { url: string }
  lease: { renewUrl: string; publisherId: string; token: string; expiresAt: string }
  replay?: { uploadUrl: string; serverNow: string }
}
export interface ScreenSource {
  id: string
  kind: 'screen' | 'window'
  name: string
  displayId?: string
  bounds?: { x: number; y: number; width: number; height: number }
  scaleFactor?: number
  primary?: boolean
  thumbnail?: string
  icon?: string
}
export function screenCaptureAvailable(): boolean
export function screenCaptureCapabilities(): Promise<ScreenCaptureCapabilities | null>
export function startScreenCapture(options: ScreenCaptureStart): Promise<{ state: ScreenCaptureState }>
export function stopScreenCapture(): Promise<{ state: ScreenCaptureState }>
export function screenCaptureState(): Promise<{ state: ScreenCaptureState }>
export function onScreenCaptureState(callback: (state: ScreenCaptureState) => void): Promise<Unsubscribe>
export function listScreenSources(options?: { types?: ('screen' | 'window')[]; thumbnailWidth?: number; icons?: boolean; includeOwnWindows?: boolean }): Promise<ScreenSource[]>
export function snapshotScreenSource(sourceId: string, options?: { maxWidth?: number; quality?: number }): Promise<{ image: string; width: number; height: number }>
export function captureScreenSource(sourceId: string, constraints?: DisplayMediaStreamOptions): Promise<MediaStream>

export class ShellError extends Error {
  constructor(code: string, message: string, cause?: unknown)
  readonly code: string
  readonly status?: number
}

export interface CallOptions {
  /** 0 表示一直等候。超时或取消不会停止已经启动的原生任务。 */
  timeoutMs?: number
  signal?: AbortSignal
}
export interface PluginDescriptor {
  readonly name: string
  readonly version: string
  readonly methods: readonly string[]
}
export interface ShellInfo {
  platform: ReturnType<typeof shellPlatform>
  bridgeVersion: number
  appId: string | null
  name: string | null
  version: string | null
  build: number | null
  environment: string | null
  capabilities: readonly string[]
  plugins: readonly PluginDescriptor[]
  permissions?: readonly ShellPermissionName[]
}
export interface DeviceInfo {
  os: string
  osVersion: string | null
  model: string | null
  language: string | null
  timeZone: string
  darkMode: boolean
  width: number | null
  height: number | null
  pixelRatio: number
}
export interface NetworkStatus { connected: boolean | null; type: string }
export type LaunchContext =
  | { source: 'deeplink' | 'shortcut'; url: string }
  | { source: 'notification'; notification: PushNotification }
export type Unsubscribe = () => Promise<void>
type Action<T, R = void> = (data: T, control?: CallOptions) => Promise<R>
type Query<R = void> = (data?: undefined, control?: CallOptions) => Promise<R>
type PermissionMap = Partial<Record<ShellPermissionName, ShellPermissionState>>
type WindowBounds = { width: number; height: number; x?: number; y?: number; anchor?: 'bottom-right' | 'top-right' | 'center' }
export interface WindowSpec {
  id: string
  route: string
  kind: 'floating' | 'panel' | 'overlay'
  bounds?: WindowBounds
  alwaysOnTop?: boolean
  rememberBounds?: boolean
  excludeFromCapture?: boolean
  focusable?: boolean
  displayId?: string
  transparent?: boolean
}
export interface DiagnosticReport {
  schemaVersion: 1
  app: Pick<ShellInfo, 'appId' | 'platform' | 'version' | 'build' | 'environment'>
  startupTimeoutMs: number
  readiness: 'auto' | 'manual'
  events: Array<{
    /** Unix 毫秒时间戳及本次导航耗时 */
    at: number
    elapsedMs: number
    event: 'navigation' | 'loaded' | 'ready' | 'content' | 'blank' | 'timeout' | 'inconclusive'
      | 'unresponsive' | 'load_failed' | 'renderer_gone' | 'retry' | 'wait'
      | 'renderer_crash' | 'native_crash' | 'native_hang'
  }>
}
export interface UpdateHistory {
  active: string
  baked: string
  confirmed: boolean
  pending: string | null
  history: string[]
  blocked: string[]
}
export type UpdateStatus = 'no-baseline' | 'up-to-date' | 'known-bad' | 'already-installed' | 'bad-url'
  | 'no-checksum' | 'checksum-mismatch' | 'rejected' | 'installed' | 'incompatible' | 'deferred'
export interface ShellPosition {
  latitude: number
  longitude: number
  /** 水平精度，米 */
  accuracy: number
  /** Unix 毫秒时间戳 */
  timestamp: number
}
export interface DownloadTask {
  id: string
  name: string
  received: number
  total: number | null
  state: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  error: string | null
}
export interface AppPreferences {
  theme: 'system' | 'light' | 'dark'
  locale: string
  resolvedTheme: 'light' | 'dark'
  resolvedLocale: string
}
type MaybeAsync<T> = T | Promise<T>
export interface AccountProfile {
  id: string
  displayName?: string
  scopes?: readonly string[]
  /** Unix 毫秒时间戳 */
  expiresAt?: number | null
}
export type ShellUser = Readonly<Required<AccountProfile>>
export interface AuthProvider {
  signIn(context: { signal: AbortSignal; method?: string }): MaybeAsync<AccountProfile>
  restore?(context: { signal: AbortSignal }): MaybeAsync<AccountProfile | null>
  refresh?(context: { signal: AbortSignal; user: ShellUser }): MaybeAsync<AccountProfile | null>
  signOut?(context: { user?: ShellUser }): MaybeAsync<void>
}
export interface InboxMessage {
  id: string
  title: string
  body: string
  createdAt: number
  readAt: number | null
}
export type SyncData = null | boolean | number | string | SyncData[] | { [key: string]: SyncData }
export interface SyncSnapshot {
  cursor: string | null
  items: Array<{ id: string; value: SyncData }>
}
export interface SyncDelta {
  cursor: string
  changes: Array<{ id: string; value: SyncData; deleted?: never } | { id: string; deleted: true; value?: never }>
}
export interface SyncItem {
  id: string
  kind: string
  payload: SyncData
  createdAt: number
  state: 'pending' | 'retry' | 'conflict'
  attempts: number
}
export type HttpOptions = {
  path: string
  query?: Record<string, string | number | boolean>
  headers?: Record<string, string>
} & (
  | { method?: 'GET'; retries?: 0 | 1 | 2; body?: never }
  | { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: SyncData; retries?: 0 }
)
export interface ConfigSnapshot {
  source: 'defaults' | 'cache' | 'remote'
  revision: number
  values: Readonly<Record<string, string | number | boolean>>
}
export interface MonitorReport {
  schemaVersion: 1
  active: boolean
  events: Array<{
    event: 'js_error' | 'rejection' | 'dom_ready' | 'load' | 'first_contentful_paint'
      | 'largest_contentful_paint' | 'long_task' | 'http_ok' | 'http_error'
    at: number
    durationMs: number
  }>
  nativeEvents: DiagnosticReport['events']
  summary: {
    requests: number; requestFailures: number; requestP95Ms: number | null; pageErrors: number
    nativeCrashes: number; rendererCrashes: number; hangs: number
  }
}
export interface DialogOptions { title: string; message?: string; ok?: string }
export interface PaymentIdentity { readonly id: string; readonly currency: 'CNY'; readonly amountMinor: number }
export interface PaymentOrder extends PaymentIdentity { readonly merchant: string; readonly expiresAt: number }
export interface PaymentResult extends PaymentIdentity { status: 'paid' | 'pending' | 'failed' | 'cancelled' }
export interface PaymentAdapter {
  resolve(options: { code: string }): PaymentOrder | Promise<PaymentOrder>
  authorize(options: { order: PaymentOrder }): unknown
  query(options: { id: string }): PaymentResult | Promise<PaymentResult>
}
export interface WechatPaymentAdapter extends Omit<PaymentAdapter, 'authorize'> {
  prepay(options: { id: string; signal: AbortSignal }): MaybeAsync<PaymentIdentity & {
    request: {
      appid: string; partnerid: string; prepayid: string; noncestr: string
      package: 'Sign=WXPay'; timestamp: string; sign: string
    }
  }>
}
export interface UploadProgress {
  id: string
  offset: number
  size: number
  state: 'uploading' | 'paused' | 'complete'
}
export interface UploadOptions {
  id: string
  url: string
  file: Blob
  onProgress?(progress: UploadProgress): void
}
export interface ForegroundTask {
  id: string
  intervalMs: number
  onlineOnly: boolean
  state: 'paused' | 'running' | 'waiting' | 'failed'
}
export interface AccessSnapshot {
  states: PermissionMap
  undeclared: ShellPermissionName[]
  denied: ShellPermissionName[]
  unsupported: ShellPermissionName[]
  prompt: ShellPermissionName[]
  granted: boolean
}
export interface BackgroundJob {
  id: string
  source: string | null
  state: 'scheduled' | 'completed' | 'failed' | 'cancelled'
  dueAt: number
  data: Record<string, unknown> | null
}
export interface Shell {
  access: {
    snapshot(options?: { names?: ShellPermissionName[] }): Promise<AccessSnapshot>
    ensure: Action<{ names: ShellPermissionName[]; rationale?: string }, AccessSnapshot>
    watch(options: { names?: ShellPermissionName[]; listener: (state: AccessSnapshot) => void }): Promise<Unsubscribe>
  }
  channels: {
    request<R = unknown>(options: { to: string; topic: string; data?: unknown }, control?: CallOptions): Promise<R>
    handle<T = unknown, R = unknown>(options: {
      topic: string; handler: (request: { from: string; data: T }) => R | Promise<R>
    }): Promise<Unsubscribe>
  }
  pages: {
    register(options: { name: string; target: string }): () => void
    open(options: { name: 'details'; params: {
      title: string; rows: Array<{ title: string; detail?: string }>; cancel?: string
    } }): Promise<{ index: number | null }>
    open<R = unknown>(options: { name: string; params?: Record<string, unknown> }): Promise<R>
  }
  backgroundJobs: {
    schedule: Action<{ id: string; delayMs: number; source?: string }, BackgroundJob>
    list: Query<{ jobs: BackgroundJob[] }>
    get: Action<{ id: string }, BackgroundJob>
    cancel: Action<{ id: string }, BackgroundJob>
    remove: Action<{ id: string }>
  }
  dialogs: {
    alert: Action<DialogOptions, { confirmed: boolean }>
    confirm: Action<DialogOptions & { cancel?: string }, { confirmed: boolean }>
    choose: Action<{ title: string; message?: string; choices: string[]; cancel?: string }, { index: number | null }>
  }
  payments: {
    configure(adapter: PaymentAdapter): void
    configureWechat(adapter: WechatPaymentAdapter): void
    prepare(options: { code: string }): Promise<PaymentOrder>
    scan(): Promise<PaymentOrder>
    pay: Action<{ id: string }, PaymentResult>
    query(order: PaymentIdentity): Promise<PaymentResult>
  }
  uploads: {
    upload: Action<UploadOptions, UploadProgress>
    resume: Action<UploadOptions, UploadProgress>
    pause(options: { id: string }): Promise<boolean>
    get(options: { id: string }): Promise<UploadProgress | null>
    list(): Promise<UploadProgress[]>
    remove(options: { id: string }): Promise<void>
  }
  tasks: {
    schedule(options: {
      id: string; intervalMs: number; onlineOnly?: boolean; immediate?: boolean
      run(context: { id: string; reason: 'start' | 'resume' | 'reconnect' | 'interval'; signal: AbortSignal }): void | Promise<void>
    }): Promise<void>
    list(): Promise<ForegroundTask[]>
    cancel(options: { id: string }): Promise<boolean>
  }
  secureStorage: {
    isAvailable: Query<{ available: boolean }>
    get(key: string, control?: CallOptions): Promise<string | null>
    set(key: string, value: string, control?: CallOptions): Promise<void>
    remove(key: string, control?: CallOptions): Promise<void>
  }
  http: {
    configure(options: { baseUrl: string }): Promise<void>
    request<T = unknown>(options: HttpOptions, control?: CallOptions): Promise<{ status: number; data: T }>
  }
  remoteConfig: {
    snapshot(): Promise<ConfigSnapshot>
    get(key: string): Promise<string | number | boolean>
    enabled(key: string): Promise<boolean>
    refresh(control?: CallOptions): Promise<ConfigSnapshot>
    on(event: 'change', listener: (snapshot: ConfigSnapshot) => void): Promise<Unsubscribe>
  }
  monitor: {
    start(): Promise<void>
    stop(): Promise<void>
    getReport(): Promise<MonitorReport>
    exportReport(): Promise<Blob>
    clear(): Promise<void>
  }
  auth: {
    configure(provider: AuthProvider): Promise<ShellUser | null>
    signIn(options?: { method?: string }): Promise<ShellUser>
    current(): Promise<ShellUser | null>
    refresh(): Promise<ShellUser | null>
    require(options?: { scopes?: readonly string[] }): Promise<ShellUser>
    signOut(): Promise<void>
    on(event: 'change', listener: (user: ShellUser | null) => void): Promise<Unsubscribe>
  }
  inbox: {
    list(options?: { unreadOnly?: boolean }): Promise<InboxMessage[]>
    add(message: { id: string; title: string; body?: string; createdAt?: number }): Promise<void>
    receive(input: { notification: PushNotification; opened?: boolean }): Promise<boolean>
    watchPush(): Promise<Unsubscribe>
    markRead(input: { id: string }): Promise<void>
    markAllRead(): Promise<void>
    remove(input: { id: string }): Promise<void>
    clear(): Promise<void>
    on(event: 'change', listener: (summary: { unread: number; total: number }) => void): Promise<Unsubscribe>
  }
  sync: {
    start(options: {
      auto?: boolean
      send(item: SyncItem, context: { user: ShellUser; signal: AbortSignal }): MaybeAsync<{ status: 'accepted' | 'retry' | 'conflict' }>
      pull?(context: { user: ShellUser; signal: AbortSignal; cursor: string | null }): MaybeAsync<SyncDelta>
    }): Promise<void>
    stop(): Promise<void>
    enqueue(item: Pick<SyncItem, 'id' | 'kind' | 'payload'>): Promise<SyncItem>
    list(): Promise<SyncItem[]>
    snapshot(): Promise<SyncSnapshot>
    flush(): Promise<{ status: 'idle' | 'offline' | 'retry' | 'conflict' }>
    resolve(input: { id: string; action: 'retry' | 'discard' }): Promise<void>
    on(event: 'change', listener: (summary: { pending: number; blocked: boolean }) => void): Promise<Unsubscribe>
    on(event: 'snapshot', listener: (snapshot: SyncSnapshot) => void): Promise<Unsubscribe>
  }
  preferences: {
    configure(options: {
      messages: Record<string, Record<string, string>>
      fallback: string
      colors?: { light?: string; dark?: string }
    }): Promise<AppPreferences>
    get(): Promise<AppPreferences>
    set(options: { theme?: AppPreferences['theme']; locale?: string }): Promise<AppPreferences>
    t(name: string, params?: Record<string, string | number> | null): string
    on(event: 'change', listener: (value: AppPreferences) => void): Promise<Unsubscribe>
  }
  appUpdate: {
    check: Query<{ status: 'current' | 'optional' | 'required'; version: string; currentVersion: string; minimumVersion: string; notes: string }>
    open: Query<{ opened: true }>
  }
  downloads: {
    enqueue: Action<{ url: string; name: string }, DownloadTask>
    list: Query<DownloadTask[]>
    get: Action<{ id: string }, DownloadTask>
    pause: Action<{ id: string }, DownloadTask>
    resume: Action<{ id: string }, DownloadTask>
    cancel: Action<{ id: string }, DownloadTask>
    remove: Action<{ id: string }>
  }
  browser: { open: Action<{ url: string }, { presented: true }> }
  navigation: {
    getState: Query<{ canGoBack: boolean; canGoForward: boolean }>
    back: Query<{ performed: boolean }>
    forward: Query<{ performed: boolean }>
    reload: Query<{ performed: boolean }>
    push: Action<{ path: string }>
    replace: Action<{ path: string }>
    on(event: 'back', listener: (event: Event) => void): Promise<Unsubscribe>
  }
  camera: { takePhoto: Query<Blob> }
  photos: { pick: Query<Blob> }
  scanner: { scan: Query<{ text: string; format: string }> }
  location: {
    getCurrentPosition(options?: { timeoutMs?: number; enableHighAccuracy?: boolean }, control?: CallOptions): Promise<ShellPosition>
  }
  clipboard: { readText: Query<string>; writeText: Action<string> }
  biometrics: {
    isAvailable: Query<{ available: boolean }>
    authenticate: Action<{ reason: string }, { verified: true }>
  }
  share: {
    open: Action<{ title?: string; text?: string; url?: string; image?: Blob }, { presented: true }>
  }
  diagnostics: {
    markReady: Query
    getReport: Query<DiagnosticReport>
    exportReport: Query<Blob>
    clear: Query
  }
  ready(options?: { required?: readonly string[] }): Promise<ShellInfo>
  supports(path: string): boolean
  call<T = unknown>(path: string, data?: unknown, control?: CallOptions): Promise<T>
  on<T = unknown>(group: string, event: string, listener: (data: T) => void): Promise<Unsubscribe>
  app: {
    getInfo(): Promise<ShellInfo>
    on(event: 'pause' | 'resume', listener: () => void): Promise<Unsubscribe>
    on(event: 'launch', listener: (event: LaunchContext) => void): Promise<Unsubscribe>
  }
  device: { getInfo(): Promise<DeviceInfo> }
  network: {
    getStatus(): Promise<NetworkStatus>
    waitUntilOnline(control?: CallOptions): Promise<NetworkStatus>
    on(event: 'change' | 'reconnect', listener: (status: NetworkStatus) => void): Promise<Unsubscribe>
  }
  files: {
    pick(options?: { accept?: string; multiple?: boolean; signal?: AbortSignal }): Promise<File[]>
    save(options: { name: string; data: string | Blob }): Promise<{ path: string }>
    download(options: { url: string; name: string; onProgress?: (progress: { received: number; total: number | null }) => void },
      control?: CallOptions): Promise<{ path: string; size: number }>
    preview(name: string, control?: CallOptions): Promise<{ presented: true }>
    stat(name: string): Promise<{ name: string; size: number; modifiedAt: number }>
    rename(options: { name: string; to: string }): Promise<{ path: string }>
    read(name: string): Promise<Blob>
    list(): Promise<string[]>
    remove(name: string): Promise<void>
  }
  storage: {
    get<T = unknown>(key: string): Promise<T | null>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
    clear(): Promise<void>
    keys(): Promise<string[]>
  }
  permissions: {
    check: Action<{ names: ShellPermissionName[] }, PermissionMap>
    request: Action<{ names: ShellPermissionName[] }, PermissionMap>
    openSettings(options?: { name?: ShellPermissionName }, control?: CallOptions): Promise<void>
  }
  ui: { setTheme: Action<{ color: string; darkIcons: boolean }> }
  appControl: {
    shareText: Action<{ text: string; title?: string }, { cancelled: boolean }>
    shareImage: Action<{ data: string; filename?: string; title?: string }, { cancelled: boolean }>
    saveImage: Action<{ data: string; filename?: string }, { uri: string }>
    exitApp: Query
  }
  hotUpdate: {
    getInfo: Query<{ shellVersion: string; bundleVersion?: string | null; webVersion?: string; bakedVersion?: string; apply: 'prompt' | 'next-launch' }>
    notifyReady: Query
    check: Query<{ status: UpdateStatus }>
    history: Query<UpdateHistory>
    rollback(data?: { version?: string }, control?: CallOptions): Promise<{ version: string }>
    pending: Query<{ pending: { version: string } | null }>
    install: Action<{ version: string; url: string; sha256: string }, { path: string }>
    activate(data?: { version: string; path?: string }, control?: CallOptions): Promise<unknown>
  }
  push: {
    register: Query<PushToken>
    getToken: Query<Partial<PushToken>>
    unregister: Query
    getLaunchNotification: Query<{ notification?: PushNotification | null }>
    clearAll: Query
    setBadge: Action<{ count: number }>
  }
  backgroundUpload: {
    enqueue: Action<Parameters<typeof enqueueBackgroundUpload>[0], BackgroundUploadRecord>
    get: Action<{ id: string }, BackgroundUploadRecord>
    list: Query<{ uploads: BackgroundUploadRecord[] }>
    cancel: Action<{ id: string }, BackgroundUploadRecord>
    remove: Action<{ id: string }>
  }
  screenCapture: {
    capabilities: Query<ScreenCaptureCapabilities>
    start: Action<ScreenCaptureStart, { state: ScreenCaptureState }>
    state: Query<{ state: ScreenCaptureState }>
    stop: Query<{ state: ScreenCaptureState }>
    listSources(options?: Parameters<typeof listScreenSources>[0], control?: CallOptions): Promise<{ sources: ScreenSource[] }>
    snapshot: Action<{ sourceId: string; maxWidth?: number; quality?: number }, Awaited<ReturnType<typeof snapshotScreenSource>>>
    select: Action<{ sourceId: string }>
  }
  recording: {
    start: Action<{ sampleRate: number; chunkMs: number; label?: string; inputId?: string }, { sessionId: string }>
    pause: Query<unknown>
    resume: Query<unknown>
    stop: Query<NativeRecordingSummary>
    getStatus: Query<NativeRecorderState>
    readChunks: Action<{ sessionId: string; afterSeq: number; limit: number }, {
      chunks: { seq: number; sampleRate: number; level: number; data: string }[]; hasMore: boolean
    }>
    ack: Action<{ sessionId: string; uptoSeq: number }, unknown>
    discard: Action<{ sessionId: string }>
    listSessions: Query<{ sessions: NativeRecordingSessionInfo[] }>
    listInputs: Query<{ inputs: NativeInput[] }>
    setInput: Action<{ inputId?: string }, { inputs: NativeInput[] }>
  }
  windows: {
    self: Query<{ id: string }>
    open: Action<WindowSpec, { id: string }>
    close: Action<{ id: string }>
    setVisible: Action<{ id: string; visible: boolean }>
    setBounds: Action<{ id: string; bounds: WindowBounds }>
    setIgnoreMouse: Action<{ id: string; ignore: boolean; forward?: boolean }>
    setFocusable: Action<{ id: string; focusable: boolean; focus?: boolean }>
    list: Query<{ windows: { id: string; visible: boolean; bounds: WindowBounds }[] }>
    post: Action<{ to: string; message: unknown }>
    capturePage: Action<{ id: string; rect?: WindowBounds }, { png: string }>
  }
  system: {
    setTray: Action<{ visible: boolean; tooltip?: string; items: { id: string; label: string; enabled?: boolean }[] }>
    mainWindow: Action<{ action: 'show' | 'hide' | 'minimize' | 'restore' | 'focus' }>
    setHideBehavior: Action<{ intercept: boolean }>
    preventQuit: Action<{ reason: string | null }>
    openPrivacySettings: Action<{ pane: 'microphone' | 'screen' | 'systemAudio' | 'notifications' }>
  }
  wechatAuth: { isAvailable: Query<{ available: boolean }>; authorize: Action<Record<string, unknown>, unknown> }
  wechatPay: { isAvailable: Query<{ available: boolean }>; pay: Action<Record<string, unknown>, unknown> }
  wechatShare: { isAvailable: Query<{ available: boolean }>; shareMiniProgram: Action<Record<string, unknown>, unknown> }
}
export const shell: Shell
