import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb'
import { dynamoClient, ensureTable } from '../chat/dynamo.mjs'
import { checkFailover } from './chat-checks.mjs'

test('兩台 App 共用 DynamoDB Local，停止一台後驗證已確認訊息', async t => {
  const env = {
    DYNAMODB_TABLE: 'OnlyYouTest-' + randomUUID(),
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://127.0.0.1:8001'
  }
  const client = dynamoClient(env)
  try {
    await ensureTable(client, env.DYNAMODB_TABLE)
    try { await checkFailover(t, env) }
    finally { await client.send(new DeleteTableCommand({ TableName: env.DYNAMODB_TABLE })) }
  } finally { client.destroy() }
})
