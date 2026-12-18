// Leaf module holding local env-var / file credential & toolchain resolvers.
// Zero imports from platform modules so context.mjs has no circular dependencies.
import fs from 'node:fs'
import path from 'node:path'

import { fail } from './util.mjs'

const TOOLCHAIN_KEYS = ['nodeHome', 'sdkHome', 'hvigorw', 'javaHome', 'hapSignTool']
const SIGNING_KEYS = ['storeFile', 'storePassword', 'keyAlias', 'keyPassword', 'profile', 'certpath', 'signAlg']
const SIGN_ALGS = ['SHA256withECDSA', 'SHA384withECDSA', 'SHA256withRSA', 'SHA384withRSA']

function readJsonFile(file, where) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${where} ${file} 不是可读的 JSON：${error.message}`)
  }
}

function exactKeys(value, keys, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${where} 必须是 JSON 对象`)
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${where}.${key} 是未知字段（允许：${keys.join(', ')}）`)
  for (const key of keys) if (typeof value[key] !== 'string' || value[key] === '') fail(`${where}.${key} 缺失或不是非空字符串`)
}

function envFile(name, purpose) {
  const file = process.env[name]
  if (!file) fail(`${purpose}：环境变量 ${name} 未设置（应指向本机 JSON 配置文件）`)
  if (!path.isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    fail(`${purpose}：${name} 必须是存在的绝对路径文件`)
  }
  return file
}

export function harmonyJavaBin(javaHome) {
  return path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
}

export function harmonyNodeBin(nodeHome) {
  if (process.platform === 'win32') {
    const direct = path.join(nodeHome, 'node.exe')
    if (fs.existsSync(direct)) return direct
    return path.join(nodeHome, 'bin', 'node.exe')
  }
  return path.join(nodeHome, 'bin', 'node')
}

/**
 * App Store Connect API 密钥（只从环境变量来，三个要么都给要么都不给）：
 *   APPSHELL_ASC_KEY_PATH   .p8 文件路径
 *   APPSHELL_ASC_KEY_ID     密钥 ID
 *   APPSHELL_ASC_ISSUER_ID  Issuer ID
 */
export function ascKeyFromEnv(env = process.env) {
  const key = { path: env.APPSHELL_ASC_KEY_PATH, id: env.APPSHELL_ASC_KEY_ID, issuer: env.APPSHELL_ASC_ISSUER_ID }
  const given = Object.values(key).filter(Boolean).length
  if (given === 0) return null
  if (given !== 3) fail('APPSHELL_ASC_KEY_PATH / APPSHELL_ASC_KEY_ID / APPSHELL_ASC_ISSUER_ID 要么都给，要么都不给')
  if (!fs.existsSync(key.path)) fail(`APPSHELL_ASC_KEY_PATH 指向的文件不存在：${key.path}`)
  return { ...key, path: path.resolve(key.path) }
}

/**
 * 桌面签名身份只从环境变量来（证书在打包机上，不进配置文件）：
 *   APPSHELL_MAC_IDENTITY   macOS Developer ID 证书名
 *   APPSHELL_WIN_CERT_SHA1  Windows 代码签名证书 SHA-1 指纹
 */
export function signingFromEnv(env = process.env) {
  return {
    ...(env.APPSHELL_MAC_IDENTITY ? { macIdentity: env.APPSHELL_MAC_IDENTITY } : {}),
    ...(env.APPSHELL_WIN_CERT_SHA1 ? { winCertSha1: env.APPSHELL_WIN_CERT_SHA1.trim() } : {}),
  }
}

export function miniProgramKeyFromEnv(env = process.env) {
  const value = env.APPSHELL_WX_MP_KEY_PATH
  if (typeof value !== 'string' || !value.trim()) fail('微信上传需要 APPSHELL_WX_MP_KEY_PATH')
  const keyPath = path.resolve(value)
  let stat
  try {
    stat = fs.lstatSync(keyPath)
  } catch {
    fail('APPSHELL_WX_MP_KEY_PATH 必须指向已存在的普通文件')
  }
  if (!stat.isFile() || stat.isSymbolicLink()) fail('APPSHELL_WX_MP_KEY_PATH 必须指向已存在的普通文件，不能是符号链接')
  return keyPath
}

/** Explicit toolchain: one env var -> one JSON file with absolute paths. No PATH scanning or fallback chain. */
export function resolveToolchain(harmony) {
  const file = envFile(harmony.toolchainEnv, 'Harmony 工具链')
  return validateToolchain(readJsonFile(file, 'Harmony 工具链'), `Harmony 工具链 ${file}`)
}

/** Shared by file mode (local JSON) and Apollo mode (`_tools.harmony`). */
export function validateToolchain(tools, where) {
  const file = where
  exactKeys(tools, TOOLCHAIN_KEYS, where)
  if (Object.values(tools).some(value => typeof value !== 'string' || !value.trim())) {
    fail(`Harmony 工具链 ${file} 的路径必须是非空字符串`)
  }
  const checks = {
    nodeHome: harmonyNodeBin(tools.nodeHome),
    sdkHome: tools.sdkHome,
    hvigorw: tools.hvigorw,
    javaHome: harmonyJavaBin(tools.javaHome),
    hapSignTool: tools.hapSignTool,
  }
  for (const [key, target] of Object.entries(checks)) {
    if (!path.isAbsolute(tools[key])) fail(`Harmony 工具链 ${key} 必须是绝对路径`)
    if (!fs.existsSync(target)) fail(`Harmony 工具链 ${key} 不存在：${target}`)
  }
  return tools
}

/** Signing material comes from a local JSON file referenced by env var; never from appshell.config.json. */
export function resolveSigning(harmony) {
  if (harmony.signing === null) return null
  const file = envFile(harmony.signing.configEnv, 'Harmony 签名')
  const signing = readJsonFile(file, 'Harmony 签名')
  exactKeys(signing, SIGNING_KEYS, 'Harmony 签名配置')
  for (const key of ['storeFile', 'profile', 'certpath']) {
    if (!path.isAbsolute(signing[key]) || !fs.existsSync(signing[key])) fail(`Harmony 签名 ${key} 必须是存在的绝对路径`)
  }
  if (!SIGN_ALGS.includes(signing.signAlg)) fail(`Harmony 签名 signAlg 只能是 ${SIGN_ALGS.join(' / ')}，要与证书的密钥类型一致`)
  return signing
}

/** 发布令牌必须通过 --token-env 显式指定；不读取其他工具的登录状态。 */
export function resolveToken({ tokenEnv } = {}) {
  if (!tokenEnv) fail('发布需要 --token-env <变量名> 指定令牌来源')
  const value = process.env[tokenEnv]?.trim()
  if (!value) fail(`--token-env ${tokenEnv}：环境变量为空`)
  return value
}
