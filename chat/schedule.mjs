
import { randomUUID } from 'node:crypto'
import { ChatError, identifier } from './session.mjs'

// 排程狀態
export const ScheduleStatus = Object.freeze({
  PENDING: 'pending',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled'
})

// 建立一筆新的排程資料
export function createSchedule(roomId, body, now = Date.now()) {
  const text = body?.text
  const scheduledAt = body?.scheduledAt

  // 驗證聊天室識別碼
  roomId = identifier(roomId)

  // 驗證訊息內容
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 500
  ) {
    throw new ChatError(400, '請輸入 1 到 500 字的排程訊息。')
  }

  // 驗證排程時間
  if (
    !Number.isSafeInteger(scheduledAt) ||
    scheduledAt <= now
  ) {
    throw new ChatError(400, '請選擇未來的排程時間。')
  }

  // 回傳新的排程物件
  return {
    id: randomUUID(),
    roomId,
    text: text.trim(),
    scheduledAt,
    createdAt: now,
    status: ScheduleStatus.PENDING,
    deliveredAt: null
  }
}

// 判斷排程是否已到期
export function isScheduleDue(job, now = Date.now()) {
  return (
    job.status === ScheduleStatus.PENDING &&
    job.scheduledAt <= now
  )
}