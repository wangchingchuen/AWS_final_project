import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { ChatError, savePortrait } from './session.mjs'

export const imageModel = '@cf/black-forest-labs/flux-2-klein-4b'
const maxBytes = 8 * 1024 * 1024
const maxUploadBytes = 1536 * 1024

export async function renderPortrait({ accountId, token }, description, fetchModel = fetch) {
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !token) throw new ChatError(503, '肖像服務尚未完成設定。')
  const form = new FormData()
  form.set('prompt', 'Create a single fictional adult character portrait, head and shoulders, looking at the camera. Soft cinematic lighting, no lettering. Character description: ' + description)
  form.set('width', '768')
  form.set('height', '1024')
  const response = await fetchModel('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/run/' + imageModel, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
    redirect: 'error', signal: AbortSignal.timeout(90000)
  })
  return generatedImage(response)
}

export async function generatedImage(response) {
  if (response.status === 429) throw new ChatError(429, '生圖額度或速率已達限制，請稍後再試。')
  if (!response.ok) throw new ChatError(502, '生圖服務未能完成請求，請稍後再試。')
  let bytes
  if (response.headers.get('content-type')?.includes('json')) {
    const data = await response.json()
    const encoded = data.result?.image
    if (typeof encoded === 'string' && encoded.length <= Math.ceil(maxBytes / 3) * 4) bytes = Buffer.from(encoded, 'base64')
  } else {
    bytes = Buffer.from(await response.arrayBuffer())
  }
  if (bytes?.length > 0 && bytes.length <= maxBytes) {
    if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return { bytes, type: 'image/jpeg' }
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { bytes, type: 'image/png' }
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { bytes, type: 'image/webp' }
  }
  throw new ChatError(502, '生圖服務未回傳可用的圖片。')
}

// Re-encode an uploaded photo: this drops EXIF data such as location and rejects anything that is not an image.
export async function uploadedPortrait(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxUploadBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new ChatError(400, '請上傳 1.5 MB 以內的 JPG、PNG 或 WebP 照片。')
  }
  try {
    const { data, info } = await sharp(Buffer.from(value, 'base64'), { limitInputPixels: 30_000_000, failOn: 'error' })
      .rotate().resize({ width: 768, height: 1024, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 86 }).toBuffer({ resolveWithObject: true })
    if (info.width < 64 || info.height < 64) throw Error('too small')
    return { bytes: data, type: 'image/webp' }
  } catch {
    throw new ChatError(400, '無法讀取照片，請改用寬高至少 64 像素的 JPG、PNG 或 WebP。')
  }
}

export function createPortraitService(images, generate) {
  const busy = new Set()
  return {
    read: images.read,
    async create(store, sessionId, input) {
      const description = typeof input.description === 'string' ? input.description.trim() : ''
      if (!description || description.length > 400) throw new ChatError(400, '請輸入 1 到 400 字的外觀描述。')
      const current = await store.read(sessionId, 'SESSION')
      if (!current) throw new ChatError(404, '找不到會話。')
      const id = createHash('sha256').update([imageModel, sessionId, description].join('\0')).digest('hex')
      if (current.portrait?.id === id) return current
      if (busy.has(sessionId) || busy.size >= 3) throw new ChatError(429, '肖像正在生成，請稍後再試。')
      busy.add(sessionId)
      try {
        // A retry after an interrupted database write can reuse the completed S3 object.
        if (!await images.exists(id)) await images.put(id, await generate(description))
        return await savePortrait(store, sessionId, { id, description }, current.portrait?.id)
      } finally { busy.delete(sessionId) }
    },
    // Use the user's own photo as the partner portrait.
    async upload(store, sessionId, input) {
      const image = await uploadedPortrait(input?.image)
      const current = await store.read(sessionId, 'SESSION')
      if (!current) throw new ChatError(404, '找不到會話。')
      const id = createHash('sha256').update('upload\0' + sessionId + '\0').update(image.bytes).digest('hex')
      if (current.portrait?.id === id) return current
      if (!await images.exists(id)) await images.put(id, image)
      return savePortrait(store, sessionId, { id, description: '', uploaded: true }, current.portrait?.id)
    }
  }
}
