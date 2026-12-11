
import { ChatError, identifier } from './session.mjs'
import { createSchedule } from './schedule.mjs'

// 判斷是否屬於排程 API
export function isSchedulePath(path) {
  return (
    path === '/api/schedules' ||
    path.startsWith('/api/schedules/') ||
    path === '/api/scheduled-messages'
  )
}

// 處理排程 API
export async function scheduleApi({
  method,
  path,
  identity,
  accountRoom,
  store,
  scheduleStore,
  scheduleWorker,
  readBody,
  now = Date.now()
}) {

  // 1. 必須為登入使用者
  if (!identity?.account) {
    throw new ChatError(
      401,
      '請先登入使用雲端排程。'
    )
  }

  // 2. 確認服務已啟用
  if (!scheduleStore || !scheduleWorker) {
    throw new ChatError(
      503,
      '雲端排程尚未啟用。'
    )
  }

  // 3. 驗證聊天室 ID
  const roomId = identifier(accountRoom)

  // 沿用既有 roomStore 的 owner 驗證
  const session = await store.read(
    roomId,
    'SESSION'
  )

  if (!session) {
    throw new ChatError(
      404,
      '找不到聊天室。'
    )
  }

  // 4. 建立排程，支援 Idempotency
  if (
    path === '/api/schedules' &&
    method === 'POST'
  ) {

    const body = await readBody()

    // 先驗證資料格式
    // 是否為已到期的重送請求由 Store 判斷
    const candidate = createSchedule(
      roomId,
      body,
      now,
      { allowPast: true }
    )

    // 必須回傳資料庫中的實際排程
    // 而不是直接回傳新建立的 candidate
    const job = await scheduleStore.create(
      candidate
    )

    return { job }
  }

  // 5. 查詢目前聊天室排程
  if (
    path === '/api/schedules' &&
    method === 'GET'
  ) {

    const jobs = await scheduleStore.list(
      roomId
    )

    return { jobs }
  }

  // 6. 取消排程
  if (
    path.startsWith('/api/schedules/') &&
    method === 'DELETE'
  ) {

    const id = identifier(
      path.slice('/api/schedules/'.length)
    )

    const cancelled =
      await scheduleStore.cancel(roomId, id)

    if (!cancelled) {
      throw new ChatError(
        409,
        '找不到可取消的排程。'
      )
    }

    return {
      id,
      cancelled: true
    }
  }

  // 7. 查詢已傳送的排程訊息
  if (
    path === '/api/scheduled-messages' &&
    method === 'GET'
  ) {

    const messages =
      await scheduleWorker.listMessages(roomId)

    return { messages }
  }

  throw new ChatError(
    405,
    '不支援此排程操作。'
  )
}
