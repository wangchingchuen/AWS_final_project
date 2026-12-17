import { ChatError } from './session.mjs'
import { unlocked, unlocks } from './bond.mjs'

const count = 5
const sweet = [
  [/愛你|喜歡你|想你|在等你|只想|陪著你|陪你/, 3],
  [/抱|牽|晚安|早安|想念|心動|好想|一直在|身邊/, 2],
  [/真好|開心|謝謝你|辛苦|乖|別怕|我在|放心/, 1]
]

// Used when no model is configured or the model's choice cannot be read.
export function rankBySweetness(lines) {
  return lines
    .map((line, n) => ({ n, score: sweet.reduce((sum, [pattern, points]) => sum + (pattern.test(line) ? points : 0), 0) }))
    .sort((a, b) => b.score - a.score || b.n - a.n)
    .slice(0, count).map(({ n }) => n)
}

export async function memoryAlbum(session, pick) {
  if (!session) throw new ChatError(404, '找不到會話。')
  if (!unlocked(session, 'memories')) throw new ChatError(403, '好感度達到 ' + unlocks.memories + ' 才能解鎖回憶相簿。')
  // The newest copy of each partner reply, up to the last 60.
  const replies = session.messages.filter(m => !m.mine)
  const latest = [...new Map(replies.map(m => [m.text, m])).values()].slice(-60)
  const lines = latest.map(m => m.text)
  let chosen = []
  if (pick && lines.length > count) {
    try { chosen = await pick(session.partner, lines, count) } catch (error) { console.error('memories:', error.name) }
  }
  // Fill any gap the model left with the heuristic ranking.
  for (const n of rankBySweetness(lines)) if (chosen.length < Math.min(count, lines.length) && !chosen.includes(n)) chosen.push(n)
  return {
    partner: session.partner.name,
    affinity: session.affinity,
    lines: chosen.map(n => ({ text: latest[n].text, at: latest[n].at ?? null }))
  }
}
