// Affinity pacing and the rewards it unlocks. The server enforces every unlock.
export const startingAffinity = 12
export const perTurn = 1
// Points a session can gain per Taipei calendar day, so filling the bar takes days of chatting.
export const dailyCap = 8

export const unlocks = {
  couplePhoto: 50, // 星空約會限定合照
  memories: 75, // 回憶相簿
  lover: 100 // 戀人模式
}

export const lockedStyles = { starry: unlocks.couplePhoto }

export function taipeiDay(at) {
  return new Date(at + 8 * 3600_000).toISOString().slice(0, 10)
}

// Returns the affinity fields after one completed turn.
export function gain(session, at) {
  const day = taipeiDay(at)
  const today = session.affinityDay === day ? session.affinityToday ?? 0 : 0
  const points = Math.min(perTurn, dailyCap - today, 100 - session.affinity)
  if (points <= 0) return { affinity: session.affinity, affinityDay: day, affinityToday: today }
  return { affinity: session.affinity + points, affinityDay: day, affinityToday: today + points }
}

export function unlocked(session, reward) {
  return (session?.affinity ?? 0) >= unlocks[reward]
}

export function styleUnlocked(session, style) {
  return !Object.hasOwn(lockedStyles, style) || (session?.affinity ?? 0) >= lockedStyles[style]
}

export function loverName(partner) {
  return partner.nickname || '寶貝'
}
