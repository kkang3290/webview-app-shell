// 构建业务 Web 并写入外壳清单 appshell-build.json。
// 清单是原生侧（Gradle 校验、热更新契约）认包的唯一依据：appId + 环境 + 干净源码。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

import { run, fail, sha256File } from './util.mjs'
import { webVersion } from './config.mjs'
import { operationContext } from './context.mjs'

export const MANIFEST_FILE = 'appshell-build.json'

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

export function sourceState(root) {
  let commit
  try {
    commit = git(root, 'rev-parse', 'HEAD')
  } catch {
    fail(`${root} 不是 git 仓库；外壳只打包可追溯的提交`)
  }
  return { commit, dirty: git(root, 'status', '--porcelain') !== '' }
}

/**
 * 构建 Web，返回 { dir, manifest }。dir 是产物目录，清单已写入其中。
 * 手机端用 config.web 与环境的 buildEnv；桌面端传 web / buildEnv 覆盖（同源网页版构建）。
 */
export function buildWeb(config, { platform, env, appId, build, allowDirty, web = config.web, buildEnv = env.buildEnv, appVersion = config.app.version, compatibility }) {
  const before = sourceState(config.root)
  if (before.dirty && !allowDirty) {
    fail('Web 工作区有未提交改动。先提交再打包；调试包可加 --allow-dirty（清单会记为 dirty，热更新契约会拒收）')
  }
  const [command, ...args] = web.command
  run(command, args, {
    cwd: config.root,
    env: {
      ...process.env,
      ...buildEnv,
      APPSHELL_PLATFORM: platform,
      APPSHELL_ENV: env.name,
      APPSHELL_APP_ID: appId,
    },
  })
  const after = sourceState(config.root)
  if (after.commit !== before.commit) fail('构建期间 Web 提交发生了变化，产物来源不可信')
  if (!before.dirty && after.dirty) fail('构建过程改动了 Web 工作区（产物写进了受版本控制的目录？）')

  const dir = path.join(config.root, web.outDir)
  if (!fs.existsSync(path.join(dir, 'index.html'))) fail(`Web 构建后 ${web.outDir}/index.html 不存在`)
  fs.rmSync(path.join(dir, MANIFEST_FILE), { force: true })
  const manifest = {
    schemaVersion: 1,
    appId,
    platform,
    environment: env.name,
    webVersion: webVersion(config),
    app: { version: appVersion, build },
    ...(compatibility ? { compatibility } : {}),
    sourceCommit: after.commit,
    sourceDirty: after.dirty,
    // Apollo 模式：公开配置来源（appId / namespace / releaseKey / 配置摘要），不含任何凭据信息
    ...(operationContext().provenance() ? { configSource: operationContext().provenance() } : {}),
    bundleSha256: digestDirectory(dir),
    builtAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n')
  return { dir, manifest }
}

/** 目录摘要：按 POSIX 相对路径排序，逐个文件流式 sha256。与打包方式和操作系统无关，同内容同摘要。 */
export function digestDirectory(dir) {
  const hash = createHash('sha256')
  for (const relative of listFiles(dir)) {
    if (relative === MANIFEST_FILE) continue
    hash.update(relative)
    hash.update('\0')
    hash.update(sha256File(path.join(dir, ...relative.split('/'))))
    hash.update('\n')
  }
  return hash.digest('hex')
}

export function listFiles(dir, prefix = '') {
  const out = []
  const current = prefix ? path.join(dir, ...prefix.split('/')) : dir
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFiles(dir, relative))
    else if (entry.isFile()) out.push(relative)
    else fail(`Web 产物里不允许符号链接或特殊文件：${relative}`)
  }
  return prefix ? out : out.sort()
}
