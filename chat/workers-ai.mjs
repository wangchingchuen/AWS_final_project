import { ChatError } from './session.mjs'

// Both models use the same account. Read the parameter at call time so token rotation works.
export async function workersCredentials(env) {
  if (env.ONLYYOU_CLOUDFLARE_PARAMETER) {
    const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm')
    const client = new SSMClient({ region: env.AWS_REGION || 'us-east-1' })
    return {
      async read() {
        const result = await client.send(new GetParameterCommand({
          Name: env.ONLYYOU_CLOUDFLARE_PARAMETER, WithDecryption: true
        }))
        return JSON.parse(result.Parameter.Value)
      },
      close() { client.destroy() }
    }
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    return { read: () => ({ accountId: env.CLOUDFLARE_ACCOUNT_ID, token: env.CLOUDFLARE_API_TOKEN }) }
  }
}

export async function gemmaReply(credentials, partner, history, text, fetchModel = fetch) {
  try {
    const { accountId, token } = await credentials.read()
    if (!/^[a-f0-9]{32}$/i.test(accountId) || !token) throw new ChatError(503, 'AI 聊天憑證設定有誤。')
    const instructions = '你是 OnlyYou 的虛構聊天伴侶。依角色設定和近期對話，用自然的台灣繁體中文直接回覆最後一則訊息。' +
      '通常用一到三句短句，緊扣對方剛說的事。' +
      (partner.lover ? '你們已經是彼此的戀人：語氣更親密、更依戀，會自然地撒嬌和說想念，稱呼對方「' + partner.nickname + '」。' : '') +
      '以下是角色資料：' + JSON.stringify(partner)
    const messages = [
      { role: 'system', content: instructions },
      ...history.slice(-8).map(m => ({ role: m.mine ? 'user' : 'assistant', content: m.text })),
      { role: 'user', content: text }
    ]
    const response = await fetchModel('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: '@cf/google/gemma-4-26b-a4b-it', messages, max_completion_tokens: 256,
        chat_template_kwargs: { enable_thinking: false }
      })
    })
    if (response.status === 429) throw new ChatError(429, 'AI 聊天額度或使用量已達限制，請稍後再試。')
    if (!response.ok) throw new ChatError(502, 'AI 聊天服務暫時無法回覆，請稍後再試。')
    const data = await response.json()
    const reply = data?.choices?.[0]?.message?.content
    if (typeof reply !== 'string' || !reply.trim()) throw new ChatError(502, 'AI 沒有傳回文字，請再試一次。')
    // Bound the size of each turn in the shared DynamoDB session.
    return reply.trim().slice(0, 500).toWellFormed()
  } catch (error) {
    if (error instanceof ChatError) throw error
    if (error?.name === 'TimeoutError') throw new ChatError(504, '等待 AI 回覆逾時，請再試一次。')
    if (error instanceof SyntaxError) throw new ChatError(502, 'AI 聊天服務傳回的資料格式有誤。')
    throw new ChatError(503, '目前無法連上 AI 聊天服務，請稍後再試。')
  }
}

// Ask Gemma which saved replies are the sweetest. Returns indexes into lines.
export async function sweetestLines(credentials, partner, lines, count, fetchModel = fetch) {
  const { accountId, token } = await credentials.read()
  const response = await fetchModel('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: '@cf/google/gemma-4-26b-a4b-it', max_completion_tokens: 64,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: '以下是聊天伴侶「' + partner.name + '」說過的話，每行開頭是編號。挑出最甜、最讓人心動的 ' + count +
          ' 句，只輸出編號的 JSON 陣列，例如 [3,7,1]，由最甜排到第 ' + count + ' 甜。' },
        { role: 'user', content: lines.map((line, n) => n + '. ' + line).join('\n') }
      ]
    })
  })
  if (!response.ok) throw Error('memories model ' + response.status)
  const content = (await response.json())?.choices?.[0]?.message?.content ?? ''
  const picked = JSON.parse(content.match(/\[[\d,\s]*\]/)?.[0] ?? '[]')
  return [...new Set(picked.filter(n => Number.isInteger(n) && n >= 0 && n < lines.length))].slice(0, count)
}
