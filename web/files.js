import { download } from './download.js'
import { invoke, ShellError } from './bridge.js'

export const fileLimit = 10 * 1024 * 1024

export async function blobToBase64(blob) {
  if (blob.size > fileLimit) throw new ShellError('TOO_LARGE', '单文件上限为 10 MiB')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(binary)
}

export function validateFileName(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(name) || name.endsWith('.')) {
    throw new ShellError('INVALID_ARGUMENT', '需要单个文件名，由字母、数字、下划线、点或连字符组成')
  }
}

function pick({ accept = '', multiple = false, signal } = {}) {
  return invoke(() => new Promise((resolve, reject) => {
    const doc = globalThis.window?.document
    if (!doc?.createElement) throw new ShellError('UNSUPPORTED', '文件选择器不可用')
    const input = doc.createElement('input')
    input.type = 'file'
    input.multiple = multiple
    input.accept = accept
    const cancel = () => reject(new ShellError('CANCELLED', '已取消选择'))
    input.addEventListener('cancel', cancel, { once: true })
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
      if (files.length) resolve(files)
      else cancel()
    }, { once: true })
    input.click()
  }), { signal })
}

// SDK 的 File / Blob 适配层，实际持久化由可选的 LocalFiles 插件负责。
export function createFiles(call, supports) {
  return {
    pick,
    async save({ name, data }) {
      validateFileName(name)
      if (typeof data === 'string') data = new Blob([data])
      if (!(data instanceof Blob)) throw new ShellError('INVALID_ARGUMENT', 'data 应为 Blob 或文本')
      return call('LocalFiles.save', { name, data: await blobToBase64(data) })
    },
    async download(options, control) {
      const name = options?.name
      validateFileName(name)
      if (!supports('files.download')) throw new ShellError('UNSUPPORTED', '缺少下载支持')
      const { data, size } = await download(options, control, fileLimit, blobToBase64)
      const { path } = await call('LocalFiles.save', { name, data })
      return { path, size }
    },
    async preview(name, control) {
      validateFileName(name)
      if (!/\.(pdf|txt|jpg|jpeg|png|webp|gif)$/i.test(name)) throw new ShellError('UNSUPPORTED', '无法预览此文件类型')
      return call('LocalFiles.preview', { name }, control)
    },
    async stat(name) {
      validateFileName(name)
      return call('LocalFiles.stat', { name })
    },
    async rename(options) {
      const { name, to } = options ?? {}
      validateFileName(name)
      validateFileName(to)
      return call('LocalFiles.rename', { name, to })
    },
    async read(name) {
      validateFileName(name)
      const { data } = await call('LocalFiles.read', { name })
      return new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))])
    },
    async list() { return (await call('LocalFiles.list')).names.sort() },
    async remove(name) { validateFileName(name); await call('LocalFiles.remove', { name }) },
  }
}
