import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// Only send synthetic chat messages. The team controls the EC2 stop independently.
export async function probe({ call, count, markAfter, pause = 500, mark = () => {} }) {
  const sessionId = randomUUID()
  const started = new Date().toISOString()
  const rows = []
  let markedAt
  for (let index = 0; index < count; index++) {
    if (index === markAfter) {
      markedAt = Date.now()
      mark()
    }
    const requestId = randomUUID()
    const message = 'OnlyYou 容錯測試 ' + (index + 1)
    const start = Date.now()
    const row = { requestId, message, start, phase: index < markAfter ? 'baseline' : 'fault-window' }
    try {
      const ack = await call('POST', '/api/chat', sessionId, { requestId, message })
      if (ack.requestId !== requestId || typeof ack.reply !== 'string') throw Error('回覆格式無效')
      row.reply = ack.reply
    } catch (error) { row.error = error.message }
    row.end = Date.now()
    rows.push(row)
    if (index + 1 < count) await wait(pause)
  }

  // Read back both sides of every acknowledged turn, including those outside the UI window.
  const acked = rows.filter(r => r.reply !== undefined)
  let verified = 0
  let unreadable = 0
  for (const row of acked) {
    try {
      const turn = await call('GET', '/api/chat/' + row.requestId, sessionId)
      row.retained = turn.requestId === row.requestId && turn.text === row.message && turn.reply === row.reply
      if (row.retained) verified++
    } catch (error) {
      row.readError = error.message
      if (error.status === 404) row.retained = false
      else unreadable++
    }
  }
  const faultWindow = rows.slice(markAfter)
  const errors = faultWindow.filter(r => r.reply === undefined)
  const baselineAcknowledgedTurns = acked.filter(r => r.phase === 'baseline').length
  const faultWindowAcknowledgedTurns = faultWindow.length - errors.length
  const firstFailure = errors[0]
  const recovered = firstFailure && faultWindow.slice(faultWindow.indexOf(firstFailure) + 1).find(r => r.reply !== undefined)
  return {
    started, sessionId, faultMarker: new Date(markedAt).toISOString(),
    passed: baselineAcknowledgedTurns > 0 && faultWindowAcknowledgedTurns > 0 && verified === acked.length,
    baselineAcknowledgedTurns, faultWindowAcknowledgedTurns,
    acknowledgedTurns: acked.length, verifiedTurns: verified, unreadableTurns: unreadable,
    retentionPercent: acked.length && !unreadable ? 100 * verified / acked.length : null,
    faultWindowRequests: faultWindow.length, faultWindowErrors: errors.length,
    faultWindowErrorPercent: 100 * errors.length / faultWindow.length,
    observedRecoveryMs: recovered ? recovered.end - firstFailure.start : null,
    rows
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [url, countArg = '30', markArg = '5'] = process.argv.slice(2)
  const count = Number(countArg)
  const markAfter = Number(markArg)
  if (!url || !Number.isInteger(count) || !Number.isInteger(markAfter) || markAfter < 1 || markAfter >= count) {
    throw Error('用法：node scripts/probe-chat.mjs <網站或 ALB 網址> [請求次數] [第幾次完成後停止一台 EC2]')
  }
  const call = async (method, path, id, body) => {
    const res = await fetch(new URL(path, url), {
      method, headers: { 'Content-Type': 'application/json', 'X-Session-Id': id },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
    })
    if (!res.ok) throw Object.assign(Error('HTTP ' + res.status), { status: res.status })
    return res.json()
  }
  const result = await probe({ call, count, markAfter, mark: () => console.error('故障觀測開始，請在 EC2 Console 停止指定的測試實例。') })
  console.log(JSON.stringify(result, null, 2))
  if (!result.passed) process.exitCode = 1
}
