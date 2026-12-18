import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const TEMPLATES = path.join(PACKAGE_ROOT, 'templates')
const require = createRequire(import.meta.url)

export class AppShellError extends Error {}

export function fail(message) {
  throw new AppShellError(message)
}

export function log(message) {
  process.stderr.write(`appshell: ${message}\n`)
}

function normalizePathCase(value) {
  return process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value
}

export function isInsidePath(parent, child) {
  const p = normalizePathCase(path.resolve(parent))
  const c = normalizePathCase(path.resolve(child))
  return c === p || c.startsWith(p + path.sep)
}

function formatArgs(args, redact) {
  if (!redact) return args.join(' ')
  if (typeof redact === 'function') return redact(args)
  const flags = new Set()
  const secrets = []
  if (Array.isArray(redact)) {
    for (const item of redact) {
      if (typeof item !== 'string' || !item) continue
      if (item.startsWith('-')) flags.add(item)
      else secrets.push(item)
    }
  }
  const out = []
  let maskNext = false
  for (const raw of args) {
    let text = String(raw)
    if (maskNext) {
      out.push('***')
      maskNext = false
      continue
    }
    if (flags.has(text)) {
      out.push(text)
      maskNext = true
      continue
    }
    const eq = text.indexOf('=')
    if (eq > 0 && flags.has(text.slice(0, eq))) {
      out.push(`${text.slice(0, eq)}=***`)
      continue
    }
    for (const secret of secrets) text = text.split(secret).join('***')
    out.push(text)
  }
  return out.join(' ')
}

export function run(command, args, { cwd, env = process.env, capture = false, label, redact } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: capture ? 'utf8' : undefined,
  })
  if (result.error) fail(`无法启动 ${label ?? command}：${result.error.message}`)
  if (result.status !== 0) {
    const what = label ?? `${command} ${formatArgs(args, redact)}`.trim()
    fail(`${what} 失败（退出码 ${result.status}）`)
  }
  return capture ? result.stdout : undefined
}

export function sha256File(file) {
  const hash = createHash('sha256')
  const chunk = Buffer.allocUnsafe(64 * 1024)
  const fd = fs.openSync(file, 'r')
  try {
    let size
    while ((size = fs.readSync(fd, chunk)) > 0) hash.update(chunk.subarray(0, size))
    return hash.digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}

export function writeSha256(file) {
  const digest = sha256File(file)
  fs.writeFileSync(`${file}.sha256`, `${digest}  ${path.basename(file)}\n`)
  return digest
}

export function safeSubpath(root, ...parts) {
  const base = path.resolve(root)
  const realRoot = fs.existsSync(base) ? fs.realpathSync(base) : null
  const segments = parts.flatMap(part => {
    if (typeof part !== 'string' || !part || /[\x00-\x1f\x7f]/.test(part) || /^[A-Za-z]:/.test(part)) {
      fail(`无效的子路径段：${String(part)}`)
    }
    return part.split(/[\\/]/).filter(Boolean)
  })
  if (!segments.length) fail('子路径不能为空')
  let current = base
  for (const seg of segments) {
    if (seg === '.' || seg === '..') fail(`路径不允许相对穿越段：${seg}`)
    current = path.join(current, seg)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) continue
    if (stat.isSymbolicLink()) fail(`路径不允许符号链接：${current}`)
    if (realRoot && !isInsidePath(realRoot, fs.realpathSync(current))) {
      fail(`路径不能越出项目根目录：${current}`)
    }
  }
  return current
}

export function copyDir(source, destination) {
  const realSource = fs.realpathSync(source)
  fs.mkdirSync(destination, { recursive: true })
  fs.cpSync(source, destination, {
    recursive: true,
    force: true,
    verbatimSymlinks: false,
    filter: src => {
      const stat = fs.lstatSync(src)
      if (!stat.isSymbolicLink()) return true
      let resolved
      try {
        resolved = fs.realpathSync(src)
      } catch {
        fail(`不允许复制悬空符号链接：${src}`)
      }
      if (!isInsidePath(realSource, resolved)) fail(`不允许复制指向目录外的符号链接：${src}`)
      return true
    },
  })
}

/** 外壳自带的 Capacitor 包目录（随 webview-app-shell 锁版本，不用业务仓库自己的）。 */
export function capacitorPackage(name) {
  return path.dirname(require.resolve(`@capacitor/${name}/package.json`))
}

/**
 * 生成目录里放一份指向外壳自带 Capacitor 的 node_modules，cap CLI、Gradle、CocoaPods
 * 都按相对路径找它，不受业务仓库依赖树（可能装了别的 Capacitor 版本）影响。
 */
export function linkCapacitor(workDir) {
  // cap CLI 要求在 npm 包根目录运行，并从这里的 dependencies 识别平台包。
  const pkg = name => JSON.parse(fs.readFileSync(path.join(capacitorPackage(name), 'package.json'), 'utf8')).version
  fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({
    name: 'appshell-generated',
    private: true,
    description: '由 appshell 生成，随时可删',
    dependencies: Object.fromEntries(['core', 'android', 'ios'].map(name => [`@capacitor/${name}`, pkg(name)])),
    devDependencies: { '@capacitor/cli': pkg('cli') },
  }, null, 2) + '\n')
  const scope = path.join(workDir, 'node_modules', '@capacitor')
  fs.mkdirSync(scope, { recursive: true })
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  for (const name of ['cli', 'core', 'android', 'ios']) {
    fs.symlinkSync(capacitorPackage(name), path.join(scope, name), linkType)
  }
}

export function cap(workDir, args) {
  const cli = path.join(capacitorPackage('cli'), 'bin', 'capacitor')
  run(process.execPath, [cli, ...args], { cwd: workDir })
}

export function javaString(value) {
  return JSON.stringify(value)
}

export function xmlText(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, "\\'")
    .replace(/^([@?])/, '\\$1')
}

export function workDir(config, platform) {
  return safeSubpath(config.root, '.appshell', platform)
}

export function outDir(config) {
  const dir = safeSubpath(config.root, '.appshell', 'out')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function asciiAppName(config) {
  const stripped = (config.app?.name ?? '').replace(/[^A-Za-z0-9]+/g, '')
  if (stripped) return stripped
  const id = config.android?.applicationId ?? config.ios?.bundleId ?? config.desktop?.appId ?? config.harmony?.bundleName ?? config.miniprogram?.appId
  const fallback = typeof id === 'string' ? id.split('.').pop().replace(/[^A-Za-z0-9]+/g, '') : ''
  return fallback || 'app'
}

export function artifactName(config, kind, version, envName, suffix) {
  return `${asciiAppName(config)}-${kind}-${version}-${envName}${suffix}`
}

/**
 * 找一个能 require "xcodeproj" 的 Ruby。Homebrew 的 CocoaPods 把 gem 装在自己的 GEM_HOME 里，
 * 系统 ruby 看不到，所以按 pod 包装脚本里的 GEM_HOME 与解释器再试一次。
 */
export function xcodeprojRuby() {
  const probe = (command, env) =>
    spawnSync(command, ['-e', 'require "xcodeproj"'], { stdio: 'ignore', env }).status === 0
  if (probe('ruby', process.env)) return { command: 'ruby', env: process.env }
  const which = spawnSync('which', ['pod'], { encoding: 'utf8' })
  const pod = which.status === 0 ? which.stdout.trim() : null
  let wrapper = ''
  if (pod) {
    try { wrapper = fs.readFileSync(pod, 'utf8') } catch {}
  }
  const match = wrapper.match(/GEM_HOME="([^"]+)" exec "([^"]+)"/)
  if (match) {
    let firstLine = ''
    try { firstLine = fs.readFileSync(match[2], 'utf8').split('\n')[0] ?? '' } catch {}
    const shebang = firstLine.replace(/^#!/, '').trim().split(/\s+/).filter(Boolean)
    const env = { ...process.env, GEM_HOME: match[1] }
    let interpreter = null
    if (shebang.length === 1) {
      interpreter = shebang[0]
    } else if (shebang.length >= 2 && path.basename(shebang[0]) === 'env') {
      interpreter = shebang[1] === '-S' ? shebang[2] : shebang[1]
    }
    if (interpreter && probe(interpreter, env)) return { command: interpreter, env }
  }
  fail('找不到带 xcodeproj gem 的 Ruby：安装 CocoaPods（brew install cocoapods）或 gem install xcodeproj')
}
