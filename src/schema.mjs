// Shared schema validation and JSON I/O helpers (leaf module, no platform imports).
import fs from 'node:fs'
import path from 'node:path'

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const MULTILINE_BAD_CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/

function defaultFail(where, message) {
  throw new Error(`${where}: ${message}`)
}

export function object(value, where, fail = defaultFail) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(where, '必须是对象')
  return value
}

export function only(value, where, required, optional = [], fail = defaultFail) {
  const keys = [...required, ...optional]
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) fail(`${where}.${key}`, `未知字段（允许：${keys.join(', ')}）`)
  }
  for (const key of required) {
    if (!(key in value)) fail(`${where}.${key}`, '缺失')
  }
}

export function string(value, where, pattern, hint, fail = defaultFail) {
  if (typeof value !== 'string' || value.trim() !== value || value === '' || CONTROL_CHARS.test(value)) {
    fail(where, '必须是非空单行字符串且无首尾空白或控制字符')
  }
  if (pattern && !pattern.test(value)) fail(where, hint ?? `格式不符合 ${pattern}`)
  return value
}

export function multilineString(value, where, fail = defaultFail) {
  if (typeof value !== 'string' || value.trim() === '' || MULTILINE_BAD_CONTROL.test(value)) {
    fail(where, '必须是非空字符串且不含非法控制字符')
  }
  return value
}

export function integer(value, where, min, max, fail = defaultFail) {
  if (!Number.isInteger(value) || value < min || value > max) fail(where, `必须是 ${min}..${max} 的整数`)
  return value
}

export function boolean(value, where, fail = defaultFail) {
  if (typeof value !== 'boolean') fail(where, '必须是 true / false')
  return value
}

export function nullable(value, where, check) {
  return value === null ? null : check(value, where)
}

export function relativePath(value, where, fail = defaultFail) {
  string(value, where, undefined, undefined, fail)
  if (
    path.isAbsolute(value) ||
    /^[\\/]/.test(value) ||
    /^[A-Za-z]:/.test(value) ||
    value.includes('\\') ||
    value.split('/').includes('..')
  ) {
    fail(where, '必须是仓库内的相对路径')
  }
  return value
}

export function httpsOrigin(value, where, fail = defaultFail) {
  if (typeof value !== 'string' || !value || CONTROL_CHARS.test(value) || /[\s\\]/.test(value)) {
    fail(where, '必须是合法 HTTPS origin（不含路径、凭据、查询参数）')
  }
  let url
  try {
    url = new URL(value)
  } catch {
    fail(where, '必须是合法 HTTPS origin（不含路径、凭据、查询参数）')
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    value.endsWith('/')
  ) {
    fail(where, '必须是合法 HTTPS origin（不含路径、凭据、查询参数）')
  }
  return value
}

export function httpsUrl(value, where, fail = defaultFail) {
  if (typeof value !== 'string' || !value || CONTROL_CHARS.test(value) || /[\s"'\\]/.test(value)) {
    fail(where, '必须是合法 HTTPS 地址（不含凭据）')
  }
  let url
  try {
    url = new URL(value)
  } catch {
    fail(where, '必须是合法 HTTPS 地址（不含凭据）')
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    fail(where, '必须是合法 HTTPS 地址（不含凭据）')
  }
  return value
}

export function readJson(file, label = file, fail = defaultFail) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    fail(label, `不是可读的 JSON：${error.message}`)
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

export function createSchema(fail = defaultFail) {
  return {
    object: (value, where) => object(value, where, fail),
    only: (value, where, required, optional = []) => only(value, where, required, optional, fail),
    string: (value, where, pattern, hint) => string(value, where, pattern, hint, fail),
    multilineString: (value, where) => multilineString(value, where, fail),
    integer: (value, where, min, max) => integer(value, where, min, max, fail),
    boolean: (value, where) => boolean(value, where, fail),
    nullable,
    relativePath: (value, where) => relativePath(value, where, fail),
    httpsOrigin: (value, where) => httpsOrigin(value, where, fail),
    httpsUrl: (value, where) => httpsUrl(value, where, fail),
    readJson: (file, label) => readJson(file, label, fail),
    writeJson,
  }
}
