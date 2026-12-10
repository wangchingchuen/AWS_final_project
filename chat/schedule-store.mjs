
import { DatabaseSync } from 'node:sqlite'
import { ScheduleStatus } from './schedule.mjs'

export class ScheduleStore {

  constructor(filename = ':memory:') {
    this.db = new DatabaseSync(filename)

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

  // 1. 儲存新的排程
  create(job) {
    this.db.prepare(`
      INSERT INTO schedules (
        id, roomId, text,
        scheduledAt, createdAt,
        status, deliveredAt
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      job.id,
      job.roomId,
      job.text,
      job.scheduledAt,
      job.createdAt,
      job.status,
      job.deliveredAt
    )

    return job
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