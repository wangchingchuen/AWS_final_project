
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { DynamoScheduleStore }
  from '../chat/schedule-dynamo.mjs'

import { createSchedule }
  from '../chat/schedule.mjs'

import {
  dynamoClient,
  ensureTable
} from '../chat/dynamo.mjs'

import {
  DeleteItemCommand
} from '@aws-sdk/client-dynamodb'

const tableName =
  process.env.ONLYYOU_SCHEDULE_TEST_TABLE

test(
  'DynamoDB：排程完整整合驗收',

  {
    skip: !tableName,
    timeout: 180000
  },

  async t => {

    // Prevent accidental use of existing production tables
    if (!/^onlyyou-schedule-test(?:-[a-z0-9-]+)?$/.test(
      tableName
    )) {
      throw Error('Only test schedule tables are allowed')
    }

    const client = dynamoClient()

    const store = new DynamoScheduleStore(
      tableName,
      client
    )

    const roomId = randomUUID()
    const otherRoom = randomUUID()

    const now = Date.now()

    const first = createSchedule(
      roomId,
      {
        requestId: randomUUID(),
        text: 'DynamoDB 測試訊息',
        scheduledAt: now + 60000
      },
      now
    )

    const second = createSchedule(
      roomId,
      {
        requestId: randomUUID(),
        text: '取消測試',
        scheduledAt: now + 120000
      },
      now
    )

    t.after(async () => {

      try {

        // Delete only the records created by this test
        for (const job of [first, second]) {

          const keys = [
            {
              pk: { S: 'JOB#' + job.id },
              sk: { S: 'META' }
            },
            {
              pk: { S: 'ROOM#' + roomId },
              sk: { S: 'JOB#' + job.id }
            },
            {
              pk: { S: 'ROOM#' + otherRoom },
              sk: { S: 'JOB#' + job.id }
            }
          ]

          for (const Key of keys) {
            await client.send(
              new DeleteItemCommand({
                TableName: tableName,
                Key
              })
            )
          }
        }

      } finally {
        store.close()
      }
    })

    await ensureTable(client, tableName)

    await t.test('建立與查詢排程', async () => {

      await store.create(first)
      await store.create(second)

      const jobs = await store.list(roomId)

      assert.equal(jobs.length, 2)

      assert.equal(
        jobs[0].status,
        'pending'
      )
    })

    await t.test('相同請求重送', async () => {

      const result = await store.create({
        ...first,
        createdAt: now + 1000
      })

      assert.deepEqual(result, first)

      assert.equal(
        (await store.list(roomId)).length,
        2
      )
    })

    await t.test('拒絕相同 ID 不同內容', async () => {

      await assert.rejects(
        () => store.create({
          ...first,
          text: '不同內容'
        }),
        { status: 409 }
      )
    })

    await t.test('聊天室隔離', async () => {

      assert.equal(
        (await store.list(otherRoom)).length,
        0
      )

      assert.equal(
        await store.cancel(otherRoom, first.id),
        false
      )

      await assert.rejects(
        () => store.create({
          ...first,
          roomId: otherRoom
        }),
        { status: 409 }
      )
    })

    await t.test('未到期排程不能執行', async () => {

      assert.equal(
        await store.deliver(first, now),
        false
      )
    })

    await t.test('取消排程', async () => {

      assert.equal(
        await store.cancel(roomId, second.id),
        true
      )
    })

    await t.test('查詢到期排程', async () => {

      const jobs = await store.findDue(
        now + 180000
      )

      assert.ok(
        jobs.some(job => job.id === first.id)
      )

      assert.ok(
        !jobs.some(job => job.id === second.id)
      )
    })

    await t.test('並行傳送只成功一次', async () => {

      const results = await Promise.all([
        store.deliver(first, now + 60000),
        store.deliver(first, now + 60000),
        store.deliver(first, now + 60000)
      ])

      assert.equal(
        results.filter(Boolean).length,
        1
      )
    })

    await t.test('取消的排程不會送出', async () => {

      assert.equal(
        await store.deliver(
          second,
          now + 180000
        ),
        false
      )
    })

    await t.test('已送達訊息格式', async () => {

      const messages =
        await store.listMessages(roomId)

      assert.equal(messages.length, 1)

      assert.equal(
        messages[0].scheduleId,
        first.id
      )

      assert.equal(
        messages[0].text,
        first.text
      )
    })

    await t.test('已送達排程不能取消', async () => {

      assert.equal(
        await store.cancel(roomId, first.id),
        false
      )
    })

    await t.test('過期重送仍取得原排程', async () => {

      const result = await store.create({
        ...first,
        createdAt: now + 180000
      })

      assert.equal(result.status, 'delivered')

      assert.equal(result.id, first.id)
    })
  }
)