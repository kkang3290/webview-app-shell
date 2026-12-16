import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runFlow } from './flow.mjs'

const config = JSON.parse(readFileSync(new URL('../appshell.config.json', import.meta.url)))
const usage = 'npm run test:device -- <android|ios> <UDID> [--port 4723]'
async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '4723' } } })
  const [platform, udid] = positionals
  if (positionals.length !== 2 || !['android', 'ios'].includes(platform) || !udid.trim() ||
      !/^\d+$/.test(values.port) || Number(values.port) < 1 || Number(values.port) > 65535) throw new Error(usage)
  const android = platform === 'android'
  const appId = android ? config.android.applicationId : config.ios.bundleId
  const capabilities = {
    platformName: android ? 'Android' : 'iOS',
    'appium:automationName': android ? 'UiAutomator2' : 'XCUITest',
    'appium:udid': udid, 'appium:noReset': true,
    ...(android ? { 'appium:appPackage': appId, 'appium:appActivity': 'org.appshell.MainActivity' }
      : { 'appium:bundleId': appId }),
  }

  async function request(method, path, payload) {
    const response = await fetch('http://127.0.0.1:' + values.port + path, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(path === '/session' ? 120000 : 40000), redirect: 'error',
    })
    const { value } = await response.json()
    if (!response.ok) throw new Error('Appium ' + response.status + ' ' + (value?.message ?? 'command failed'))
    return value
  }

  const session = await request('POST', '/session', { capabilities: { alwaysMatch: capabilities, firstMatch: [{}] } })
  if (!session?.sessionId) throw new Error('Appium did not create a session')
  const path = '/session/' + encodeURIComponent(session.sessionId)
  const post = (name, payload) => request('POST', path + '/' + name, payload)
  try {
    const deadline = Date.now() + 30000
    let ready = false
    let last
    while (!ready && Date.now() < deadline) {
      const names = await request('GET', path + '/contexts')
      for (const name of names.filter(n => n.startsWith('WEBVIEW'))) {
        try {
          await post('context', { name })
          ready = await post('execute/sync', {
            script: "const el = document.getElementById('account'); return !!el && !el.hidden && el.dataset.appId === arguments[0] && el.dataset.environment === 'test'",
            args: [appId],
          })
          if (ready) break
        } catch (error) { last = error }
      }
      if (!ready) await delay(500)
    }
    if (!ready) throw last ?? new Error('No test WebView found for ' + appId)
    await post('timeouts', { script: 35000 })
    const result = await post('execute/async', {
      script: 'const done = arguments[arguments.length - 1]; (' + runFlow.toString() +
        ')(arguments[0], arguments[1]).then(done, e => done({ok:false,error:e.message}))',
      args: [appId, 'device-test-' + randomUUID()],
    })
    if (!result?.ok) throw new Error(result?.error ?? 'Device flow did not complete')
    return { platform, appId, ...result }
  } finally {
    await request('DELETE', path)
  }
}

main().then(result => console.log(JSON.stringify(result)), error => {
  console.error(error.message)
  process.exitCode = 1
})
