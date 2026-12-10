
export class ScheduleWorker {

  constructor(store, intervalMs = 1000) {
    this.store = store
    this.db = store.db
    this.intervalMs = intervalMs
    this.timer = null

    // 建立獨立的排程訊息資料表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_messages (
        scheduleId TEXT PRIMARY KEY,
        roomId TEXT NOT NULL,
        text TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_scheduled_messages_room
      ON scheduled_messages(roomId, createdAt);
    `)
  }

  // 執行一次排程檢查
  runOnce(now = Date.now()) {

    const dueJobs = this.store.findDue(now)
    let delivered = 0

    for (const job of dueJobs) {

      // 開始資料庫交易
      this.db.exec('BEGIN IMMEDIATE')

      try {

        // 確認排程仍然可以執行
        const success = this.store.markDelivered(
          job.id,
          now
        )

        if (!success) {
          this.db.exec('ROLLBACK')
          continue
        }

        // 保存排程訊息
        this.db.prepare(`
          INSERT INTO scheduled_messages (
            scheduleId,
            roomId,
            text,
            createdAt
          )
          VALUES (?, ?, ?, ?)
        `).run(
          job.id,
          job.roomId,
          job.text,
          now
        )

        // 兩項操作同時確認成功
        this.db.exec('COMMIT')

        delivered++

      } catch (error) {

        // 任何操作失敗就復原
        this.db.exec('ROLLBACK')

        throw error
      }
    }

    return delivered
  }

  // 查詢指定聊天室的排程訊息
  listMessages(roomId) {

    return this.db.prepare(`
      SELECT * FROM scheduled_messages
      WHERE roomId = ?
      ORDER BY createdAt ASC, scheduleId ASC
    `).all(roomId)
  }

  // 啟動背景排程
  start() {

    if (this.timer !== null) return

    const tick = () => {
      try {
        const count = this.runOnce()

        if (count > 0) {
          console.log(
            `[ScheduleWorker] Delivered ${count} message(s)`
          )
        }

      } catch (error) {
        console.error(
          '[ScheduleWorker] Error:',
          error.message
        )
      }
    }

    // 啟動時立即檢查一次
    tick()

    // 之後定期檢查
    this.timer = setInterval(
      tick,
      this.intervalMs
    )
  }

  // 停止背景排程
  stop() {

    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
