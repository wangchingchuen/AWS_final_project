import sharp from 'sharp'
import { setTimeout as wait } from 'node:timers/promises'
import { ChatError } from './session.mjs'
import { lockedStyles, styleUnlocked } from './bond.mjs'
import { generatedImage, imageModel } from './portrait.mjs'

const maxUploadBytes = 1024 * 1024
const maxResultBytes = 2 * 1024 * 1024
const referenceSize = 448 // Workers AI requires each input image to be smaller than 512 x 512.
export const prompts = {
  realistic: 'Create a single photorealistic portrait of the two adults in the reference images together. Image 0 is the first person and image 1 is their companion. Keep each person recognizable, including their own facial features, hairstyle, skin tone and clothing cues. Show both people from the waist up, standing close with relaxed, affectionate smiles in the same scene. Contemporary editorial photography, a softly lit garden at golden hour, natural skin texture, realistic fabric, gentle depth of field, coherent perspective and shadows, warm refined colors. Compose both faces clearly within one landscape frame.',
  starry: 'Create a single romantic photorealistic portrait of the two adults in the reference images on a starlit date. Image 0 is the first person and image 1 is their companion. Keep each person recognizable, including their own facial features, hairstyle, skin tone and clothing cues. Show both people from the waist up, sitting close on a quiet hilltop at night, sharing a soft blanket and looking at each other with tender smiles. A brilliant Milky Way and a few shooting stars fill the deep blue sky, warm fairy lights glow beside them, gentle rim light on their faces, cinematic film photography, coherent perspective and shadows. Compose both faces clearly within one landscape frame.',
  chibi: 'Create a single charming chibi manga illustration of the two people in the reference images together. Image 0 is the first character and image 1 is their companion. Keep their distinctive hairstyles, facial features, skin tones and clothing colors recognizable. Show both as full-body characters with cute two-and-a-half-head proportions, large expressive eyes and a playful affectionate pose in the same scene. Clean expressive line art, soft cel shading, pastel colors, tiny flowers and warm afternoon light in a garden. Compose both characters clearly within one landscape frame.'
}

export function requireStyle(session, style) {
  if (!styleUnlocked(session, style)) throw new ChatError(403, '好感度達到 ' + lockedStyles[style] + ' 才能解鎖這個合照風格。')
}

export function mockCoupleFetch(env = process.env) {
  const delay = Number(env.MOCK_COUPLE_DELAY_MS ?? 5000)
  if (!Number.isFinite(delay) || delay < 0) throw Error('MOCK_COUPLE_DELAY_MS 必須為非負數。')
  const image = sharp({ create: { width: 1024, height: 768, channels: 3, background: '#e4bacd' } })
    .webp({ quality: 70 }).toBuffer()
  return async () => {
    await wait(delay)
    return Response.json({ result: { image: (await image).toString('base64') } })
  }
}

export function uploadedImage(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxUploadBytes / 3) * 4 ||
      value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new ChatError(400, '請上傳有效的照片。')
  }
  const bytes = Buffer.from(value, 'base64')
  if (!bytes.length || bytes.length > maxUploadBytes) throw new ChatError(413, '照片處理後仍過大，請換一張。')
  return bytes
}

export async function referenceImage(bytes, source) {
  try {
    const { data, info } = await sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'error' })
      .rotate().resize({ width: referenceSize, height: referenceSize, fit: 'inside', withoutEnlargement: true })
      .png().toBuffer({ resolveWithObject: true })
    if (info.width < 64 || info.height < 64) throw Error('image too small')
    return new Blob([new Uint8Array(data)], { type: 'image/png' })
  } catch {
    throw new ChatError(source === 'user' ? 400 : 503,
      source === 'user' ? '無法讀取照片，請改用 JPG、PNG 或 WebP。' : '角色肖像暫時無法讀取。')
  }
}

export async function renderCouplePhoto({ accountId, token }, { user, partner, style }, fetchModel = fetch) {
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !token) throw new ChatError(503, 'AI 合照服務尚未完成設定。')
  if (!Object.hasOwn(prompts, style)) throw new ChatError(400, '請選擇真人或 Q 版。')
  const form = new FormData()
  form.set('prompt', prompts[style])
  form.set('input_image_0', user, 'user.png')
  form.set('input_image_1', partner, 'partner.png')
  form.set('width', '1024')
  form.set('height', '768')
  const response = await fetchModel('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/run/' + imageModel, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
    redirect: 'error', signal: AbortSignal.timeout(45000)
  })
  const generated = await generatedImage(response)
  try {
    for (const quality of [90, 80, 70]) {
      const bytes = await sharp(generated.bytes, { limitInputPixels: 20_000_000, failOn: 'error' })
        .rotate().resize({ width: 1024, height: 768, fit: 'inside', withoutEnlargement: true })
        .webp({ quality, effort: 4 }).toBuffer()
      if (bytes.length <= maxResultBytes) return { bytes, type: 'image/webp' }
    }
  } catch {
    throw new ChatError(502, '生圖服務未回傳可用的合照。')
  }
  throw new ChatError(502, '合照圖片過大，請稍後再試。')
}

export function createCoupleService(portraits, credentials, fetchModel = fetch) {
  const busy = new Set()
  return {
    async create(store, sessionId, input) {
      const session = await store.read(sessionId, 'SESSION')
      if (!session) throw new ChatError(404, '找不到聊天室。')
      if (!session.portrait?.id) throw new ChatError(409, '請先到伴侶設定生成角色肖像。')
      if (!Object.hasOwn(prompts, input?.style)) throw new ChatError(400, '請選擇真人或 Q 版。')
      requireStyle(session, input.style)
      const user = uploadedImage(input.userImage)
      if (busy.has(sessionId) || busy.size >= 3) throw new ChatError(429, '合照正在生成，請稍後再試。')
      busy.add(sessionId)
      try {
        const partner = await portraits.read(session.portrait.id)
        const [userImage, partnerImage] = await Promise.all([
          referenceImage(user, 'user'), referenceImage(partner.bytes, 'partner')
        ])
        return await renderCouplePhoto(await credentials.read(), {
          user: userImage, partner: partnerImage, style: input.style
        }, fetchModel)
      } finally { busy.delete(sessionId) }
    }
  }
}
