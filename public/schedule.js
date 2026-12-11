
/**
 * OnlyYou — Member 4
 * Backend schedule client
 */

// 建立或沿用尚未確認的排程請求
export function prepareScheduleRequest(
  pending,
  text,
  scheduledAt,
  makeId
) {
  // 重送時必須保留原本的請求內容
  if (pending) return pending

  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 500
  ) {
    throw Error('請輸入有效的排程訊息。')
  }

  if (
    !Number.isSafeInteger(scheduledAt) ||
    scheduledAt <= Date.now()
  ) {
    throw Error('請選擇未來的排程時間。')
  }

  return {
    requestId: makeId(),
    text: text.trim(),
    scheduledAt
  }
}

// 合併本機及後端排程訊息
export function combineScheduleMessages(
  localMessages,
  cloudMessages
) {
  const unique = new Map()

  for (const message of cloudMessages) {
    unique.set(message.scheduleId, {
      scheduleId: message.scheduleId,
      text: message.text,
      at: message.createdAt
    })
  }

  return [
    ...localMessages,
    ...unique.values()
  ].sort((a, b) =>
    (a.at ?? 0) - (b.at ?? 0)
  )
}

// 建立獨立的排程 API Client
export function createScheduleClient({
  request,
  onSnapshot = () => {}
}) {
  let queue = Promise.resolve()
  let refreshing = null
  let initialized = false

  const seen = new Set()

  // 將操作依序執行，避免舊的同步結果
  // 覆蓋剛建立或取消的排程
  function enqueue(operation) {
    const result = queue.then(operation)

    queue = result.catch(() => {})

    return result
  }

  function refresh() {
    if (refreshing) return refreshing

    refreshing = enqueue(async () => {
      const [scheduleResult, messageResult] =
        await Promise.all([
          request('/api/schedules', 'GET'),
          request('/api/scheduled-messages', 'GET')
        ])

      const jobs = scheduleResult.jobs
      const messages = messageResult.messages

      if (
        !Array.isArray(jobs) ||
        !Array.isArray(messages)
      ) {
        throw Error('排程資料格式錯誤。')
      }

      const newMessages = []

      for (const message of messages) {
        if (seen.has(message.scheduleId)) {
          continue
        }

        seen.add(message.scheduleId)

        // 第一次同步只載入歷史訊息
        // 不重新朗讀之前的訊息
        if (initialized) {
          newMessages.push(message)
        }
      }

      initialized = true

      const snapshot = {
        jobs,
        messages,
        newMessages
      }

      onSnapshot(snapshot)

      return snapshot

    }).finally(() => {
      refreshing = null
    })

    return refreshing
  }

  function create(body) {
    return enqueue(() =>
      request('/api/schedules', 'POST', body)
    )
  }

  function cancel(id) {
    return enqueue(() =>
      request(
        '/api/schedules/' +
        encodeURIComponent(id),
        'DELETE'
      )
    )
  }

  return {
    refresh,
    create,
    cancel
  }
}
