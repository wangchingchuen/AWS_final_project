import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { gain, loverName, startingAffinity, unlocked } from './bond.mjs'

export const defaultPartner = { name: '沈曜', bio: '喜歡觀星的夜貓子，總記得你隨口說過的小事。', tone: '溫柔' }
const tones = ['溫柔', '俏皮', '沉穩']
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

export class ChatError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function identifier(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new ChatError(400, '請使用有效的 UUID v4 識別碼。')
  return value.toLowerCase()
}

function partnerSettings(person) {
  if (typeof person?.name !== 'string' || !person.name.trim() || person.name.length > 20 ||
      typeof person.bio !== 'string' || !person.bio.trim() || person.bio.length > 200 || !tones.includes(person.tone)) {
    throw new ChatError(400, '請確認角色名字、背景和語氣。')
  }
  const settings = { name: person.name.trim(), bio: person.bio.trim(), tone: person.tone }
  // How the partner sounds, used to shape the generated voice.
  const voiceStyle = optionalText(person.voiceStyle, 200, '聲音描述最多 200 字。')
  if (voiceStyle) settings.voiceStyle = voiceStyle
  // What the partner calls the user once they are lovers.
  const nickname = optionalText(person.nickname, 12, '暱稱最多 12 字。')
  if (nickname) settings.nickname = nickname
  return settings
}

function optionalText(value, limit, message) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > limit) throw new ChatError(400, message)
  return value.trim()
}

function mockReply(message, tone, lover) {
  if (lover) return lover + '，' + mockReply(message, tone)
  const busy = /累|忙|考|報告|壓力/.test(message)
  const miss = /想你|喜歡|愛你/.test(message)
  if (tone === '俏皮') return busy ? '辛苦啦！先休息五分鐘，我幫你的煩惱按暫停。' : '收到！這句我要偷偷收藏，等你下次來找我再拿出來。'
  if (tone === '沉穩') return busy ? '先把最急的一件事說給我聽。我們慢慢把它理清楚。' : '我聽到了。你願意的話，可以再多說一點。'
  if (busy) return '今天撐了很久吧。先坐下來喝口水，晚一點再想下一步，我陪你。'
  if (miss) return '其實我也在等你。能在今天聽見這句話，真好。'
  return '我在。聽你說話的時候，窗外的世界好像都安靜了一點。'
}

// A write succeeds only against the version read. Re-read after a competing App wins.
async function edit(store, id, transform) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.read(id, 'SESSION')
    const next = await transform(current)
    if (!next.change) return next.result
    next.change.version = (current?.version ?? 0) + 1
    if (await store.commit(id, current?.version ?? 0, next.change, next.turn)) return next.result
    await wait(10 + Math.random() * 10 * (attempt + 1))
  }
  throw new ChatError(503, '會話目前忙碌，請以相同識別碼重試。')
}

function initial(partner = defaultPartner, affinity = startingAffinity) {
  return { partner, affinity, messages: [], version: 0 }
}

export function openSession(store, id, seed) {
  const partner = partnerSettings(seed.partner ?? defaultPartner)
  const affinity = seed.affinity ?? startingAffinity
  if (!Number.isInteger(affinity) || affinity < 0 || affinity > 100) throw new ChatError(400, '好感度超出範圍。')
  // Affinity is earned on the server; a client seed cannot start a session above the default.
  return edit(store, id, current => {
    if (current) return { result: current }
    const change = initial(partner, Math.min(affinity, startingAffinity))
    return { change, result: change }
  })
}

export function updatePartner(store, id, input) {
  const partner = partnerSettings(input)
  return edit(store, id, current => {
    if (!current) throw new ChatError(404, '找不到會話。')
    const change = { ...current, partner }
    return { change, result: change }
  })
}

export function registerRoom(store, primary, room) {
  return edit(store, primary, current => {
    if (!current) throw new ChatError(409, '請先連結聊天室。')
    const rooms = current.rooms ?? []
    if (rooms.includes(room)) return { result: room }
    if (rooms.length >= 29) throw new ChatError(409, '最多可建立 30 個聊天室。')
    return { change: { ...current, rooms: [...rooms, room] }, result: room }
  })
}

export function savePortrait(store, id, portrait, previousId) {
  return edit(store, id, current => {
    if (!current) throw new ChatError(404, '找不到會話。')
    if (current.portrait?.id === portrait.id) return { result: current }
    if (current.portrait?.id !== previousId) throw new ChatError(409, '肖像已在其他頁面更新，請重新整理。')
    const change = { ...current, portrait }
    return { change, result: change }
  })
}

export async function chat(store, id, body, delay, generateReply, now = Date.now) {
  if (typeof body?.message !== 'string' || !body.message.trim() || body.message.length > 500) {
    throw new ChatError(400, '請輸入 1 到 500 字的訊息。')
  }
  const text = body.message.trim()
  const requestId = identifier(body.requestId ?? randomUUID())
  if (!generateReply && delay > 0) await wait(delay)
  let reply
  return edit(store, id, async current => {
    const receipt = await store.read(id, 'TURN#' + requestId)
    if (receipt) {
      if (receipt.text !== text) throw new ChatError(409, '此訊息識別碼已用於其他內容。')
      // The receipt may have appeared after "current" was read.
      return { result: { sessionId: id, requestId, reply: receipt.reply, session: await store.read(id, 'SESSION') } }
    }
    const session = current ?? initial()
    const tone = tones.includes(body.tone) ? body.tone : session.partner.tone
    // Concurrent sends use the conversation seen at submission. A commit retry reuses that answer.
    const lover = unlocked(session, 'lover')
    reply ??= generateReply
      ? await generateReply({ ...session.partner, tone, ...(lover && { lover: true, nickname: loverName(session.partner) }) }, session.messages, text)
      : mockReply(text, tone, lover && loverName(session.partner))
    const at = now()
    const turn = { requestId, text, reply, at }
    const messages = [...session.messages, { text, mine: true, requestId, at }, { text: reply, requestId, at }]
    const change = { ...session, ...gain(session, at), messages: messages.slice(-120) }
    return { change, turn, result: { sessionId: id, requestId, reply, session: change } }
  })
}
