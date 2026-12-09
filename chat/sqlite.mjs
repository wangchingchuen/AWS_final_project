import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

export function sqliteStore(path = join(homedir(), '.local', 'share', 'onlyyou', 'chat.sqlite')) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS items (
      pk TEXT NOT NULL, sk TEXT NOT NULL, version INTEGER, payload TEXT NOT NULL,
      PRIMARY KEY (pk, sk)
    )`)
  const item = db.prepare('SELECT payload FROM items WHERE pk=? AND sk=?')
  const create = db.prepare('INSERT OR IGNORE INTO items VALUES (?, ?, ?, ?)')
  const update = db.prepare("UPDATE items SET version=?, payload=? WHERE pk=? AND sk='SESSION' AND version=?")
  return {
    read(id, sk) {
      const row = item.get(id, sk)
      return row && JSON.parse(row.payload)
    },
    claim(account, room, expected, session) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const mapping = create.run(account, 'ROOM', null, JSON.stringify(room))
        const payload = JSON.stringify(session)
        const saved = expected ? update.run(session.version, payload, room, expected)
          : create.run(room, 'SESSION', session.version, payload)
        if (!mapping.changes || !saved.changes) { db.exec('ROLLBACK'); return false }
        db.exec('COMMIT')
        return true
      } catch (error) { db.exec('ROLLBACK'); throw error }
    },
    commit(id, expected, session, turn) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const json = JSON.stringify(session)
        const result = expected === 0
          ? create.run(id, 'SESSION', session.version, json)
          : update.run(session.version, json, id, expected)
        if (!result.changes || (turn && !create.run(id, 'TURN#' + turn.requestId, null, JSON.stringify(turn)).changes)) {
          db.exec('ROLLBACK')
          return false
        }
        db.exec('COMMIT')
        return true
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close() { db.close() }
  }
}
