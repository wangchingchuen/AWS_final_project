import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import sharp from 'sharp'
import { createApp } from '../server.mjs'
import { createPortraitService } from '../chat/portrait.mjs'
import { jsonCall, testSocketPath } from './chat-checks.mjs'

test('上傳自己的伴侶照片：重新編碼、移除 EXIF、套用為肖像，拒絕非圖片', async t => {
  const objects = new Map()
  const images = { exists: id => objects.has(id), put: (id, image) => objects.set(id, image), read: id => objects.get(id) }
  const portraits = createPortraitService(images, () => { throw Error('should not generate') })
  const app = await createApp({ ONLYYOU_DB_PATH: ':memory:', ONLYYOU_CHAT_PROVIDER: 'mock' }, { portraits })
  const socketPath = testSocketPath()
  app.listen(socketPath)
  await once(app, 'listening')
  t.after(() => new Promise(resolve => app.close(resolve)))
  const session = randomUUID()
  const send = jsonCall(socketPath)
  const call = (method, path, data) => send(method, path, session, data)

  const photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#c88' } })
    .jpeg().withExif({ IFD0: { Artist: 'someone' } }).toBuffer()
  assert.ok((await sharp(photo).metadata()).exif)
  await call('POST', '/api/session', {})
  const result = await call('POST', '/api/session/portrait/upload', { image: photo.toString('base64') })
  assert.equal(result.status, 200)
  assert.equal(result.body.portrait.uploaded, true)
  const stored = objects.get(result.body.portrait.id)
  assert.equal(stored.type, 'image/webp')
  const meta = await sharp(stored.bytes).metadata()
  assert.equal(meta.exif, undefined)
  assert.ok(meta.width <= 768 && meta.height <= 1024)

  // The same photo again keeps the same portrait.
  const again = await call('POST', '/api/session/portrait/upload', { image: photo.toString('base64') })
  assert.equal(again.body.portrait.id, result.body.portrait.id)
  assert.equal(objects.size, 1)

  for (const image of [Buffer.from('not an image').toString('base64'), '***', 42]) {
    assert.equal((await call('POST', '/api/session/portrait/upload', { image })).status, 400)
  }
  assert.equal((await send('POST', '/api/session/portrait/upload', randomUUID(), { image: photo.toString('base64') })).status, 404)
})
