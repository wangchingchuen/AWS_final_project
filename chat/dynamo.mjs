import {
  CreateTableCommand, DescribeTableCommand, DynamoDBClient, GetItemCommand, QueryCommand,
  TransactWriteItemsCommand, waitUntilTableExists
} from '@aws-sdk/client-dynamodb'

export function dynamoClient(env = process.env) {
  const options = { region: env.AWS_REGION || 'us-east-1' }
  if (env.DYNAMODB_ENDPOINT) {
    const url = new URL(env.DYNAMODB_ENDPOINT)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw Error('本機 DynamoDB 端點必須是 localhost。')
    options.endpoint = url.href
    options.credentials = { accessKeyId: 'local', secretAccessKey: 'local' }
  }
  return new DynamoDBClient(options)
}

export async function ensureTable(client, TableName) {
  try {
    await client.send(new CreateTableCommand({
      TableName, BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: ['pk', 'sk'].map(AttributeName => ({ AttributeName, AttributeType: 'S' })),
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }]
    }))
  } catch (error) {
    if (error.name !== 'ResourceInUseException') throw error
  }
  await waitUntilTableExists({ client, maxWaitTime: 120 }, { TableName })
  const { Table } = await client.send(new DescribeTableCommand({ TableName }))
  for (const [name, type] of [['pk', 'HASH'], ['sk', 'RANGE']]) {
    if (!Table.KeySchema.some(k => k.AttributeName === name && k.KeyType === type) ||
        !Table.AttributeDefinitions.some(k => k.AttributeName === name && k.AttributeType === 'S')) {
      throw Error('現有資料表的主鍵與 OnlyYou 資料設計不符。')
    }
  }
}

export function dynamoStore(TableName, client = dynamoClient()) {
  const key = (id, kind) => ({ pk: { S: id }, sk: { S: kind } })
  return {
    async read(id, kind) {
      const { Item } = await client.send(new GetItemCommand({ TableName, Key: key(id, kind), ConsistentRead: true }))
      return Item && JSON.parse(Item.payload.S)
    },
    async *turnTimes(room, signal) {
      let cursor
      do {
        const page = await client.send(new QueryCommand({
          TableName, ConsistentRead: true, ExclusiveStartKey: cursor,
          KeyConditionExpression: 'pk = :room AND begins_with(sk, :turn)',
          ExpressionAttributeValues: { ':room': { S: room }, ':turn': { S: 'TURN#' } },
          ProjectionExpression: 'payload'
        }), { abortSignal: signal })
        yield page.Items.map(item => JSON.parse(item.payload.S).at)
        cursor = page.LastEvaluatedKey
      } while (cursor)
    },
    claim(account, room, expected, session) {
      return this.commit(room, expected, session, undefined, account)
    },
    async commit(id, expected, session, turn, claimFor) {
      const put = {
        TableName, Item: { ...key(id, 'SESSION'), rev: { N: String(session.version) }, payload: { S: JSON.stringify(session) } },
        ConditionExpression: 'attribute_not_exists(pk)'
      }
      if (expected > 0) {
        put.ConditionExpression = '#rev = :expected'
        put.ExpressionAttributeNames = { '#rev': 'rev' }
        put.ExpressionAttributeValues = { ':expected': { N: String(expected) } }
      }
      const TransactItems = [{ Put: put }]
      if (claimFor) TransactItems.push({ Put: {
        TableName, Item: { ...key(claimFor, 'ROOM'), payload: { S: JSON.stringify(id) } },
        ConditionExpression: 'attribute_not_exists(pk)'
      } })
      if (turn) TransactItems.push({ Put: {
        TableName, Item: { ...key(id, 'TURN#' + turn.requestId), payload: { S: JSON.stringify(turn) } },
        ConditionExpression: 'attribute_not_exists(pk)'
      } })
      try {
        await client.send(new TransactWriteItemsCommand({ TransactItems }))
        return true
      } catch (error) {
        if (error.name === 'TransactionConflictException') return false
        if (error.name === 'TransactionCanceledException' &&
            error.CancellationReasons?.some(r => ['ConditionalCheckFailed', 'TransactionConflict'].includes(r.Code))) return false
        throw error
      }
    },
    close() { client.destroy() }
  }
}
