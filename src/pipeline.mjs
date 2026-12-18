import fs from 'node:fs'
import path from 'node:path'
import { fail, log, outDir, sha256File } from './util.mjs'
import { onCleanup } from './context.mjs'
import { credentialsFor } from './source.mjs'
import { sourceState } from './web.mjs'
import { publish } from './publish.mjs'

function describe(file, knownSha256) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size === 0) fail('无效的构建产物 ' + path.basename(file))
  const sha256 = typeof knownSha256 === 'string' && /^[0-9a-f]{64}$/.test(knownSha256) ? knownSha256 : sha256File(file)
  return { name: path.basename(file), size: stat.size, sha256, mtimeMs: stat.mtimeMs }
}

// 不把执行闭包、远端地址、签名材料或构建机绝对路径写入 CI 清单。
export async function executePipeline({ root, environment, targets, mode, commit, build, send, check = () => {} }) {
  if (!['dry-run', 'candidate', 'stable'].includes(mode)) fail('未知发布模式')
  const file = path.join(root, 'pipeline-' + environment + '.json')
  const lock = file + '.lock'
  try {
    fs.mkdirSync(lock)
  } catch (error) {
    if (error?.code === 'EEXIST') fail('已有流水线任务正在运行 ' + lock)
    fail(`流水线目录不可用（${error?.code ?? error?.message ?? 'IO 错误'}）：${lock}`)
  }
  const removeLock = () => {
    try { fs.rmdirSync(lock) } catch {}
  }
  const unregisterCleanup = onCleanup(removeLock)
  const report = { schemaVersion: 1, environment, mode, commit,
    targets: targets.map(target => ({ target, status: 'pending', files: [] })) }
  const save = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(report, null, 2) + '\n')
    fs.renameSync(file + '.tmp', file)
  }
  const results = new Map()
  const verifiedStats = new Map()
  const paths = new Set()
  let current
  try {
    for (const item of report.targets) {
      current = item
      item.status = 'building'
      save()
      check()
      const output = await build(item.target)
      if (!output.files.length) fail('没有生成产物 ' + item.target)
      for (const pathName of output.files) {
        if (paths.has(path.resolve(pathName))) fail('不同目标生成了同一文件')
        paths.add(path.resolve(pathName))
        const { name, size, sha256 } = describe(pathName, output.hashes?.get(pathName))
        item.files.push({ name, size, sha256 })
      }
      results.set(item.target, output)
      item.status = 'built'
      save()
    }
    const verify = (item, allowStatFastPath = false) => {
      current = item
      check()
      const output = results.get(item.target)
      for (const [i, pathName] of output.files.entries()) {
        const expected = item.files[i]
        const prev = verifiedStats.get(pathName)
        if (allowStatFastPath && prev) {
          const stat = fs.lstatSync(pathName)
          if (stat.isFile() && stat.size === prev.size && stat.mtimeMs === prev.mtimeMs) continue
        }
        const actual = describe(pathName)
        if (actual.sha256 !== expected.sha256) fail('产物发生变化 ' + actual.name)
        verifiedStats.set(pathName, { size: actual.size, mtimeMs: actual.mtimeMs })
      }
      return output
    }
    for (const item of report.targets) {
      verify(item, false)
      item.status = 'verified'
      save()
    }
    if (mode !== 'dry-run') {
      for (const item of report.targets) {
        const output = verify(item, true)
        item.status = 'publishing'
        save()
        await send(item.target, output)
        item.status = 'published'
        save()
      }
    }
    return report
  } catch (error) {
    if (current) {
      current.status = 'failed'
      try { save() } catch {}
    }
    throw error
  } finally {
    unregisterCleanup()
    removeLock()
  }
}

export async function runPipeline(config, env, context, values) {
  const targets = values.target ?? []
  if (config.engine !== 'webview' || !targets.length) fail('pipeline 需要 WebView 项目和 --target 平台:类型')
  if (targets.length !== new Set(targets).size) fail('不能重复指定目标')
  if (values.execute && values['dry-run']) fail('--execute 和 --dry-run 不能同时使用')
  const allowed = ['target', 'env', 'lock', 'notes', 'token-env', 'candidate', 'os', 'robot', 'execute', 'dry-run']
  for (const key of Object.keys(values)) if (!allowed.includes(key)) fail('pipeline 不支持 --' + key)
  const dryRun = !values.execute
  const mode = dryRun ? 'dry-run' : values.candidate ? 'candidate' : 'stable'
  const needed = new Set()
  const options = new Map()
  for (const target of targets) {
    if (!/^(android|ios|desktop|harmony|miniprogram):(app|webbundle)$/.test(target)) fail('无效目标 ' + target)
    const [platform, kind] = target.split(':')
    if (!config[platform]) fail('项目未配置 ' + platform)
    if (kind === 'webbundle' && (!config.capabilities.includes('hotUpdate') ||
        !['android', 'ios', 'desktop'].includes(platform))) fail('无法生成热更新包 ' + target)
    if (values.candidate && ['ios:app', 'miniprogram:app'].includes(target)) fail('该目标不支持 --candidate ' + target)
    if (platform === 'miniprogram' && !/^(?:[1-9]|[12][0-9]|30)$/.test(values.robot)) fail('请指定 --robot 1..30')
    const item = { platform, kind, notes: values.notes, tokenEnv: values['token-env'], dryRun,
      candidate: Boolean(values.candidate), prepareOnly: true, os: platform === 'desktop' ? values.os : undefined,
      robot: platform === 'miniprogram' ? Number(values.robot) : undefined }
    for (const credential of credentialsFor('publish', platform, item)) needed.add(credential)
    options.set(target, item)
  }
  if (needed.has('artifact') && !config.release) fail('请配置 release 服务')
  if (values.os && !targets.includes('desktop:app')) fail('--os 仅支持 desktop:app')
  if (values.robot && !targets.includes('miniprogram:app')) fail('--robot 仅支持 miniprogram:app')
  const { commit } = sourceState(config.root)
  const check = () => {
    const source = sourceState(config.root)
    if (source.dirty || source.commit !== commit) fail('流水线需要同一个干净的 Git 提交')
  }
  check()
  await context.prepare([...needed])
  const root = outDir(config)
  await executePipeline({
    root, environment: env.name, mode, targets, commit, check,
    async build(target) {
      const prepared = await publish(config, env, options.get(target))
      const entries = prepared.artifact.files ?? [prepared.artifact]
      const files = entries.map(item => item.file)
      const hashes = new Map()
      for (const entry of entries) if (entry.sha256) hashes.set(entry.file, entry.sha256)
      return { files, hashes, dispatch: prepared.dispatch }
    },
    send: (_, result) => result.dispatch(),
  })
  log('流水线已完成 ' + mode + '，清单写入 ' + path.join(root, 'pipeline-' + env.name + '.json'))
}
