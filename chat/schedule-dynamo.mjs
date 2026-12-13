
import {
  GetItemCommand,
  QueryCommand,
  ScanCommand,
  UpdateItemCommand,
  TransactWriteItemsCommand
} from '@aws-sdk/client-dynamodb'

import { dynamoClient } from './dynamo.mjs'
import { ChatError } from './session.mjs'
import { ScheduleStatus } from './schedule.mjs'

// DynamoDB AttributeValue helpers
const S = value => ({ S: String(value) })
const N = value => ({ N: String(value) })

const key = (pk, sk) => ({
  pk: S(pk),
  sk: S(sk)
})

const jobKey = id =>
  key('JOB#' + id, 'META')

const roomKey = (roomId, id) =>
  key('ROOM#' + roomId, 'JOB#' + id)

// Convert DynamoDB Item to schedule object
function decode(item) {
  return {
    id: item.id.S,
    roomId: item.roomId.S,
    text: item.text.S,
    scheduledAt: Number(item.scheduledAt.N),
    createdAt: Number(item.createdAt.N),
    status: item.status.S,
    deliveredAt: item.deliveredAt?.N
      ? Number(item.deliveredAt.N)
      : null
  }
}

function encode(job) {
  return {
    ...roomKey(job.roomId, job.id),

    kind: S('SCHEDULE'),
    id: S(job.id),
    roomId: S(job.roomId),
    text: S(job.text),
    scheduledAt: N(job.scheduledAt),
    createdAt: N(job.createdAt),
    status: S(job.status),

    deliveredAt: job.deliveredAt == null
      ? { NULL: true }
      : N(job.deliveredAt)
  }
}

export class DynamoScheduleStore {

  constructor(TableName, client = dynamoClient()) {

    if (!TableName) {
      throw Error('Schedule table name is required')
    }

    this.TableName = TableName
    this.client = client
  }

  // 1. Find an existing job by its unique ID
  async getById(id) {

    const { Item: meta } = await this.client.send(
      new GetItemCommand({
        TableName: this.TableName,
        Key: jobKey(id),
        ConsistentRead: true
      })
    )

    if (!meta) return null

    const { Item } = await this.client.send(
      new GetItemCommand({
        TableName: this.TableName,
        Key: roomKey(meta.roomId.S, id),
        ConsistentRead: true
      })
    )

    if (!Item) {
      throw Error('Schedule record is incomplete')
    }

    return decode(Item)
  }

  // Verify an idempotent retry
  matchExisting(existing, job) {

    if (
      existing.roomId !== job.roomId ||
      existing.text !== job.text ||
      existing.scheduledAt !== job.scheduledAt
    ) {
      throw new ChatError(
        409,
        '此排程識別碼已被使用。'
      )
    }

    return existing
  }

  // 2. Create schedule with idempotency protection
  async create(job) {

    const existing = await this.getById(job.id)

    if (existing) {
      return this.matchExisting(existing, job)
    }

    if (job.scheduledAt <= job.createdAt) {
      throw new ChatError(
        400,
        '請選擇未來的排程時間。'
      )
    }

    try {

      await this.client.send(
        new TransactWriteItemsCommand({
          TransactItems: [

            // Global unique request ID
            {
              Put: {
                TableName: this.TableName,

                Item: {
                  ...jobKey(job.id),
                  kind: S('SCHEDULE_META'),
                  roomId: S(job.roomId)
                },

                ConditionExpression:
                  'attribute_not_exists(pk)'
              }
            },

            // Actual schedule data
            {
              Put: {
                TableName: this.TableName,
                Item: encode(job),

                ConditionExpression:
                  'attribute_not_exists(pk)'
              }
            }
          ]
        })
      )

      return job

    } catch (error) {

      // Another App may have created the same job
      // while this request was running.
      if (
        error.name === 'TransactionCanceledException' ||
        error.name === 'TransactionConflictException'
      ) {

        const existing = await this.getById(job.id)

        if (existing) {
          return this.matchExisting(existing, job)
        }
      }

      throw error
    }
  }

  // 3. List schedules belonging to one room
  async list(roomId) {

    const jobs = []
    let cursor

    do {

      const result = await this.client.send(
        new QueryCommand({
          TableName: this.TableName,
          ConsistentRead: true,

          KeyConditionExpression:
            'pk = :room AND begins_with(sk, :job)',

          ExpressionAttributeValues: {
            ':room': S('ROOM#' + roomId),
            ':job': S('JOB#')
          },

          ExclusiveStartKey: cursor
        })
      )

      for (const item of result.Items ?? []) {
        jobs.push(decode(item))
      }

      cursor = result.LastEvaluatedKey

    } while (cursor)

    return jobs.sort(
      (a, b) => a.scheduledAt - b.scheduledAt
    )
  }

  // 4. Cancel a pending schedule
  async cancel(roomId, id) {

    try {

      await this.client.send(
        new UpdateItemCommand({
          TableName: this.TableName,
          Key: roomKey(roomId, id),

          UpdateExpression:
            'SET #status = :cancelled',

          ConditionExpression:
            '#status = :pending',

          ExpressionAttributeNames: {
            '#status': 'status'
          },

          ExpressionAttributeValues: {
            ':pending': S(ScheduleStatus.PENDING),
            ':cancelled': S(ScheduleStatus.CANCELLED)
          }
        })
      )

      return true

    } catch (error) {

      if (
        error.name ===
        'ConditionalCheckFailedException'
      ) {
        return false
      }

      throw error
    }
  }

  // 5. Find all due pending schedules
  async findDue(now = Date.now()) {

    const jobs = []
    let cursor

    do {

      const result = await this.client.send(
        new ScanCommand({
          TableName: this.TableName,

          FilterExpression:
            '#kind = :kind AND ' +
            '#status = :pending AND ' +
            'scheduledAt <= :now',

          ExpressionAttributeNames: {
            '#kind': 'kind',
            '#status': 'status'
          },

          ExpressionAttributeValues: {
            ':kind': S('SCHEDULE'),
            ':pending': S(ScheduleStatus.PENDING),
            ':now': N(now)
          },

          ExclusiveStartKey: cursor
        })
      )

      for (const item of result.Items ?? []) {
        jobs.push(decode(item))
      }

      cursor = result.LastEvaluatedKey

    } while (cursor)

    return jobs.sort(
      (a, b) => a.scheduledAt - b.scheduledAt
    )
  }

  // 6. Atomically deliver one schedule
  async deliver(job, now = Date.now()) {

    try {

      await this.client.send(
        new UpdateItemCommand({
          TableName: this.TableName,

          Key: roomKey(job.roomId, job.id),

          UpdateExpression:
            'SET #status = :delivered, ' +
            'deliveredAt = :now',

          ConditionExpression:
            '#status = :pending AND ' +
            'scheduledAt <= :now',

          ExpressionAttributeNames: {
            '#status': 'status'
          },

          ExpressionAttributeValues: {
            ':pending': S(ScheduleStatus.PENDING),
            ':delivered': S(ScheduleStatus.DELIVERED),
            ':now': N(now)
          }
        })
      )

      return true

    } catch (error) {

      // Already delivered, cancelled or not yet due
      if (
        error.name ===
        'ConditionalCheckFailedException'
      ) {
        return false
      }

      throw error
    }
  }

  // 7. Execute all due schedules
  async runOnce(now = Date.now()) {

    const jobs = await this.findDue(now)

    let delivered = 0

    for (const job of jobs) {
      if (await this.deliver(job, now)) {
        delivered++
      }
    }

    return delivered
  }

  // 8. Return delivered messages in existing API format
  async listMessages(roomId) {

    const jobs = await this.list(roomId)

    return jobs
      .filter(job =>
        job.status === ScheduleStatus.DELIVERED
      )
      .map(job => ({
        scheduleId: job.id,
        roomId: job.roomId,
        text: job.text,
        createdAt: job.deliveredAt
      }))
      .sort((a, b) =>
        a.createdAt - b.createdAt ||
        a.scheduleId.localeCompare(b.scheduleId)
      )
  }

  // 9. Close DynamoDB client
  close() {
    this.client.destroy()
  }
}
