const defaults = {
  partner: { name: '沈曜', bio: '喜歡觀星的夜貓子，總記得你隨口說過的小事。', tone: '溫柔' },
  messages: [{ text: '你來啦。今天中大的風又好大，有沒有把外套穿好？' }, { text: '如果今天過得不太順利，就在這裡休息一下吧。我在。' }],
  affinity: 12, jobs: []
}
let saved
try { saved = JSON.parse(localStorage.getItem('onlyyou-v1')) } catch {}
const state = { ...defaults, ...saved }
const $ = selector => document.querySelector(selector)
const status = $('#status')
const message = $('#message')
const list = $('#messages')


function save() {
  try { localStorage.setItem('onlyyou-v1', JSON.stringify(state)) }
  catch { status.textContent = '瀏覽器無法保存這次的變更。' }
}

function render() {
  document.querySelectorAll('[data-name]').forEach(node => { node.textContent = state.partner.name })
  $('#bio').textContent = state.partner.bio
  $('#affinity').textContent = state.affinity + ' / 100'
  $('#progress').value = state.affinity
  list.replaceChildren(...state.messages.map(item => {
    const row = document.createElement('div')
    row.className = item.mine ? 'row mine' : 'row'
    if (!item.mine) {
      const avatar = new Image()
      avatar.className = 'avatar'
      avatar.src = '/partner.jpg'
      avatar.alt = ''
      row.append(avatar)
    }
    const bubble = document.createElement('p')
    bubble.className = 'bubble'
    bubble.textContent = item.text
    row.append(bubble)
    return row
  }))
  $('.chat-body').scrollTop = $('.chat-body').scrollHeight
}

function appendMessage(text, mine = false) {
  state.messages.push({ text, mine })
  state.messages = state.messages.slice(-120)
  save()
  render()

}

document.querySelectorAll('[data-open]').forEach(button => button.addEventListener('click', () => {
  const dialog = document.getElementById(button.dataset.open)
  if (dialog.id === 'settings') {
    const form = $('#settings-form')
    for (const [name, value] of Object.entries(state.partner)) form.elements.namedItem(name).value = value
  }
  dialog.showModal()
}))
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()))
$('#settings-form').addEventListener('submit', event => {
  event.preventDefault()
  const values = Object.fromEntries(new FormData(event.currentTarget))
  if (!values.name.trim() || !values.bio.trim()) return
  state.partner = { name: values.name.trim(), bio: values.bio.trim(), tone: values.tone }
  save()
  render()
  $('#settings').close()
})
$('#chat-nav').addEventListener('click', () => message.focus())
document.querySelectorAll('.suggestions button').forEach(button => button.addEventListener('click', () => {
  message.value = button.textContent
  message.focus()
}))
$('#chat-form').addEventListener('submit', async event => {
  event.preventDefault()
  const text = message.value.trim()
  const send = $('.send')
  if (!text || send.disabled) return
  send.disabled = true
  status.textContent = state.partner.name + ' 正在輸入…'
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, tone: state.partner.tone }),
      signal: AbortSignal.timeout(15000)
    })
    if (!response.ok) throw new Error()
    const { reply } = await response.json()
    if (message.value.trim() === text) message.value = ''
    state.affinity = Math.min(100, state.affinity + 2)
    appendMessage(text, true)
    status.textContent = ''
    appendMessage(reply)
  } catch {
    status.textContent = '訊息傳送失敗，請再試一次。'
  } finally {
    send.disabled = false
  }
})
render()
