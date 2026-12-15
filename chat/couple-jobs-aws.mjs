import { DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb'
import { S3Client, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { SQSClient, DeleteMessageCommand, ReceiveMessageCommand, SendMessageCommand } from '@aws-sdk/client-sqs'
import { createCoupleJobs } from './couple-jobs.mjs'

export function awsCoupleJobs(env, portraits, credentials, fetchModel = fetch) {
  // The App and Worker may share a separate job table with TTL on expiresAt.
  const table = env.ONLYYOU_COUPLE_TABLE?.trim() || env.DYNAMODB_TABLE
  if (!table || !env.ONLYYOU_COUPLE_BUCKET || !env.ONLYYOU_COUPLE_QUEUE_URL) {
    throw Error('非同步合照需要 ONLYYOU_COUPLE_TABLE 或 DYNAMODB_TABLE，並設定 ONLYYOU_COUPLE_BUCKET 和 ONLYYOU_COUPLE_QUEUE_URL。')
  }
  const options = { region: env.AWS_REGION || 'us-east-1' }
  const dynamo = new DynamoDBClient(options)
  const s3 = new S3Client(options)
  const sqs = new SQSClient(options)
  const bucket = env.ONLYYOU_COUPLE_BUCKET
  const queueUrl = env.ONLYYOU_COUPLE_QUEUE_URL
  const key = (room, id) => ({ pk: { S: room }, sk: { S: 'COUPLE#' + id } })
  const inputKey = id => 'couple/input/' + id
  const resultKey = id => 'couple/result/' + id + '.webp'
  const jobs = {
    async create(job) {
      await dynamo.send(new PutItemCommand({ TableName: table,
        Item: { ...key(job.room, job.id), version: { N: '0' }, expiresAt: { N: String(job.expiresAt) },
          payload: { S: JSON.stringify(job) } },
        ConditionExpression: 'attribute_not_exists(pk)' }))
    },
    async read(room, id) {
      const { Item } = await dynamo.send(new GetItemCommand({ TableName: table,
        Key: key(room, id), ConsistentRead: true }))
      return Item && JSON.parse(Item.payload.S)
    },
    async replace(job, expectedVersion) {
      const next = { ...job, version: expectedVersion + 1 }
      try {
        await dynamo.send(new PutItemCommand({ TableName: table,
          Item: { ...key(job.room, job.id), version: { N: String(next.version) },
            expiresAt: { N: String(job.expiresAt) }, payload: { S: JSON.stringify(next) } },
          ConditionExpression: '#version = :expected',
          ExpressionAttributeNames: { '#version': 'version' },
          ExpressionAttributeValues: { ':expected': { N: String(expectedVersion) } }
        }))
        return true
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false
        throw error
      }
    },
    close() { dynamo.destroy() }
  }
  async function readObject(Key) {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key }))
    return Buffer.from(await object.Body.transformToByteArray())
  }
  const objects = {
    putInput: (id, bytes) => s3.send(new PutObjectCommand({ Bucket: bucket,
      Key: inputKey(id), Body: bytes, ContentType: 'application/octet-stream', ServerSideEncryption: 'AES256' })),
    readInput: id => readObject(inputKey(id)),
    deleteInput: id => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: inputKey(id) })),
    async existsResult(id) {
      try { await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: resultKey(id) })); return true }
      catch (error) {
        if (error.$metadata?.httpStatusCode === 404) return false
        throw error
      }
    },
    putResult: (id, bytes) => s3.send(new PutObjectCommand({ Bucket: bucket,
      Key: resultKey(id), Body: bytes, ContentType: 'image/webp', ServerSideEncryption: 'AES256' })),
    readResult: id => readObject(resultKey(id)),
    close() { s3.destroy() }
  }
  const queue = {
    send: job => sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify(job) })),
    async receive() {
      const response = await sqs.send(new ReceiveMessageCommand({ QueueUrl: queueUrl,
        MaxNumberOfMessages: 1, WaitTimeSeconds: 20, VisibilityTimeout: 120,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'] }))
      return response.Messages?.[0]
    },
    delete: message => sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle })),
    close() { sqs.destroy() }
  }
  return { ...createCoupleJobs({ jobs, objects, queue, portraits, credentials, fetchModel }), queue }
}
