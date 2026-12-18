import { hasMethod, shellPlatform, listenAll, ShellError, nativeCall } from './bridge.js'

function decodePcm(base64) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1)
}

/** 当前壳是否提供原生录音（iOS 与 Android 都有；浏览器里为 false，业务退回 getUserMedia）。 */
export function nativeRecorderAvailable() {
  if (shellPlatform() === 'harmony') return false
  return hasMethod('NativeRecorder', 'start') && hasMethod('NativeRecorder', 'readChunks')
}

/**
 * 开始原生录音，按序、不重不漏地把 PCM 段交给 onChunk。
 *
 * 原生先落盘再推事件；JS 被挂起（后台、锁屏）时事件会丢，这里在发现序号跳号或页面回到前台时
 * 用 readChunks 补拉，并在交付后 ack，原生才删除对应的段。onChunk 抛错时不 ack，下次补拉会重发。
 *
 * @param {object} options
 * @param {8000|16000|24000|48000} options.sampleRate
 * @param {number} options.chunkMs 200..5000
 * @param {string} [options.label]
 * @param {(chunk: {seq: number, sampleRate: number, level: number, pcm: Int16Array}) => void | Promise<void>} options.onChunk
 * @param {(state: {state: string, reason: string}) => void} [options.onState]
 */
export async function startNativeRecording({ sampleRate, chunkMs, label = '', inputId, onChunk, onState } = {}) {
  if (!nativeRecorderAvailable()) throw new ShellError('UNSUPPORTED', 'NativeRecorder 不可用')
  if (typeof onChunk !== 'function') throw new ShellError('INVALID_ARGUMENT', 'onChunk 必填')
  if (onState !== undefined && typeof onState !== 'function') throw new ShellError('INVALID_ARGUMENT', 'onState 必须为函数')
  const notifyState = state => {
    try { onState?.(state) } catch (error) { console.error('[appshell] 原生录音状态回调失败', error) }
  }
  let sessionId = null
  let delivered = 0
  let acked = 0
  let tail = Promise.resolve()
  const early = []
  const earlyStates = []

  // 所有交付串行执行：事件与补拉交错到达时，不会乱序或重复。
  const serial = task => {
    tail = tail.then(task).catch(error => {
      console.error('[appshell] 原生录音交付失败，稍后补拉重试', error)
    })
    return tail
  }

  const deliver = async chunk => {
    if (chunk.seq !== delivered + 1) return false
    await onChunk({ seq: chunk.seq, sampleRate: chunk.sampleRate, level: chunk.level, pcm: decodePcm(chunk.data) })
    delivered = chunk.seq
    if (delivered - acked >= 10) {
      await nativeCall('NativeRecorder', 'ack', { sessionId, uptoSeq: delivered })
      acked = delivered
    }
    return true
  }

  const drain = async () => {
    if (!sessionId) return
    for (;;) {
      const page = await nativeCall('NativeRecorder', 'readChunks', { sessionId, afterSeq: delivered, limit: 30 })
      for (const chunk of page.chunks) {
        if (chunk.seq <= delivered) continue
        if (!(await deliver(chunk))) return
      }
      if (!page.hasMore || page.chunks.length === 0) return
    }
  }

  const onEvent = chunk => serial(async () => {
    if (chunk.seq <= delivered) return
    if (!(await deliver(chunk))) await drain()
  })

  // start 返回之前也可能收到事件。注册中途失败时，listenAll 释放之前的订阅。
  const unsubscribe = await listenAll('NativeRecorder', {
    chunk(chunk) {
      if (!sessionId) early.push(chunk)
      else if (chunk.sessionId === sessionId) void onEvent(chunk)
    },
    state: onState && (state => {
      if (!sessionId) earlyStates.push(state)
      else if (!state.sessionId || state.sessionId === sessionId) notifyState(state)
    }),
  })
  const doc = globalThis.window?.document
  const onVisible = () => {
    if (doc.visibilityState === 'visible') void serial(drain)
  }
  doc?.addEventListener('visibilitychange', onVisible)
  const cleanup = async () => {
    doc?.removeEventListener('visibilitychange', onVisible)
    await unsubscribe()
  }

  let started
  try {
    started = await nativeCall('NativeRecorder', 'start', { sampleRate, chunkMs, label, inputId })
  } catch (error) {
    await cleanup()
    throw error
  }
  sessionId = started.sessionId
  for (const chunk of early.splice(0)) if (chunk.sessionId === sessionId) void onEvent(chunk)
  for (const state of earlyStates.splice(0)) if (!state.sessionId || state.sessionId === sessionId) notifyState(state)

  return {
    sessionId,
    get deliveredSeq() { return delivered },
    pause: () => nativeCall('NativeRecorder', 'pause'),
    resume: () => nativeCall('NativeRecorder', 'resume'),
    /** 录音中切换麦克风（例如连上蓝牙耳机后）；传 undefined 交还系统默认。 */
    setInput: inputId => nativeCall('NativeRecorder', 'setInput', { inputId }),
    /** 停止并补齐全部段，返回 { sessionId, filePath, durationMs, lastSeq, interruptions }。 */
    async stop() {
      try {
        const summary = await nativeCall('NativeRecorder', 'stop')
        await serial(drain)
        await tail
        if (delivered !== summary.lastSeq) {
          throw new ShellError('INCOMPLETE', `原生录音未交付完整：${delivered}/${summary.lastSeq}，段保留在原生侧可稍后恢复`)
        }
        await nativeCall('NativeRecorder', 'ack', { sessionId, uptoSeq: delivered })
        return summary
      } finally {
        await cleanup()
      }
    },
  }
}

/** 列出原生侧保留的录音会话（含 App 被杀前未交付完的），用于启动时恢复或清理。 */
export async function listNativeRecordings() {
  if (!nativeRecorderAvailable()) return []
  return (await nativeCall('NativeRecorder', 'listSessions')).sessions
}

/** 读出一个已停止会话里尚未 ack 的段（恢复用），按序回调后 ack。 */
export async function recoverNativeRecording(sessionId, onChunk) {
  if (typeof onChunk !== 'function') throw new ShellError('INVALID_ARGUMENT', 'onChunk 必填')
  let after = 0
  let acked = 0
  try {
    for (;;) {
      const page = await nativeCall('NativeRecorder', 'readChunks', { sessionId, afterSeq: after, limit: 30 })
      const chunks = Array.isArray(page?.chunks) ? page.chunks : []
      for (const chunk of chunks) {
        if (chunk.seq <= after) continue
        await onChunk({ seq: chunk.seq, sampleRate: chunk.sampleRate, level: chunk.level, pcm: decodePcm(chunk.data) })
        after = chunk.seq
      }
      if (after > acked) {
        await nativeCall('NativeRecorder', 'ack', { sessionId, uptoSeq: after })
        acked = after
      }
      if (!page?.hasMore || chunks.length === 0) return after
    }
  } finally {
    if (after > acked) {
      await nativeCall('NativeRecorder', 'ack', { sessionId, uptoSeq: after }).catch(() => {})
    }
  }
}

export function discardNativeRecording(sessionId) {
  return nativeCall('NativeRecorder', 'discard', { sessionId })
}
// ─── 麦克风输入（内置 / 蓝牙 / 有线 / USB）───────────────────────

export function listNativeInputs() {
  return nativeCall('NativeRecorder', 'listInputs').then(result => result.inputs)
}

/** 耳机连上 / 断开时回调新的输入列表，返回取消订阅函数。 */
export async function onNativeInputsChanged(callback) {
  return listenAll('NativeRecorder', { inputs: event => callback(event.inputs) })
}
