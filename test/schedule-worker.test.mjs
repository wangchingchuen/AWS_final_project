
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { createSchedule } from '../chat/schedule.mjs'
import { ScheduleStore } from '../chat/schedule-store.mjs'
import { ScheduleWorker } from '../chat/schedule-worker.mjs'

const NOW = 1796915660089
const DUE = NOW + 60000

function setup(t) {
  const store = new ScheduleStore()
  const worker = new ScheduleWorker(store)

  t.after(() => {
    worker.stop()
    store.close()
  })

  return { store, worker }
}

function makeJob(roomId = randomUUID()) {
  return createSchedule(roomId, {
    text: '晚安，今天也辛苦了！',
    scheduledAt: DUE
  }, NOW)
}

// T1：未到期不執行
test('Worker 不執行未到期排程', t => {
  const { store, worker } = setup(t)

  const job = makeJob()
  store.create(job)

  assert.equal(worker.runOnce(NOW), 0)
  assert.equal(worker.listMessages(job.roomId).length, 0)
  assert.equal(store.list(job.roomId)[0].status, 'pending')
})

// T2：到期後保存訊息
test('Worker 正確執行到期排程', t => {
  const { store, worker } = setup(t)

  const job = makeJob()
  store.create(job)

  assert.equal(worker.runOnce(DUE), 1)

  const messages = worker.listMessages(job.roomId)

  assert.equal(messages.length, 1)
  assert.equal(messages[0].text, job.text)
  assert.equal(messages[0].scheduleId, job.id)

  assert.equal(
    store.list(job.roomId)[0].status,
    'delivered'
  )
})

// T3：重複執行
test('Worker 重複執行不產生重複訊息', t => {
  const { store, worker } = setup(t)

  const job = makeJob()
  store.create(job)

  assert.equal(worker.runOnce(DUE), 1)
  assert.equal(worker.runOnce(DUE + 1000), 0)
  assert.equal(worker.runOnce(DUE + 2000), 0)

  assert.equal(
    worker.listMessages(job.roomId).length,
    1
  )
})

// T4：取消排程
test('Worker 不執行已取消的排程', t => {
  const { store, worker } = setup(t)

  const job = makeJob()
  store.create(job)

  assert.equal(store.cancel(job.roomId, job.id), true)
  assert.equal(worker.runOnce(DUE), 0)

  assert.equal(
    worker.listMessages(job.roomId).length,
    0
  )

  assert.equal(
    store.list(job.roomId)[0].status,
    'cancelled'
  )
})

// T5：聊天室隔離
test('不同聊天室的排程訊息互相隔離', t => {
  const { store, worker } = setup(t)

  const jobA = makeJob()
  const jobB = makeJob()

  store.create(jobA)
  store.create(jobB)

  assert.equal(worker.runOnce(DUE), 2)

  assert.equal(
    worker.listMessages(jobA.roomId)[0].scheduleId,
    jobA.id
  )

  assert.equal(
    worker.listMessages(jobB.roomId)[0].scheduleId,
    jobB.id
  )

  assert.equal(
    worker.listMessages(randomUUID()).length,
    0
  )
})

// T6：Transaction 失敗復原
test('訊息寫入失敗時 Transaction 正確 rollback', t => {
  const { store, worker } = setup(t)

  const job = makeJob()
  store.create(job)

  // 模擬資料庫寫入失敗
  store.db.exec(`
    CREATE TRIGGER simulate_insert_failure
    BEFORE INSERT ON scheduled_messages
    BEGIN
      SELECT RAISE(ABORT, 'simulated insert failure');
    END;
  `)

  // 預期 Worker 執行失敗
  assert.throws(
    () => worker.runOnce(DUE),
    /simulated insert failure/
  )

  // 確認排程狀態已復原
  assert.equal(
    store.list(job.roomId)[0].status,
    'pending'
  )

  assert.equal(
    store.list(job.roomId)[0].deliveredAt,
    null
  )

  assert.equal(
    worker.listMessages(job.roomId).length,
    0
  )

  // 移除故障，測試能否重新執行
  store.db.exec(`
    DROP TRIGGER simulate_insert_failure;
  `)

  assert.equal(worker.runOnce(DUE + 1000), 1)

  assert.equal(
    worker.listMessages(job.roomId).length,
    1
  )
})

// T7：兩個 Worker 共用資料庫
test('兩個 Worker 共用資料庫不重複傳送', () => {
  const dir = mkdtempSync(
    join(tmpdir(), 'onlyyou-workers-')
  )

  const filename = join(dir, 'schedule.sqlite')

  let storeA
  let storeB

  try {
    storeA = new ScheduleStore(filename)
    storeB = new ScheduleStore(filename)

    const workerA = new ScheduleWorker(storeA)
    const workerB = new ScheduleWorker(storeB)

    const job = makeJob()
    storeA.create(job)

    const resultA = workerA.runOnce(DUE)
    const resultB = workerB.runOnce(DUE)

    assert.equal(resultA + resultB, 1)

    assert.equal(
      workerA.listMessages(job.roomId).length,
      1
    )

    assert.equal(
      workerB.listMessages(job.roomId).length,
      1
    )

  } finally {
    storeA?.close()
    storeB?.close()

    rmSync(dir, {
      recursive: true,
      force: true
    })
  }
})

// T8：重新啟動後執行到期排程
test('重新啟動後仍能處理已到期排程', () => {
  const dir = mkdtempSync(
    join(tmpdir(), 'onlyyou-restart-')
  )

  const filename = join(dir, 'schedule.sqlite')

  let store
  const job = makeJob()

  try {
    store = new ScheduleStore(filename)
    store.create(job)

    // 模擬伺服器關閉
    store.close()
    store = null

    // 模擬重新啟動
    store = new ScheduleStore(filename)

    const worker = new ScheduleWorker(store)

    assert.equal(
      worker.runOnce(DUE + 10000),
      1
    )

    assert.equal(
      worker.listMessages(job.roomId).length,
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

// T9：真正的背景自動執行
test('Worker 啟動後自動執行到期排程', async t => {
  const store = new ScheduleStore()
  const worker = new ScheduleWorker(store, 50)

  t.after(() => {
    worker.stop()
    store.close()
  })

  const now = Date.now()

  const job = createSchedule(randomUUID(), {
    text: '背景自動排程測試',
    scheduledAt: now + 200
  }, now)

  store.create(job)
  worker.start()

  // 最多等待兩秒，檢查訊息是否已保存
  const deadline = Date.now() + 2000

  while (
    worker.listMessages(job.roomId).length === 0 &&
    Date.now() < deadline
  ) {
    await sleep(50)
  }

  assert.equal(
    worker.listMessages(job.roomId).length,
    1
  )

  assert.equal(
    store.list(job.roomId)[0].status,
    'delivered'
  )
})
