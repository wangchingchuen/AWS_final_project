import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import {
  AthenaClient, StartQueryExecutionCommand, GetQueryExecutionCommand,
  GetQueryResultsCommand, StopQueryExecutionCommand
} from '@aws-sdk/client-athena'
import { ChatError } from './session.mjs'

const dayMs = 86400000
const taipeiDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10)

export function weeklyReports(bucket, store, {
  s3 = new S3Client({}), athena = new AthenaClient({}), now = Date.now
} = {}) {
  const pending = new Map()
  async function aggregate(snapshot, from, to, signal) {
    const { QueryExecutionId } = await athena.send(new StartQueryExecutionCommand({
      WorkGroup: 'onlyyou-weekly', QueryExecutionContext: { Database: 'onlyyou_analytics' },
      QueryString: `SELECT chat_day, count(*) FROM weekly_turns WHERE snapshot = '${snapshot}'
        AND chat_day BETWEEN '${from}' AND '${to}' GROUP BY chat_day`
    }), { abortSignal: signal })
    try {
      for (;;) {
        const { QueryExecution } = await athena.send(new GetQueryExecutionCommand({ QueryExecutionId }), { abortSignal: signal })
        const state = QueryExecution.Status.State
        if (state === 'SUCCEEDED') break
        if (state === 'FAILED' || state === 'CANCELLED') throw Error('Athena ' + state)
        await wait(350, undefined, { signal })
      }
      const { ResultSet } = await athena.send(new GetQueryResultsCommand({ QueryExecutionId }), { abortSignal: signal })
      return new Map(ResultSet.Rows.slice(1).map(({ Data }) => [Data[0].VarCharValue, Number(Data[1].VarCharValue)]))
    } finally {
      if (signal.aborted) await athena.send(new StopQueryExecutionCommand({ QueryExecutionId }),
        { abortSignal: AbortSignal.timeout(3000) }).catch(() => {})
    }
  }

  async function generate(room, owner, revision, dates, cacheKey, signal) {
    try {
      const cached = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: cacheKey }), { abortSignal: signal })
      return JSON.parse(await cached.Body.transformToString())
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 404) throw error
    }

    // Each immutable run has its own projected Glue partition, even across concurrent app instances.
    const snapshot = owner + '_' + randomUUID()
    let page = 0
    for await (const times of store.turnTimes(room, signal)) {
      const lines = times.map(taipeiDay).filter(day => day >= dates[0] && day <= dates[6])
      if (!lines.length) continue
      await s3.send(new PutObjectCommand({
        Bucket: bucket, Key: `input/${snapshot}/${page++}.txt.gz`,
        Body: gzipSync(lines.join('\n') + '\n'), ContentType: 'application/gzip'
      }), { abortSignal: signal })
    }
    // A changed revision means the paginated read may span two commits. Re-read with a fresh key.
    if ((await store.read(room, 'SESSION'))?.version !== revision) return null
    const counts = await aggregate(snapshot, dates[0], dates[6], signal)
    const days = dates.map(date => ({ date, turns: counts.get(date) ?? 0 }))
    const report = { days, activeDays: days.filter(day => day.turns > 0).length,
      totalTurns: days.reduce((sum, day) => sum + day.turns, 0), timeZone: 'Asia/Taipei' }
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: cacheKey,
      Body: JSON.stringify(report), ContentType: 'application/json' }), { abortSignal: signal })
    return report
  }

  return {
    async get(account, room) {
      const owner = createHash('sha256').update(JSON.stringify([account, room])).digest('hex')
      const signal = AbortSignal.timeout(60000)
      for (let attempt = 0; attempt < 2; attempt++) {
        const session = await store.read(room, 'SESSION')
        if (!session || session.owner !== account) throw new ChatError(403, '無法讀取這個帳號的週報。')
        const end = now()
        const dates = Array.from({ length: 7 }, (_, i) => taipeiDay(end - (6 - i) * dayMs))
        const key = `cache/${owner}/${dates[6]}-${session.version}.json`
        if (!pending.has(key)) {
          pending.set(key, generate(room, owner, session.version, dates, key, signal).finally(() => pending.delete(key)))
        }
        const report = await pending.get(key)
        if (report) return report
      }
      throw new ChatError(409, '對話剛有更新，請再讀取一次週報。')
    },
    close() { s3.destroy(); athena.destroy() }
  }
}
