const defaults = {
  partner: { name: '沈曜', bio: '喜歡觀星的夜貓子，總記得你隨口說過的小事。', tone: '溫柔' },
  messages: [{ text: '你來啦。今天中大的風又好大，有沒有把外套穿好？' }, { text: '如果今天過得不太順利，就在這裡休息一下吧。我在。' }],
  affinity: 12, jobs: []
}
import { sharingControls } from './shares.js'

let saved
try { saved = JSON.parse(localStorage.getItem('onlyyou-v1')) } catch {}
const accountResponse = await fetch('/api/account/status', {
  cache: 'no-store', headers: saved?.sessionId ? { 'X-Session-Id': saved.sessionId } : {}
}).catch(() => null)
if (!accountResponse?.ok) {
  document.querySelector('#status').textContent = '目前無法載入帳號狀態，請重新整理。'
  throw Error('Account service unavailable')
}
const account = await accountResponse.json()
const accountCache = account.sub ? 'onlyyou-device-' + account.sub : null
if (accountCache) {
  if (account.adoptedGuest) localStorage.removeItem('onlyyou-v1')
  try { saved = JSON.parse(sessionStorage.getItem(accountCache)) } catch { saved = null }
}
const state = { ...defaults, ...saved }
// Old chats and scheduled deliveries belong to this browser. New chat turns come from the shared session.
state.localMessages ??= [...state.messages]
state.sessionId ??= makeId()
let version = 0
let opening
const $ = selector => document.querySelector(selector)
const status = $('#status')
const message = $('#message')
const list = $('#messages')
const canShare = Boolean(account.sub && account.turnSharing)
const sharing = sharingControls(request)

function makeId() {
  if (globalThis.crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function request(path, method, body, timeout = 15000) {
  const headers = { 'Content-Type': 'application/json', 'X-OnlyYou-Viewer': account.sub || 'guest' }
  if (!account.sub) headers['X-Session-Id'] = state.sessionId
  const response = await fetch(path, {
    method, headers,
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout)
  })
  if (!response.ok) {
    if (response.status === 401 && account.enabled) {
      if (accountCache) sessionStorage.removeItem(accountCache)
      location.replace('/')
      throw Error('請重新登入。')
    }
    if (response.status === 403 && !account.sub && path === '/api/session') {
      localStorage.removeItem('onlyyou-v1')
      location.replace('/')
      throw Error('訪客對話已連結帳號。')
    }
    const failure = await response.json().catch(() => ({}))
    throw new Error(failure.error || '會話請求失敗')
  }
  return response.json()
}

function mergeMessages(remote) {
  // Keep the server's commit order even if clocks on two EC2s differ slightly.
  const result = []
  let i = 0
  for (const msg of remote) {
    while (i < state.localMessages.length && (state.localMessages[i].at ?? 0) < msg.at) {
      result.push(state.localMessages[i++])
    }
    result.push(msg)
  }
  return result.concat(state.localMessages.slice(i)).slice(-120)
}

function applySession(session) {
  if (session.version < version) return
  version = session.version
  state.partner = session.partner
  state.portrait = session.portrait
  state.affinity = session.affinity
  state.messages = mergeMessages(session.messages)
  save()
  render()
}

function ensureSession() {
  if (!opening) {
    opening = request('/api/session', 'POST', { partner: state.partner, affinity: state.affinity })
      .then(session => {
        applySession(session)
        startDeviceState()
      }).catch(error => { opening = undefined; throw error })
  }
  return opening
}

function save() {
  try {
    if (accountCache) {
      const { jobs, localMessages, pending } = state
      sessionStorage.setItem(accountCache, JSON.stringify({ jobs, localMessages, pending }))
    } else localStorage.setItem('onlyyou-v1', JSON.stringify(state))
  }
  catch { status.textContent = '瀏覽器無法保存這次的變更。' }
}

function portraitUrl() {
  return /^[a-f0-9]{64}$/.test(state.portrait?.id) ? '/portraits/' + state.portrait.id : '/partner.jpg'
}

function render() {
  const url = portraitUrl()
  for (const img of document.querySelectorAll('.chat-head .avatar, .portrait img')) {
    if (img.getAttribute('src') !== url) img.src = url
  }
  $('.portrait img').alt = state.partner.name + '的肖像'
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
      avatar.src = url
      avatar.alt = ''
      row.append(avatar)
    }
    const bubble = document.createElement('p')
    bubble.className = 'bubble'
    bubble.textContent = item.text
    row.append(bubble)
    if (canShare && !item.mine && item.requestId) {
      const share = document.createElement('button')
      share.type = 'button'
      share.className = 'share-turn'
      share.textContent = '分享'
      share.setAttribute('aria-label', '分享這一輪對話')
      share.addEventListener('click', () => sharing.preview(item.requestId))
      row.append(share)
    }
    return row
  }))
  $('.chat-body').scrollTop = $('.chat-body').scrollHeight
}

function appendScheduledMessage(text) {
  speak(text)
  const item = { text, at: Date.now() }
  state.localMessages = [...state.localMessages, item].slice(-120)
  state.messages.push(item)
  state.messages = state.messages.slice(-120)
  save()
  render()

}

$('#space-nav').hidden = !account.weeklyReport && !canShare
$('.weekly-card').hidden = !account.weeklyReport
$('#shared-turns').hidden = !canShare
const weeklyAction = $('#weekly-action')
let weeklyRequest = 0
async function showWeekly() {
  const current = ++weeklyRequest
  const chart = $('#weekly-chart')
  chart.hidden = true
  chart.replaceChildren()
  $('#weekly-range').textContent = ''
  weeklyAction.hidden = true
  if (!account.sub) {
    $('#weekly-summary').textContent = ''
    weeklyAction.textContent = '登入查看週報'
    weeklyAction.hidden = false
    return
  }
  $('#weekly-summary').textContent = '正在整理近七天的對話…'
  try {
    const { days, activeDays, totalTurns } = await request('/api/reports/weekly', 'POST', {}, 70000)
    if (current !== weeklyRequest) return
    const shortDate = date => date.slice(5).replace('-', '/')
    $('#weekly-range').textContent = shortDate(days[0].date) + ' – ' + shortDate(days[6].date) + '（台北時間）'
    $('#weekly-summary').textContent = `這七天聊了 ${activeDays} 天，共 ${totalTurns} 輪。`
    const peak = Math.max(1, ...days.map(day => day.turns))
    for (const { date, turns } of days) {
      const item = document.createElement('li')
      item.setAttribute('aria-label', `${date}，${turns} 輪`)
      const count = document.createElement('strong')
      count.textContent = turns
      const bar = document.createElement('span')
      bar.className = 'weekly-bar'
      bar.style.height = Math.max(2, Math.round(turns / peak * 65)) + 'px'
      const label = document.createElement('time')
      label.dateTime = date
      label.textContent = shortDate(date)
      item.append(count, bar, label)
      chart.append(item)
    }
    chart.hidden = false
    weeklyAction.textContent = '重新整理'
  } catch (error) {
    if (current !== weeklyRequest) return
    $('#weekly-summary').textContent = error.name === 'TimeoutError' ? '週報讀取逾時。' : error.message
    weeklyAction.textContent = '重試'
  }
  weeklyAction.hidden = false
}
weeklyAction.addEventListener('click', () => {
  if (account.sub) return showWeekly()
  $('#space').close()
  $('#account-button').click()
})
$('#space').addEventListener('close', () => { weeklyRequest++ })

document.querySelectorAll('[data-open]').forEach(button => button.addEventListener('click', () => {
  const dialog = document.getElementById(button.dataset.open)
  if (dialog.id === 'settings') {
    const form = $('#settings-form')
    for (const [name, value] of Object.entries(state.partner)) form.elements.namedItem(name).value = value
    if (!$('#portrait-form button').disabled) {
      $('#portrait-description').value = state.portrait?.description ?? ''
      $('#portrait-status').textContent = ''
    }
  }
  dialog.showModal()
  if (dialog.id === 'space') {
    if (account.weeklyReport) showWeekly()
    if (canShare) sharing.refresh()
  }
}))
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()))
const accountButton = $('#account-button')
if (account.enabled) {
  accountButton.hidden = false
  accountButton.textContent = account.sub ? '登出' : '登入'
  const form = $('#login-form')
  form.action = new URL('/auth/login', account.origin).href
  accountButton.addEventListener('click', () => {
    if (!account.sub) return $('#account-dialog').showModal()
    sessionStorage.removeItem(accountCache)
    const logout = document.createElement('form')
    logout.method = 'post'
    logout.action = '/auth/logout'
    document.body.append(logout)
    logout.submit()
  })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const button = form.querySelector('.primary')
    button.disabled = true
    try {
      if ($('#link-guest').checked) await ensureSession()
      form.elements.guestId.value = $('#link-guest').checked ? state.sessionId : ''
      form.submit()
    } catch (error) { $('#login-error').textContent = error.message; button.disabled = false }
  })
  const failure = new URLSearchParams(location.search).get('login')
  if (failure) {
    history.replaceState(null, '', '/')
    $('#login-error').textContent = failure === 'claimed' ? '這段對話無法連結。可取消勾選後登入。' : '登入未完成，請再試一次。'
    $('#account-dialog').showModal()
  }
}
$('#settings-form').addEventListener('submit', async event => {
  event.preventDefault()
  const values = Object.fromEntries(new FormData(event.currentTarget))
  if (!values.name.trim() || !values.bio.trim()) return
  const button = event.currentTarget.querySelector('.primary')
  button.disabled = true
  try {
    await ensureSession()
    applySession(await request('/api/session/partner', 'PUT', values))
    $('#settings-error').textContent = ''
    $('#settings').close()
  } catch {
    $('#settings-error').textContent = '設定尚未儲存，請再試一次。'
  } finally {
    button.disabled = false
  }
})
$('#chat-nav').addEventListener('click', () => message.focus())
request('/api/portraits/status', 'GET').then(({ enabled }) => { $('#portrait-form').hidden = !enabled }).catch(() => {})
$('#portrait-form').addEventListener('submit', async event => {
  event.preventDefault()
  const button = event.currentTarget.querySelector('button')
  const description = $('#portrait-description').value.trim()
  if (!description || button.disabled) return
  button.disabled = true
  $('#portrait-description').readOnly = true
  $('#portrait-status').textContent = '正在生成肖像…'
  try {
    await ensureSession()
    applySession(await request('/api/session/portrait', 'POST', { description }, 120000))
    $('#portrait-status').textContent = '肖像已套用至角色卡和聊天頭像。'
  } catch (error) {
    $('#portrait-status').textContent = error.name === 'TimeoutError' ? '等待逾時，請以相同描述再試一次。' : error.message
  } finally {
    button.disabled = false
    $('#portrait-description').readOnly = false
  }
})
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
  if (state.pending?.message !== text) state.pending = { message: text, requestId: makeId() }
  const pending = state.pending
  save()
  try {
    await ensureSession()
    const { reply, session } = await request('/api/chat', 'POST', pending, 45000)
    delete state.pending
    applySession(session)
    if (message.value.trim() === text) message.value = ''
    status.textContent = ''
    speak(reply)
  } catch (error) {
    status.textContent = error.name === 'TimeoutError' ? '等待回覆逾時，請重送這則訊息。' :
      error instanceof TypeError ? '無法連上聊天室，請再試一次。' : error.message
  } finally {
    send.disabled = false
  }
})
let speaking = false
function speak(text) {
  if (!speaking) return
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = 'zh-TW'
  speechSynthesis.speak(utterance)
}
$('#sound').addEventListener('click', event => {
  if (!('speechSynthesis' in window)) {
    status.textContent = '這個瀏覽器不支援語音播放。'
    return
  }
  speaking = !speaking
  event.currentTarget.setAttribute('aria-pressed', speaking)
  event.currentTarget.textContent = speaking ? '♫ 語音開啟' : '♫ 語音關閉'
  if (!speaking) speechSynthesis.cancel()
})
$('#mic').addEventListener('click', () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Recognition) {
    status.textContent = '這個瀏覽器不支援語音輸入，可使用文字聊天。'
    return
  }
  const recognition = new Recognition()
  recognition.lang = 'zh-TW'
  recognition.onresult = event => {
    message.value = event.results[0][0].transcript.slice(0, 500)
    status.textContent = '確認文字後即可傳送。'
    message.focus()
  }
  recognition.onerror = () => { status.textContent = '語音辨識失敗，請檢查麥克風權限。' }
  try { recognition.start() } catch { status.textContent = '目前無法啟動麥克風。' }
})




function loadImage(src) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.src = src
  return image.decode().then(() => image)
}

function drawCover(context, image, x, y, width, height) {
  const scale = Math.max(width / image.width, height / image.height)
  const cropWidth = width / scale
  const cropHeight = height / scale
  context.drawImage(image, (image.width - cropWidth) / 2, (image.height - cropHeight) / 2,
    cropWidth, cropHeight, x, y, width, height)
}

$('#photo-form').addEventListener('submit', async event => {
  event.preventDefault()
  const file = $('#photo-file').files[0]
  const output = $('#photo-result')
  if (!file || file.size > 10 * 1024 * 1024 || !file.type.startsWith('image/')) {
    output.textContent = '請選擇小於 10 MB 的圖片。'
    return
  }
  const button = event.currentTarget.querySelector('.primary')
  const source = URL.createObjectURL(file)
  button.disabled = true
  output.textContent = '正在製作合照卡…'
  try {
    const [user, partner] = await Promise.all([loadImage(source), loadImage(portraitUrl())])
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 540
    const context = canvas.getContext('2d')
    const evening = $('#photo-style').selectedIndex === 1
    context.fillStyle = evening ? '#362039' : '#f8e3ec'
    context.fillRect(0, 0, 800, 540)
    drawCover(context, user, 27, 27, 365, 400)
    drawCover(context, partner, 408, 27, 365, 400)
    context.fillStyle = evening ? '#ffe9f3' : '#53253e'
    context.font = 'bold 42px Georgia, "Microsoft JhengHei"'
    context.textAlign = 'center'
    context.fillText('OnlyYou ♡ ' + state.partner.name, 400, 493, 730)
    const image = new Image()
    image.src = canvas.toDataURL('image/png')
    image.alt = 'OnlyYou 合照卡'
    const download = document.createElement('a')
    download.href = image.src
    download.download = 'onlyyou-couple.png'
    download.textContent = '下載合照卡'
    output.replaceChildren(image, download)
  } catch {
    output.textContent = '無法讀取這張圖片，請試試 JPG 或 PNG。'
  } finally {
    URL.revokeObjectURL(source)
    button.disabled = false
  }
})
function renderJobs() {
  const jobs = [...state.jobs].sort((a, b) => a.time - b.time)
  $('#scheduled').replaceChildren(...jobs.map(job => {
    const item = document.createElement('div')
    item.className = 'job'
    const detail = document.createElement('span')
    detail.textContent = new Date(job.time).toLocaleString('zh-TW') + ' · ' + job.text
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'quiet'
    cancel.textContent = '取消'
    cancel.addEventListener('click', () => {
      state.jobs = state.jobs.filter(entry => entry.id !== job.id)
      save()
      renderJobs()
    })
    item.append(detail, cancel)
    return item
  }))
}

function deliverJobs() {
  const now = Date.now()
  const due = state.jobs.filter(job => job.time <= now).sort((a, b) => a.time - b.time)
  for (const job of due) {
    state.jobs = state.jobs.filter(entry => entry.id !== job.id)
    appendScheduledMessage(job.text)
  }
  if (due.length) renderJobs()
}

$('#schedule-form').addEventListener('submit', event => {
  event.preventDefault()
  const input = $('#schedule-time')
  const time = new Date(input.value).getTime()
  const text = $('#schedule-text').value.trim()
  if (!Number.isFinite(time) || time <= Date.now()) {
    input.setCustomValidity('請選擇未來的時間。')
    input.reportValidity()
    return
  }
  if (!text) return
  state.jobs.push({ id: globalThis.crypto?.randomUUID?.() ?? Date.now() + Math.random(), time, text })
  input.value = ''
  save()
  renderJobs()
})
$('#schedule-time').addEventListener('input', event => event.target.setCustomValidity(''))
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
document.addEventListener('visibilitychange', async () => {
  if (!account.enabled || document.visibilityState !== 'visible') return
  try {
    const current = await request('/api/account/status', 'GET')
    if (current.sub !== account.sub) return location.reload()
    if (account.sub) applySession(await request('/api/session', 'GET'))
  } catch { status.textContent = '目前無法更新對話，請重新整理。' }
})
// Check ownership before displaying a previously cached guest conversation.
function startDeviceState() {
  if (state.pending && !message.value) message.value = state.pending.message
  renderJobs()
  deliverJobs()
  setInterval(deliverJobs, 1000)
  if (state.pending && state.messages.some(m => m.requestId === state.pending.requestId)) {
    if (message.value === state.pending.message) message.value = ''
    delete state.pending
    save()
  }
}
ensureSession().catch(() => { status.textContent = '目前無法載入會話，傳送時會再試一次。' })

