import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb'
import { dynamoClient, dynamoStore, ensureTable } from '../chat/dynamo.mjs'
import { connectAccount, roomStore } from '../chat/accounts.mjs'
import { chat } from '../chat/session.mjs'
import { checkFailover } from './chat-checks.mjs'

test('兩台 App 共用 DynamoDB Local，停止一台後驗證已確認訊息', async t => {
  const env = {
    DYNAMODB_TABLE: 'OnlyYouTest-' + randomUUID(),
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://127.0.0.1:8001'
  }
  const client = dynamoClient(env)
  try {
    await ensureTable(client, env.DYNAMODB_TABLE)
    try {
      await checkFailover(t, env)
      await t.test('兩個帳號並行連結同一訪客時，只有一個取得原對話', async () => {
        const store = dynamoStore(env.DYNAMODB_TABLE, client)
        const guest = randomUUID()
        const receipt = await chat(roomStore(store), guest, { message: '舊對話' }, 0)
        const users = ['ACCOUNT#' + randomUUID(), 'ACCOUNT#' + randomUUID()]
        const results = await Promise.allSettled(users.map(user => connectAccount(store, user, guest)))
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
        assert.equal(results.find(r => r.status === 'rejected').reason.status, 409)
        const winner = users[results.findIndex(r => r.status === 'fulfilled')]
        assert.equal(await store.read(winner, 'ROOM'), guest)
        assert.equal((await roomStore(store, winner).read(guest, 'TURN#' + receipt.requestId)).text, '舊對話')
        assert.equal(await roomStore(store).commit(guest, receipt.session.version, receipt.session), false)
        await assert.rejects(roomStore(store).read(guest, 'SESSION'), { status: 403 })
      })
    }
    finally { await client.send(new DeleteTableCommand({ TableName: env.DYNAMODB_TABLE })) }
  } finally { client.destroy() }
})
