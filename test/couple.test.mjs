import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { createApp } from '../server.mjs'
import { createCoupleService, mockCoupleFetch } from '../chat/couple.mjs'
import { createPortraitService } from '../chat/portrait.mjs'

const partner = await sharp({ create: { width: 768, height: 1024, channels: 3, background: '#9b7296' } }).png().toBuffer()
const photo = await sharp(randomBytes(256 * 256 * 3), { raw: { width: 256, height: 256, channels: 3 } }).png().toBuffer()
const generated = await sharp({ create: { width: 1024, height: 768, channels: 3, background: '#dbbbca' } }).png().toBuffer()
const credentials = { read: () => ({ accountId: 'a'.repeat(32), token: 'test-only' }) }

test('合照壓測模式用固定延遲的本機圖片，不呼叫 Cloudflare', async () => {
  const response = await mockCoupleFetch({ MOCK_COUPLE_DELAY_MS: '0' })()
  const data = await response.json()
  assert.equal(response.status, 200)
  assert.equal((await sharp(Buffer.from(data.result.image, 'base64')).metadata()).width, 1024)
})

test('真人與 Q 版都把兩張縮小的參考圖傳給 FLUX，並回傳可下載的 WebP', async () => {
  const prompts = []
  const images = { read: () => ({ bytes: partner, type: 'image/png' }) }
  const couples = createCoupleService(images, credentials, async (url, options) => {
    assert.ok(url.endsWith('/ai/run/@cf/black-forest-labs/flux-2-klein-4b'))
    assert.equal(options.headers.Authorization, 'Bearer test-only')
    assert.equal(options.body.get('width'), '1024')
    assert.equal(options.body.get('height'), '768')
    const input0 = Buffer.from(await options.body.get('input_image_0').arrayBuffer())
    const input1 = Buffer.from(await options.body.get('input_image_1').arrayBuffer())
    for (const bytes of [input0, input1]) {
      const { width, height, format } = await sharp(bytes).metadata()
      assert.equal(format, 'png')
      assert.ok(width < 512 && height < 512)
    }
    prompts.push(options.body.get('prompt'))
    return Response.json({ result: { image: generated.toString('base64') } })
  })
  const store = { read: async () => ({ portrait: { id: 'b'.repeat(64) } }) }
  for (const style of ['realistic', 'chibi']) {
    const result = await couples.create(store, randomUUID(), { style, userImage: photo.toString('base64') })
    assert.equal(result.type, 'image/webp')
    assert.equal((await sharp(result.bytes).metadata()).format, 'webp')
  }
  assert.match(prompts[0], /photorealistic|natural skin texture/i)
  assert.match(prompts[1], /chibi manga|cel shading/i)
  assert.match(prompts[0], /Image 0.*image 1/i)
})

test('合照 API 要求已生成的角色肖像，接受圖片上傳並拒絕錯誤輸入', async t => {
  const objects = new Map()
  const images = {
    exists: id => objects.has(id), put: (id, image) => objects.set(id, image), read: id => objects.get(id)
  }
  const portraits = createPortraitService(images, () => ({ bytes: partner, type: 'image/png' }))
  const couples = createCoupleService(portraits, credentials, async () =>
    Response.json({ result: { image: generated.toString('base64') } }))
  const app = await createApp({ ONLYYOU_DB_PATH: ':memory:' }, { portraits, couples })
  const socketPath = process.platform === 'win32' ? '//./pipe/onlyyou-' + randomUUID() : join(tmpdir(), randomUUID() + '.sock')
  app.listen(socketPath)
  await once(app, 'listening')
  t.after(() => new Promise(resolve => app.close(resolve)))
  const sessionId = randomUUID()
  const call = (method, path, data) => new Promise((resolve, reject) => {
    const req = request({ socketPath, method, path, agent: false, headers: {
      'Content-Type': 'application/json', 'X-Session-Id': sessionId, 'X-OnlyYou-Viewer': 'guest'
    } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }))
    })
    req.on('error', reject).end(data === undefined ? undefined : JSON.stringify(data))
  })
  assert.equal((await call('GET', '/api/couple/status')).body.enabled, true)
  const input = { style: 'realistic', userImage: photo.toString('base64') }
  assert.ok(JSON.stringify(input).length > 8192, 'the upload must exceed the regular JSON body limit')
  assert.equal((await call('POST', '/api/couple', input)).status, 404)
  await call('POST', '/api/session', {})
  assert.equal((await call('POST', '/api/couple', input)).status, 409)
  await call('POST', '/api/session/portrait', { description: '短髮' })
  assert.equal((await call('POST', '/api/couple', { ...input, style: 'unknown' })).status, 400)
  assert.equal((await call('POST', '/api/couple', { ...input, userImage: 'invalid' })).status, 400)
  const result = await call('POST', '/api/couple', input)
  assert.equal(result.status, 200)
  assert.equal(result.body.type, 'image/webp')
  assert.equal((await sharp(Buffer.from(result.body.image, 'base64')).metadata()).format, 'webp')
  assert.equal((await call('POST', '/api/couple', { ...input, userImage: 'A'.repeat(2 * 1024 * 1024) })).status, 413)
})
