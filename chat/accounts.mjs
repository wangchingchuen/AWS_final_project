import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { ChatError, defaultPartner, identifier } from './session.mjs'

// Account mappings and guest conversations use separate partition-key namespaces.
export async function connectAccount(store, account, guestId) {
  const room = guestId ? identifier(guestId) : randomUUID()
  for (let attempt = 0; attempt < 8; attempt++) {
    const existing = await store.read(account, 'ROOM')
    if (existing) return { adopted: existing === guestId }
    const current = await store.read(room, 'SESSION')
    if (guestId && (!current || current.owner)) {
      const winner = await store.read(account, 'ROOM')
      if (winner) return { adopted: winner === guestId }
      throw new ChatError(409, '這段訪客對話無法連結，請選擇直接登入。')
    }
    const session = current ?? { partner: defaultPartner, affinity: 12, messages: [], version: 0 }
    if (await store.claim(account, room, session.version, { ...session, owner: account, version: session.version + 1 })) {
      return { adopted: Boolean(guestId) }
    }
    await wait(15 * (attempt + 1))
  }
  throw new ChatError(503, '聊天室正在更新，請稍後重試。')
}

// Ownership is part of the versioned session. Claiming it invalidates outstanding guest writes.
export function roomStore(store, owner) {
  return {
    async read(id, kind) {
      const record = await store.read(id, kind)
      if (!record) return record
      const session = kind === 'SESSION' ? record : await store.read(id, 'SESSION')
      if (!session || session.owner !== owner) throw new ChatError(403, '這段對話已連結帳號，請登入。')
      if (kind !== 'SESSION') return record
      const { owner: privateOwner, ...visible } = session
      return visible
    },
    commit(id, expected, session, turn) {
      return store.commit(id, expected, owner ? { ...session, owner } : session, turn)
    }
  }
}
