
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createSchedule,
  isScheduleDue
} from '../chat/schedule.mjs'

import {
  ScheduleStore
} from '../chat/schedule-store.mjs'

// 固定測試時間，避免測試受到實際時間影響
const NOW = 1796915660089

// 建立測試用排程
function makeJob(roomId = randomUUID()) {
  return createSchedule(roomId, {
    text: '晚安，今天也辛苦了！',
    scheduledAt: NOW + 60000
  }, NOW)
}

// Test 1：建立合法排程
test('建立合法排程', () => {
  const roomId = randomUUID()
  const job = makeJob(roomId)

  assert.equal(job.roomId, roomId)
  assert.equal(job.status, 'pending')
  assert.equal(job.deliveredAt, null)
  assert.equal(job.scheduledAt, NOW + 60000)
  assert.ok(job.id)
})

// Test 2：拒絕空白訊息
test('拒絕空白排程訊息', () => {
  assert.throws(() => {
    createSchedule(randomUUID(), {
      text: '   ',
      scheduledAt: NOW + 60000
    }, NOW)
  })
})

// Test 3：拒絕超過 500 字的訊息
test('拒絕超過長度限制的訊息', () => {
  assert.throws(() => {
    createSchedule(randomUUID(), {
      text: 'A'.repeat(501),
      scheduledAt: NOW + 60000
    }, NOW)
  })
})

// Test 4：拒絕過期時間
test('拒絕過去的排程時間', () => {
  assert.throws(() => {
    createSchedule(randomUUID(), {
      text: '測試訊息',
      scheduledAt: NOW - 1000
    }, NOW)
  })
})

// Test 5：判斷排程是否到期
test('正確判斷排程到期時間', () => {
  const job = makeJob()

  assert.equal(isScheduleDue(job, NOW), false)

  assert.equal(
    isScheduleDue(job, NOW + 60000),
    true
  )
})

// Test 6：儲存與查詢排程
test('SQLite 建立與查詢排程', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const job = makeJob()

  store.create(job)

  const jobs = store.list(job.roomId)

  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].id, job.id)
  assert.equal(jobs[0].text, job.text)
})

// Test 7：不同聊天室資料隔離
test('不同聊天室的排程互相隔離', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const roomA = randomUUID()
  const roomB = randomUUID()

  store.create(makeJob(roomA))
  store.create(makeJob(roomB))

  assert.equal(store.list(roomA).length, 1)
  assert.equal(store.list(roomB).length, 1)

  assert.equal(
    store.list(roomA)[0].roomId,
    roomA
  )
})

// Test 8：查詢到期排程
test('只查詢已到期的 pending 排程', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  store.create(makeJob())

  assert.equal(store.findDue(NOW).length, 0)

  assert.equal(
    store.findDue(NOW + 60000).length,
    1
  )
})

// Test 9：防止重複標記傳送
test('排程不能重複標記為已傳送', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const job = makeJob()

  store.create(job)

  const due = NOW + 60000

  assert.equal(
    store.markDelivered(job.id, due),
    true
  )

  assert.equal(
    store.markDelivered(job.id, due),
    false
  )

  assert.equal(
    store.list(job.roomId)[0].status,
    'delivered'
  )
})

// Test 10：防止提前傳送
test('未到期排程不能標記為已傳送', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const job = makeJob()

  store.create(job)

  assert.equal(
    store.markDelivered(job.id, NOW),
    false
  )
})

// Test 11：取消排程
test('取消排程後不再列入到期工作', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const job = makeJob()

  store.create(job)

  assert.equal(
    store.cancel(job.roomId, job.id),
    true
  )

  assert.equal(
    store.findDue(NOW + 120000).length,
    0
  )

  assert.equal(
    store.markDelivered(job.id, NOW + 120000),
    false
  )
})

// Test 12：其他聊天室不能取消排程
test('禁止其他聊天室取消排程', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const job = makeJob()

  store.create(job)

  assert.equal(
    store.cancel(randomUUID(), job.id),
    false
  )

  assert.equal(
    store.list(job.roomId)[0].status,
    'pending'
  )
})

// Test 13：已傳送排程不能取消
test('已傳送的排程不能取消', t => {
  const store = new ScheduleStore()
  t.after(() => store.close())

  const job = makeJob()

  store.create(job)
  store.markDelivered(job.id, NOW + 60000)

  assert.equal(
    store.cancel(job.roomId, job.id),
    false
  )
})

// Test 14：資料持久化
test('關閉並重開資料庫後排程仍然存在', () => {
  const dir = mkdtempSync(
    join(tmpdir(), 'onlyyou-schedule-')
  )

  const filename = join(dir, 'schedule.sqlite')
  const job = makeJob()

  let store

  try {
    // 第一次開啟資料庫
    store = new ScheduleStore(filename)
    store.create(job)
    store.close()
    store = null

    // 模擬重新啟動
    store = new ScheduleStore(filename)

    const jobs = store.list(job.roomId)

    assert.equal(jobs.length, 1)
    assert.equal(jobs[0].id, job.id)
    assert.equal(jobs[0].status, 'pending')

  } finally {
    store?.close()

    rmSync(dir, {
      recursive: true,
      force: true
    })
  }
})