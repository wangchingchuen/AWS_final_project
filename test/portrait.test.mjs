import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from '../server.mjs'
import { createPortraitService, renderPortrait } from '../chat/portrait.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/7xkAAAAASUVORK5CYII=', 'base64')

test('Cloudflare 收到外觀描述與尺寸，回傳可用圖片；拒絕與額度錯誤可辨識', async () => {
  const credentials = { accountId: 'a'.repeat(32), token: 'test-only' }
  const output = await renderPortrait(credentials, '短髮', async (url, options) => {
    assert.ok(url.endsWith('/ai/run/@cf/black-forest-labs/flux-2-klein-4b'))
    assert.equal(options.headers.Authorization, 'Bearer test-only')
    assert.match(options.body.get('prompt'), /短髮/)
    assert.equal(options.body.get('height'), '1024')
    return Response.json({ result: { image: png.toString('base64') } })
  })
  assert.deepEqual(output, { bytes: png, type: 'image/png' })
  for (const [upstream, expected] of [[403, 502], [429, 429], [200, 502]]) {
    await assert.rejects(renderPortrait(credentials, '短髮', () => new Response('invalid', { status: upstream })), { status: expected })
  }
})

test('生成後可從 HTTP 讀取肖像，重試與儲存角色設定會保留同一張圖', async t => {
  const objects = new Map()
  const images = {
    exists: id => objects.has(id), put: (id, image) => objects.set(id, image), read: id => objects.get(id)
  }
  let generations = 0
  const portraits = createPortraitService(images, () => { generations++; return { bytes: png, type: 'image/png' } })
  const app = await createApp({ ONLYYOU_DB_PATH: ':memory:' }, { portraits })
  const socketPath = process.platform === 'win32' ? '//./pipe/onlyyou-' + randomUUID() : join(tmpdir(), randomUUID() + '.sock')
  app.listen(socketPath)
  await once(app, 'listening')
  t.after(() => new Promise(resolve => app.close(resolve)))
  const sessionId = randomUUID()
  function call(method, path, data) {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath, method, path, agent: false, headers: { 'X-Session-Id': sessionId } }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const bytes = Buffer.concat(chunks)
          resolve({ status: res.statusCode, body: res.headers['content-type'].startsWith('image/') ? bytes : JSON.parse(bytes) })
        })
      })
      req.on('error', reject).end(JSON.stringify(data))
    })
  }
  assert.equal((await call('GET', '/api/portraits/status')).body.enabled, true)
  assert.equal((await call('POST', '/api/session/portrait', { description: '短髮' })).status, 404)
  const session = (await call('POST', '/api/session', {})).body
  assert.equal((await call('POST', '/api/session/portrait', { description: ' ' })).status, 400)
  const first = (await call('POST', '/api/session/portrait', { description: '短髮' })).body
  const replay = (await call('POST', '/api/session/portrait', { description: ' 短髮 ' })).body
  assert.equal(generations, 1)
  assert.deepEqual(replay, first)
  assert.equal(first.portrait.description, '短髮')
  assert.deepEqual((await call('GET', '/portraits/' + first.portrait.id)).body, png)
  await call('PUT', '/api/session/partner', { ...session.partner, name: '小晴' })
  const reloaded = (await call('GET', '/api/session')).body
  assert.equal(reloaded.partner.name, '小晴')
  assert.deepEqual(reloaded.portrait, first.portrait)
})
