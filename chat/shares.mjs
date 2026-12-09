import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { GetItemCommand, QueryCommand, TransactWriteItemsCommand } from '@aws-sdk/client-dynamodb'
import { ChatError } from './session.mjs'

const day = 24 * 60 * 60 * 1000
const digest = text => createHash('sha256').update(text).digest('hex')
const ownerKey = (owner, id) => ({ pk: { S: 'OWNER#' + digest(owner) }, sk: { S: 'TURN#' + id } })
const publicKey = token => ({ pk: { S: 'LINK#' + digest(token) }, sk: { S: 'PUBLIC' } })

function conflict(error) {
  return error.name === 'TransactionConflictException' || (error.name === 'TransactionCanceledException' &&
    error.CancellationReasons?.some(r => ['ConditionalCheckFailed', 'TransactionConflict'].includes(r.Code)))
}

export function turnShares(client, TableName, baseUrl) {
  const base = new URL(baseUrl)
  if (base.protocol !== 'https:' || !base.pathname.endsWith('/')) throw Error('分享網址需要 HTTPS 且結尾為 /。')
  async function read(owner, id) {
    const { Item } = await client.send(new GetItemCommand({ TableName, Key: ownerKey(owner, id), ConsistentRead: true }))
    return Item
  }
  function link(item) {
    if (!item || Number(item.expiresAt.N) <= Date.now()) return null
    return { requestId: item.sk.S.slice(5), linkId: digest(item.token.S), label: item.label.S,
      url: new URL(item.token.S, base).href, expiresAt: Number(item.expiresAt.N) }
  }
  return {
    async current(owner, id) { return link(await read(owner, id)) },
    async list(owner) {
      const result = []
      let cursor
      do {
        const page = await client.send(new QueryCommand({ TableName, ConsistentRead: true, ExclusiveStartKey: cursor,
          KeyConditionExpression: 'pk = :owner', ExpressionAttributeValues: { ':owner': ownerKey(owner, '').pk } }))
        for (const item of page.Items) {
          const share = link(item)
          if (share) result.push(share)
        }
        cursor = page.LastEvaluatedKey
      } while (cursor)
      return result.sort((a, b) => b.expiresAt - a.expiresAt)
    },
    async create(owner, id, turn) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const existing = link(await read(owner, id))
        if (existing) return existing
        const now = Date.now()
        const expiry = now + day
        const times = { expiresAt: { N: String(expiry) }, ttl: { N: String(Math.ceil(expiry / 1000)) } }
        const token = randomBytes(32).toString('base64url')
        const management = { ...ownerKey(owner, id), ...times, createdAt: { N: String(now) }, token: { S: token },
          label: { S: Array.from(turn.text).slice(0, 42).join('') } }
        try {
          await client.send(new TransactWriteItemsCommand({ TransactItems: [
            { Put: { TableName, Item: management, ConditionExpression: 'attribute_not_exists(pk) OR expiresAt <= :now',
              ExpressionAttributeValues: { ':now': { N: String(now) } } } },
            { Put: { TableName, Item: { ...publicKey(token), ...times, prompt: { S: turn.text }, reply: { S: turn.reply } },
              ConditionExpression: 'attribute_not_exists(pk)' } }
          ] }))
          return link(management)
        } catch (error) {
          if (!conflict(error)) throw error
          await wait(30 * (attempt + 1))
        }
      }
      throw new ChatError(409, '分享狀態正在更新，請重新開啟。')
    },
    async revoke(owner, id, linkId) {
      if (!/^[a-f0-9]{64}$/.test(linkId)) throw new ChatError(400, '分享識別碼無效。')
      const record = await read(owner, id)
      if (!record || digest(record.token.S) !== linkId) return
      try {
        await client.send(new TransactWriteItemsCommand({ TransactItems: [
          { Delete: { TableName, Key: ownerKey(owner, id), ConditionExpression: '#t = :token',
            ExpressionAttributeNames: { '#t': 'token' }, ExpressionAttributeValues: { ':token': record.token } } },
          { Delete: { TableName, Key: publicKey(record.token.S) } }
        ] }))
      } catch (error) {
        if (!conflict(error)) throw error
        const current = await read(owner, id)
        if (current?.token.S === record.token.S) throw new ChatError(409, '請再試一次撤銷連結。')
      }
    },
    close() { client.destroy() }
  }
}
