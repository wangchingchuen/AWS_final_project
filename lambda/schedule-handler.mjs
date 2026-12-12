
import { DynamoScheduleStore } from '../chat/schedule-dynamo.mjs'
import { dynamoClient } from '../chat/dynamo.mjs'

let store

export async function handler() {

  const tableName =
    process.env.ONLYYOU_SCHEDULE_TABLE

  if (!tableName) {
    throw Error(
      'ONLYYOU_SCHEDULE_TABLE is not configured'
    )
  }

  // Reuse the DynamoDB client between invocations
  store ??= new DynamoScheduleStore(
    tableName,
    dynamoClient()
  )

  const now = Date.now()

  const delivered = await store.runOnce(now)

  const result = {
    status: 'ok',
    delivered,
    executedAt: new Date(now).toISOString()
  }

  console.log(JSON.stringify(result))

  return result
}
