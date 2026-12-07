import { dynamoClient, ensureTable } from '../chat/dynamo.mjs'

const cloud = process.argv.includes('--aws')
const { DYNAMODB_TABLE, DYNAMODB_ENDPOINT } = process.env
if (!DYNAMODB_TABLE || (!cloud && !DYNAMODB_ENDPOINT) || (cloud && DYNAMODB_ENDPOINT)) {
  throw Error('請指定 DYNAMODB_TABLE。本機建表需指定 DYNAMODB_ENDPOINT。雲端建表時移除端點並加上 --aws。')
}
const client = dynamoClient()
try {
  await ensureTable(client, DYNAMODB_TABLE)
  console.log('資料表已就緒：', DYNAMODB_TABLE)
} finally {
  client.destroy()
}
