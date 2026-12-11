
import { DatabaseSync } from 'node:sqlite'
import { ChatError } from './session.mjs'
import { ScheduleStatus } from './schedule.mjs'

export class ScheduleStore {

  constructor(filename = ':memory:') {

    this.db = new DatabaseSync(filename)

    // 等待其他 SQLite Connection 釋放鎖定
    this.db.exec('PRAGMA busy_timeout = 5000')

    // 建立獨立的排程資料表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        roomId TEXT NOT NULL,
        text TEXT NOT NULL,
        scheduledAt INTEGER NOT NULL,
        createdAt INTEGER NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN (
            'pending', 'delivered', 'cancelled'
          )),
        deliveredAt INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_schedule_due
      ON schedules(status, scheduledAt);

      CREATE INDEX IF NOT EXISTS idx_schedule_room
      ON schedules(roomId, scheduledAt);
    `)
  }

  // 1. 儲存排程，支援 Idempotency
  create(job) {

    // 使用資料庫唯一性約束防止重複建立
    // 新排程必須是未來時間
    const result = this.db.prepare(`
      INSERT INTO schedules (
        id, roomId, text,
        scheduledAt, createdAt,
        status, deliveredAt
      )
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE ? > ?
      ON CONFLICT(id) DO NOTHING
    `).run(
      job.id,
      job.roomId,
      job.text,
      job.scheduledAt,
      job.createdAt,
      job.status,
      job.deliveredAt,
      job.scheduledAt,
      job.createdAt
    )

    // 成功建立新排程
    if (result.changes > 0) {
      return job
    }

    // 查詢是否為已存在的排程
    const existing = this.db.prepare(`
      SELECT * FROM schedules
      WHERE id = ?
    `).get(job.id)

    // 不存在，而且排程時間已過
    if (!existing) {
      throw new ChatError(
        400,
        '請選擇未來的排程時間。'
      )
    }

    // 防止跨聊天室存取以及重複使用 ID
    if (
      existing.roomId !== job.roomId ||
      existing.text !== job.text ||
      existing.scheduledAt !== job.scheduledAt
    ) {
      throw new ChatError(
        409,
        '此排程識別碼已被使用。'
      )
    }

    // 相同請求重送，回傳原有資料
    // 保留原本的建立時間與最新狀態
    return { ...existing }
  }

  // 2. 查詢指定聊天室的所有排程
  list(roomId) {

    return this.db.prepare(`
      SELECT * FROM schedules
      WHERE roomId = ?
      ORDER BY scheduledAt ASC
    `).all(roomId)
  }

  // 3. 取消尚未傳送的排程
  cancel(roomId, id) {

    const result = this.db.prepare(`
      UPDATE schedules
      SET status = ?
      WHERE id = ?
      AND roomId = ?
      AND status = ?
    `).run(
      ScheduleStatus.CANCELLED,
      id,
      roomId,
      ScheduleStatus.PENDING
    )

    return result.changes > 0
  }

  // 4. 查詢已到期且尚未傳送的排程
  findDue(now = Date.now()) {

    return this.db.prepare(`
      SELECT * FROM schedules
      WHERE status = ?
      AND scheduledAt <= ?
      ORDER BY scheduledAt ASC
    `).all(
      ScheduleStatus.PENDING,
      now
    )
  }

  // 5. 標記到期排程已傳送
  markDelivered(id, now = Date.now()) {

    const result = this.db.prepare(`
      UPDATE schedules
      SET status = ?, deliveredAt = ?
      WHERE id = ?
      AND status = ?
      AND scheduledAt <= ?
    `).run(
      ScheduleStatus.DELIVERED,
      now,
      id,
      ScheduleStatus.PENDING,
      now
    )

    return result.changes > 0
  }

  // 6. 關閉資料庫
  close() {
    this.db.close()
  }
}
