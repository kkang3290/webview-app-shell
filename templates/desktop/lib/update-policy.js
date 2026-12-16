'use strict'

// 构建 CLI 和 Electron 共用。按数值比较三段版本，避免浮点舍入。
function isVersion(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value)
}

function isNewerVersion(a, b) {
  if (!isVersion(a) || !isVersion(b)) return false
  const left = a.split('.').map(BigInt)
  const right = b.split('.').map(BigInt)
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i]
  return false
}

function validRules(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return false
  if (Object.keys(rules).some(key => !['bridgeVersion', 'minShellVersion', 'maxShellVersion'].includes(key))) return false
  if ('bridgeVersion' in rules && (!Number.isSafeInteger(rules.bridgeVersion) || rules.bridgeVersion < 1)) return false
  if ('minShellVersion' in rules && !isVersion(rules.minShellVersion)) return false
  if ('maxShellVersion' in rules && !isVersion(rules.maxShellVersion)) return false
  return !isNewerVersion(rules.minShellVersion, rules.maxShellVersion)
}

function compatible(rules, shellVersion, bridgeVersion) {
  if (rules === undefined) return true
  if (!validRules(rules)) return false
  if (rules.bridgeVersion !== undefined && rules.bridgeVersion !== bridgeVersion) return false
  if (!rules.minShellVersion && !rules.maxShellVersion) return true
  return isVersion(shellVersion) && !isNewerVersion(rules.minShellVersion, shellVersion) &&
    !isNewerVersion(shellVersion, rules.maxShellVersion)
}

module.exports = { isVersion, isNewerVersion, validRules, compatible }
