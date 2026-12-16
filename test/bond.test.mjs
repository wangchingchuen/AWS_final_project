import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { sqliteStore } from '../chat/sqlite.mjs'
import { chat, openSession, updatePartner } from '../chat/session.mjs'
import { gain, unlocks } from '../chat/bond.mjs'
import { requireStyle } from '../chat/couple.mjs'
import { memoryAlbum } from '../chat/memories.mjs'

const day = 86_400_000
// Noon in Taipei on consecutive days.
const noon = n => Date.UTC(2026, 11, 1 + n, 4)

async function chatDays(store, id, days, perDay, generateReply) {
  let last
  for (let d = 0; d < days; d++) {
    for (let n = 0; n < perDay; n++) {
      last = await chat(store, id, { message: '第 ' + d + ' 天第 ' + n + ' 句' }, 0, generateReply, () => noon(d) + n)
    }
  }
  return last
}

test('好感度每輪加 1，每天最多 8 點，台北換日後重新計算', async () => {
  const store = sqliteStore(':memory:')
  const id = randomUUID()
  try {
    assert.equal((await openSession(store, id, { affinity: 99 })).affinity, 12)
    let result = await chatDays(store, id, 1, 10)
    assert.equal(result.session.affinity, 20)
    assert.equal(result.session.affinityToday, 8)
    // 23:59 and 00:01 Taipei time fall on different days.
    assert.deepEqual(gain({ affinity: 20, affinityDay: '2026-12-01', affinityToday: 8 }, Date.UTC(2026, 11, 1, 15, 59)),
      { affinity: 20, affinityDay: '2026-12-01', affinityToday: 8 })
    assert.equal(gain({ affinity: 20, affinityDay: '2026-12-01', affinityToday: 8 }, Date.UTC(2026, 11, 1, 16, 1)).affinity, 21)
    result = await chatDays(store, id, 2, 8)
    assert.equal(result.session.affinity, 28)
    assert.equal(gain({ affinity: 100, affinityDay: 'x', affinityToday: 0 }, noon(0)).affinity, 100)
  } finally { store.close() }
})

test('滿分至少要聊 11 天；解鎖限定合照、回憶相簿與戀人模式', async () => {
  const store = sqliteStore(':memory:')
  const id = randomUUID()
  const seen = []
  const generateReply = partner => { seen.push(partner); return '我一直都在等你，好想抱抱你。' }
  try {
    await openSession(store, id, {})
    await updatePartner(store, id, { name: '沈曜', bio: '夜貓子', tone: '溫柔', nickname: '小星星' })
    let session = (await chatDays(store, id, 4, 8, generateReply)).session
    assert.equal(session.affinity, 44)
    assert.throws(() => requireStyle(session, 'starry'), { status: 403 })
    requireStyle(session, 'realistic')
    await assert.rejects(memoryAlbum(session), { status: 403 })

    session = (await chatDays(store, id, 1, 6, generateReply)).session
    assert.equal(session.affinity, unlocks.couplePhoto)
    requireStyle(session, 'starry')

    session = (await chatDays(store, id, 4, 8, generateReply)).session
    assert.ok(session.affinity >= unlocks.memories && session.affinity < 100)
    assert.ok(seen.every(partner => !partner.lover))

    session = (await chatDays(store, id, 3, 8, generateReply)).session
    assert.equal(session.affinity, 100)
    await chat(store, id, { message: '我回來了' }, 0, generateReply, () => noon(30))
    assert.equal(seen.at(-1).lover, true)
    assert.equal(seen.at(-1).nickname, '小星星')

    // Without a model, the mock reply uses the nickname, or 寶貝 by default.
    await updatePartner(store, id, { name: '沈曜', bio: '夜貓子', tone: '溫柔' })
    assert.match((await chat(store, id, { message: '嗨' }, 0, undefined, () => noon(31))).reply, /^寶貝，/)
  } finally { store.close() }
})

test('回憶相簿挑出最甜的五句，模型失敗時改用關鍵字排序', async () => {
  const lines = ['今天天氣不錯。', '我一直在等你。', '記得吃飯。', '好想抱抱你，晚安。', '我愛你。', '辛苦了，我在。', '明天見。', '想你了。']
  const messages = lines.flatMap(text => [{ text: '嗨', mine: true }, { text, at: 1 }])
  const session = { partner: { name: '沈曜' }, affinity: 80, messages }
  const album = await memoryAlbum(session, async (partner, given, count) => {
    assert.equal(partner.name, '沈曜')
    assert.equal(count, 5)
    assert.deepEqual(given, lines)
    return [4, 1]
  })
  assert.deepEqual(album.lines.map(l => l.text).slice(0, 2), ['我愛你。', '我一直在等你。'])
  assert.equal(album.lines.length, 5)
  assert.equal(new Set(album.lines.map(l => l.text)).size, 5)
  const fallback = await memoryAlbum(session, async () => { throw Error('down') })
  assert.ok(fallback.lines.map(l => l.text).includes('好想抱抱你，晚安。'))
  assert.ok(!fallback.lines.map(l => l.text).includes('今天天氣不錯。'))
  assert.equal((await memoryAlbum({ ...session, messages: messages.slice(0, 4) })).lines.length, 2)
})
