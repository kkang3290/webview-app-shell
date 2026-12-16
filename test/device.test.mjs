import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = new URL('../examples/runtime/', import.meta.url)
const script = fileURLToPath(new URL('e2e/device.mjs', root))
const exec = promisify(execFile)
const text = name => fs.readFileSync(new URL(name, root), 'utf8')

test('runtime example has an opt-in local account, outbox and inbox with translated controls', () => {
  const html = text('index.html')
  for (const id of ['account','account-toggle','draft','queue-note','sync-now','read-all','messages']) {
    assert.ok(html.includes('id="' + id + '"'), id)
  }
  assert.match(html, /src="\.\/account.js"/)
  assert.match(text('build.mjs'), /account\.js/)
  assert.match(text('ui.js'), /Sign in/)
  for (const api of ['auth.configure','auth.require','inbox.add','sync.enqueue','sync.flush']) {
    assert.ok(text('account.js').includes('shell.' + api), api)
  }
})

async function driver(t, platform, fail) {
  assert.ok(fs.existsSync(script), 'device runner')
  let caps, closed = false, context, executed = false
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const data = body && JSON.parse(body)
    let value = null
    if (req.url === '/session') {
      caps = data.capabilities.alwaysMatch
      value = { sessionId: 'test' }
    } else if (req.url === '/session/test/contexts') value = ['NATIVE_APP','WEBVIEW_fixture']
    else if (req.url === '/session/test/context') context = data.name
    else if (req.url === '/session/test/execute/sync') value = true
    else if (req.url === '/session/test/execute/async') {
      executed = data.script.includes('sync-now') && context === 'WEBVIEW_fixture'
      value = fail ? { ok: false, error: 'flow failed' } : { ok: true, steps: ['login','queued','synced','read','logout'] }
    } else if (req.method === 'DELETE' && req.url === '/session/test') closed = true
    else if (req.url !== '/session/test/timeouts') res.statusCode = 404
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ value }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const run = exec(process.execPath, [script, platform, 'sample-udid', '--port', String(server.address().port)])
  if (fail) await assert.rejects(run, /flow failed/)
  else assert.equal(JSON.parse((await run).stdout).ok, true)
  assert.equal(caps['appium:udid'], 'sample-udid')
  assert.equal(caps['appium:noReset'], true)
  assert.equal(caps[platform === 'ios' ? 'appium:bundleId' : 'appium:appPackage'], 'org.appshell.runtimeexample')
  assert.ok(executed)
  assert.ok(closed)
}
test('Android device runner exercises the demo WebView and closes its own session', t => driver(t, 'android', false))
test('iOS device runner propagates scenario failure and still closes its own session', t => driver(t, 'ios', true))
test('device test requires an explicit device and platform', async () => {
  assert.ok(fs.existsSync(script))
  await assert.rejects(exec(process.execPath, [script, 'android']), /UDID/)
  await assert.rejects(exec(process.execPath, [script, 'other', 'test']), /android/)
})
