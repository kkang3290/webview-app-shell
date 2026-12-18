import { internalStorage } from './storage.js'
import { ShellError } from './bridge.js'
import { cancelled, emit } from './auth.js'

function verify(owner) {
  if (owner.signal.aborted) throw cancelled()
  if (owner.user.expiresAt != null && owner.user.expiresAt <= Date.now()) {
    throw new ShellError('AUTH_REQUIRED', '请重新确认登录状态')
  }
}

// 读改写在同一窗口内串行执行。网络请求在队列外等待，以免阻塞本地编辑。
function access(owner, bucket, edit) {
  const s = owner.state
  const key = 'appshell.' + bucket + '.' + JSON.stringify([s.environment, owner.user.id])
  const snapshot = bucket === 'snapshot'
  const operation = s.tail.then(async () => {
    verify(owner)
    const current = await internalStorage.get(key) ?? (snapshot ? { cursor: null, items: [] } : [])
    verify(owner)
    if (!Array.isArray(snapshot ? current?.items : current)) throw new ShellError('INVALID_RESULT', '本地记录格式无效')
    if (!edit) return current
    const updated = edit(current)
    const rows = snapshot ? updated.items : updated
    if (rows.length > 200 || new TextEncoder().encode(JSON.stringify(updated)).length > 262144) {
      throw new ShellError('TOO_LARGE', '本地记录超过容量')
    }
    if (snapshot || rows.length) await internalStorage.set(key, updated)
    else await internalStorage.remove(key)
    verify(owner)
    return updated
  })
  s.tail = operation.catch(() => {})
  return operation
}

export async function records(owner, bucket, edit) {
  const rows = await access(owner, bucket, edit)
  if (edit) {
    const summary = bucket === 'inbox' ? { unread: rows.filter(m => m.readAt === null).length, total: rows.length }
      : { pending: rows.length, blocked: rows[0]?.state === 'conflict' }
    emit(owner[bucket], Object.freeze(summary))
  }
  return rows
}

export async function snapshot(owner, edit) {
  const result = await access(owner, 'snapshot', edit)
  if (edit) emit(owner.snapshot, result)
  return result
}
