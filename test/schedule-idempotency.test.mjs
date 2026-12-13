
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSchedule } from '../chat/schedule.mjs'
import { ScheduleStore } from '../chat/schedule-store.mjs'
import { ScheduleWorker } from '../chat/schedule-worker.mjs'
import { scheduleApi } from '../chat/schedule-api.mjs'

const NOW = 1797000000000
const DUE = NOW + 60000

function setup(t) {

  const scheduleStore = new ScheduleStore()
  const scheduleWorker =
    new ScheduleWorker(scheduleStore)

  const roomId = randomUUID()
  const secondRoom = randomUUID()
  const requestId = randomUUID()

  const body = {
    requestId,
    text: '晚安，今天也辛苦了！',
    scheduledAt: DUE
  }

  const context = {
    identity: { account: 'test-account' },
    accountRoom: roomId,

    store: {
      async read(id, kind) {
        if (
          kind === 'SESSION' &&
          [roomId, secondRoom].includes(id)
        ) {
          return { messages: [] }
        }

        return null
      }
    },

    scheduleStore,
    scheduleWorker,
    now: NOW
  }

  const create = (changes = {}, extra = {}) =>
    scheduleApi({
      ...context,
      method: 'POST',
      path: '/api/schedules',

      readBody: async () => ({
        ...body,
        ...changes
      }),

      ...extra
    })

  t.after(() => {
    scheduleWorker.stop()
    scheduleStore.close()
  })

  return {
    create,
    roomId,
    secondRoom,
    requestId,
    scheduleStore,
    scheduleWorker
  }
}

// T1：使用前端提供的 Request ID
test('Idempotency：保留 Request ID', async t => {

  const { create, requestId } = setup(t)

  const { job } = await create()

  assert.equal(job.id, requestId)
})

// T2：相同請求重送
test('Idempotency：相同請求只建立一筆', async t => {

  const {
    create,
    roomId,
    scheduleStore
  } = setup(t)

  const first = await create()

  const second = await create(
    {},
    { now: NOW + 1000 }
  )

  assert.deepEqual(first.job, second.job)

  assert.equal(
    scheduleStore.list(roomId).length,
    1
  )
})

// T3：相同 ID、不同內容
test('Idempotency：拒絕相同 ID 的不同文字', async t => {

  const { create } = setup(t)

  await create()

  await assert.rejects(
    () => create({ text: '不同的訊息' }),
    { status: 409 }
  )
})

// T4：相同 ID、不同排程時間
test('Idempotency：拒絕相同 ID 的不同時間', async t => {

  const { create } = setup(t)

  await create()

  await assert.rejects(
    () => create({
      scheduledAt: DUE + 60000
    }),
    { status: 409 }
  )
})

// T5：跨聊天室 ID 衝突
test('Idempotency：不同聊天室不能重用相同 ID', async t => {

  const {
    create,
    roomId,
    secondRoom,
    scheduleStore
  } = setup(t)

  await create()

  await assert.rejects(
    () => create(
      {},
      { accountRoom: secondRoom }
    ),
    { status: 409 }
  )

  assert.equal(
    scheduleStore.list(roomId).length,
    1
  )

  assert.equal(
    scheduleStore.list(secondRoom).length,
    0
  )
})

// T6：已到期排程重送
test('Idempotency：已傳送後重送仍回傳原排程', async t => {

  const {
    create,
    roomId,
    scheduleWorker
  } = setup(t)

  const first = await create()

  assert.equal(
    scheduleWorker.runOnce(DUE),
    1
  )

  const second = await create(
    {},
    { now: DUE + 1000 }
  )

  assert.equal(second.job.id, first.job.id)
  assert.equal(second.job.status, 'delivered')
  assert.equal(second.job.deliveredAt, DUE)

  assert.equal(
    scheduleWorker.runOnce(DUE + 2000),
    0
  )

  assert.equal(
    scheduleWorker.listMessages(roomId).length,
    1
  )
})

// T7：已取消排程重送
test('Idempotency：已取消排程不會重新建立', async t => {

  const {
    create,
    roomId,
    scheduleStore
  } = setup(t)

  const { job } = await create()

  assert.equal(
    scheduleStore.cancel(roomId, job.id),
    true
  )

  const result = await create()

  assert.equal(
    result.job.status,
    'cancelled'
  )

  assert.equal(
    scheduleStore.list(roomId).length,
    1
  )
})

// T8：禁止利用重送機制建立過期排程
test('Idempotency：拒絕新的過期排程', async t => {

  const {
    create,
    roomId,
    scheduleStore
  } = setup(t)

  await assert.rejects(
    () => create({
      scheduledAt: NOW - 1000
    }),
    { status: 400 }
  )

  assert.equal(
    scheduleStore.list(roomId).length,
    0
  )
})

// T9：非法 UUID
test('Idempotency：拒絕非法 Request ID', async t => {

  const { create } = setup(t)

  await assert.rejects(
    () => create({
      requestId: 'invalid-id'
    }),
    { status: 400 }
  )
})

// T10：相容沒有 Request ID 的舊請求
test('Idempotency：未提供 ID 時仍可建立排程', async t => {

  const { create } = setup(t)

  const { job: first } = await create({
    requestId: undefined
  })

  const { job: second } = await create({
    requestId: undefined
  })

  assert.ok(first.id)
  assert.ok(second.id)
  assert.notEqual(first.id, second.id)
})

// T11：多個 API 請求重送
test('Idempotency：多次 API 請求只建立一筆', async t => {

  const {
    create,
    roomId,
    requestId,
    scheduleStore
  } = setup(t)

  const results = await Promise.all(
    Array.from(
      { length: 10 },
      () => create()
    )
  )

  for (const result of results) {
    assert.equal(
      result.job.id,
      requestId
    )
  }

  assert.equal(
    scheduleStore.list(roomId).length,
    1
  )
})

// T12：資料庫重啟後仍能辨認重送
test('Idempotency：重啟後仍保留請求識別碼', () => {

  const dir = mkdtempSync(
    join(tmpdir(), 'onlyyou-idempotency-')
  )

  const filename = join(dir, 'schedule.sqlite')

  const roomId = randomUUID()

  const body = {
    requestId: randomUUID(),
    text: '重啟測試',
    scheduledAt: DUE
  }

  let store

  try {

    store = new ScheduleStore(filename)

    const first = store.create(
      createSchedule(roomId, body, NOW)
    )

    store.close()
    store = null

    store = new ScheduleStore(filename)

    const second = store.create(
      createSchedule(
        roomId,
        body,
        NOW + 1000
      )
    )

    assert.deepEqual(first, second)

    assert.equal(
      store.list(roomId).length,
      1
    )

  } finally {

    store?.close()

    rmSync(dir, {
      recursive: true,
      force: true
    })
  }
})
