import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkFailover } from './chat-checks.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sqliteStore } from '../chat/sqlite.mjs'
import { chat } from '../chat/session.mjs'

test('兩台 App 共用本機資料庫，停止一台後驗證已確認訊息', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'onlyyou-chat-'))
  try {
    await t.test('HTTP、設定、並行寫入、重送與程序重啟', sub => checkFailover(sub, {
      DYNAMODB_TABLE: '', DYNAMODB_ENDPOINT: '', ONLYYOU_DB_PATH: join(dir, 'test.sqlite')
    }))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('訊息離開最近 120 則後，仍能核對並安全重送', async () => {
  const store = sqliteStore(':memory:')
  const id = randomUUID()
  const first = { requestId: randomUUID(), message: '第一輪對話' }
  try {
    const original = await chat(store, id, first, 0)
    for (let n = 0; n < 60; n++) await chat(store, id, { message: '第 ' + (n + 2) + ' 輪' }, 0)
    const replay = await chat(store, id, first, 0)
    assert.equal(replay.reply, original.reply)
    assert.equal(replay.session.messages.length, 120)
    assert.equal(replay.session.messages.some(row => row.requestId === first.requestId), false)
    assert.equal(replay.session.version, 61)
    // One point per turn, capped at eight a day.
    assert.equal(replay.session.affinity, 20)
    assert.equal(store.read(id, 'TURN#' + first.requestId).text, first.message)
  } finally { store.close() }
})
