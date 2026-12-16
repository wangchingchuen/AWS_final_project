import { randomUUID } from 'node:crypto'
import { ChatError, identifier } from './session.mjs'
import { prompts, requireStyle, uploadedImage, referenceImage, renderCouplePhoto } from './couple.mjs'

const leaseMs = 110_000
const maxAttempts = 3

export function createCoupleJobs({ jobs, objects, queue, portraits, credentials, fetchModel = fetch, now = Date.now }) {
  async function submit(store, room, input) {
    const session = await store.read(room, 'SESSION')
    if (!session) throw new ChatError(404, '找不到聊天室。')
    if (!session.portrait?.id) throw new ChatError(409, '請先到伴侶設定生成角色肖像。')
    if (!Object.hasOwn(prompts, input?.style)) throw new ChatError(400, '請選擇真人或 Q 版。')
    requireStyle(session, input.style)
    const user = uploadedImage(input.userImage)
    const id = randomUUID()
    const createdAt = now()
    const job = {
      id, room, portraitId: session.portrait.id, style: input.style,
      status: 'queued', attempt: 0, createdAt, updatedAt: createdAt,
      expiresAt: Math.floor(createdAt / 1000) + 7 * 86400, version: 0
    }
    await objects.putInput(id, user)
    try {
      await jobs.create(job)
      await queue.send({ id, room })
    } catch (error) {
      const current = await jobs.read(room, id)
      if (current) await Promise.resolve(jobs.replace({ ...current, status: 'failed', updatedAt: now(), error: '無法提交合照工作。' }, current.version)).catch(() => {})
      await Promise.resolve(objects.deleteInput(id)).catch(() => {})
      throw error
    }
    return { id, status: 'queued', createdAt }
  }

  async function status(room, id) {
    identifier(id)
    const job = await jobs.read(room, id)
    if (!job) throw new ChatError(404, '找不到合照工作。')
    const result = { id, status: job.status, attempt: job.attempt, createdAt: job.createdAt, updatedAt: job.updatedAt }
    if (job.status === 'failed') result.error = job.error || '合照生成失敗，請重新提交。'
    if (job.status === 'completed') {
      const image = await objects.readResult(id)
      result.image = image.toString('base64')
      result.type = 'image/webp'
      result.completedAt = job.completedAt
    }
    return result
  }

  async function process({ id, room }, attempt) {
    identifier(id)
    identifier(room)
    const current = await jobs.read(room, id)
    if (!current || ['completed', 'failed'].includes(current.status)) return
    if (current.status === 'processing' && current.leaseUntil > now()) return false
    const claimId = randomUUID()
    const startedAt = now()
    const claimed = await jobs.replace({
      ...current, status: 'processing', attempt,
      claimId, leaseUntil: startedAt + leaseMs, updatedAt: startedAt
    }, current.version)
    if (!claimed) return false
    try {
      if (!await objects.existsResult(id)) {
        const [user, partner, secret] = await Promise.all([
          objects.readInput(id), portraits.read(current.portraitId), credentials.read()
        ])
        const [userImage, partnerImage] = await Promise.all([
          referenceImage(user, 'user'), referenceImage(partner.bytes, 'partner')
        ])
        const generated = await renderCouplePhoto(secret, {
          user: userImage, partner: partnerImage, style: current.style
        }, fetchModel)
        await objects.putResult(id, generated.bytes)
      }
      const latest = await jobs.read(room, id)
      if (latest?.claimId !== claimId) return false
      const saved = await jobs.replace({
        ...latest, status: 'completed', completedAt: now(), updatedAt: now(),
        claimId: null, leaseUntil: null
      }, latest.version)
      if (!saved) return false
      await Promise.resolve(objects.deleteInput(id)).catch(() => {})
    } catch (error) {
      if (attempt >= maxAttempts) {
        const latest = await jobs.read(room, id)
        if (latest?.claimId === claimId) {
          await jobs.replace({
            ...latest, status: 'failed', error: '合照生成失敗，請重新提交。',
            updatedAt: now(), claimId: null, leaseUntil: null
          }, latest.version)
        }
      }
      throw error
    }
  }

  return { submit, status, process, close() { jobs.close?.(); objects.close?.(); queue.close?.() } }
}
