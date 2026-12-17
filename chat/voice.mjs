import { ChatError } from './session.mjs'

const toneStyles = {
  溫柔: '語氣溫柔、帶著關心，像在身邊輕聲說話。',
  俏皮: '語氣俏皮活潑、帶點笑意和撒嬌，句尾輕輕上揚。',
  沉穩: '語氣沉穩、讓人安心，停頓自然。'
}

// The model only offers built-in voices, so pick the closest one from the description.
// The description itself still shapes pitch, pace and emotion through the instructions.
const voiceRules = [
  [/女|姊|姐|妹|妳|少女|蘿莉|學妹|學姊|girl|female|woman/i, [
    [/成熟|知性|冷靜|理性|御姐|低沉/, 'nova'],
    [/甜|可愛|撒嬌|俏皮|活潑|元氣/, 'coral'],
    [/./, 'shimmer']
  ]],
  [/男|哥|弟|大叔|少年|學長|學弟|boy|male|man/i, [
    [/低沉|磁性|成熟|大叔|穩重|沙啞/, 'onyx'],
    [/清亮|陽光|少年|開朗|活潑|元氣/, 'echo'],
    [/./, 'ash']
  ]]
]

export function chooseVoice(partner) {
  const style = partner.voiceStyle ?? ''
  for (const [gender, voices] of voiceRules) {
    if (gender.test(style)) return voices.find(([pattern]) => pattern.test(style))[1]
  }
  return 'ash'
}

const femaleVoices = new Set(['shimmer', 'coral', 'nova'])

export function voiceInstructions(partner, voice = chooseVoice(partner)) {
  return '你是聊天伴侶「' + partner.name + '」，用自然的台灣口音中文說話，像真人傳語音訊息，不要像在朗讀。' +
    '語速偏快、輕快流暢，句子之間不要拖長停頓。' +
    (femaleVoices.has(voice) ? '音調偏高，聲音細、輕、清透。' : '') +
    (toneStyles[partner.tone] ?? toneStyles.溫柔) +
    (partner.lover ? '你們已經是戀人，語氣更親暱、甜蜜，帶著依戀。' : '') + '角色個性：' + partner.bio +
    (partner.voiceStyle ? '。使用者指定的聲音特徵（最優先遵守）：' + partner.voiceStyle : '')
}

// Read the key at call time so a rotated Parameter Store value takes effect without a restart.
export async function openaiCredentials(env) {
  if (env.ONLYYOU_OPENAI_PARAMETER) {
    const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm')
    const client = new SSMClient({ region: env.AWS_REGION || 'us-east-1' })
    return {
      async read() {
        const result = await client.send(new GetParameterCommand({
          Name: env.ONLYYOU_OPENAI_PARAMETER, WithDecryption: true
        }))
        return result.Parameter.Value.trim()
      },
      close() { client.destroy() }
    }
  }
  const key = env.OPENAI_API_KEY?.trim()
  if (key) return { read: () => key }
}

export async function partnerSpeech(credentials, partner, text, env = {}, fetchModel = fetch) {
  try {
    const key = await credentials.read()
    if (!key) throw new ChatError(503, '語音金鑰設定有誤。')
    const voice = chooseVoice(partner)
    const response = await fetchModel('https://api.openai.com/v1/audio/speech', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env.ONLYYOU_TTS_MODEL || 'gpt-4o-mini-tts',
        voice, input: text,
        instructions: voiceInstructions(partner, voice),
        response_format: 'mp3'
      })
    })
    if (response.status === 429) throw new ChatError(429, '語音額度或使用量已達限制，改用瀏覽器朗讀。')
    if (response.status === 401) throw new ChatError(503, '語音金鑰無效，改用瀏覽器朗讀。')
    if (!response.ok) throw new ChatError(502, '語音服務暫時無法使用，改用瀏覽器朗讀。')
    return Buffer.from(await response.arrayBuffer())
  } catch (error) {
    if (error instanceof ChatError) throw error
    if (error?.name === 'TimeoutError') throw new ChatError(504, '等待語音逾時，改用瀏覽器朗讀。')
    throw new ChatError(503, '目前無法連上語音服務，改用瀏覽器朗讀。')
  }
}
