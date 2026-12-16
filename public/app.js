const defaults = {
  partner: { name: '沈曜', bio: '喜歡觀星的夜貓子，總記得你隨口說過的小事。', tone: '溫柔' },
  messages: [{ text: '你來啦。今天中大的風又好大，有沒有把外套穿好？' }, { text: '如果今天過得不太順利，就在這裡休息一下吧。我在。' }],
  affinity: 12, jobs: []
}
import { sharingControls } from './shares.js'
import {
  createScheduleClient,
  prepareScheduleRequest,
  combineScheduleMessages
} from './schedule.js'

function load(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback } catch { return fallback }
}

const guestSelection = load(sessionStorage, 'onlyyou-selected-guest', '')
const guestKey = guestSelection ? 'onlyyou-guest-room-' + guestSelection : 'onlyyou-v1'
let saved = load(localStorage, guestKey, null)
const accountResponse = await fetch('/api/account/status', {
  cache: 'no-store', headers: saved?.sessionId ? { 'X-Session-Id': saved.sessionId } : {}
}).catch(() => null)
if (!accountResponse?.ok) {
  document.querySelector('#status').textContent = '目前無法載入帳號狀態，請重新整理。'
  throw Error('Account service unavailable')
}
const account = await accountResponse.json()
const selectionKey = account.sub ? 'onlyyou-selected-' + account.sub : 'onlyyou-selected-guest'
const selected = account.sub ? load(sessionStorage, selectionKey, '') : guestSelection
const accountCache = account.sub ? 'onlyyou-device-' + account.sub + (selected ? '-' + selected : '') : null
if (accountCache) {
  if (account.adoptedGuest) {
    localStorage.removeItem(guestKey)
    if (guestSelection) {
      const rooms = load(localStorage, 'onlyyou-guest-rooms', []).filter(room => room.id !== guestSelection)
      localStorage.setItem('onlyyou-guest-rooms', JSON.stringify(rooms))
      sessionStorage.removeItem('onlyyou-selected-guest')
    }
  }
  saved = load(sessionStorage, accountCache, { localMessages: [] })
}
const state = { ...defaults, jobs: [], ...saved }
// Old chats and scheduled deliveries belong to this browser. New chat turns come from the shared session.
state.localMessages ??= [...state.messages]
state.sessionId ??= makeId()
// Member 4: independent cloud schedule state
const cloudEnabled = Boolean(account.sub && account.cloudSchedule)

let cloudJobs = []
let cloudMessages = []
let remoteMessages = []

let scheduleSubmitting = false
const cancellingCloudJobs = new Set()

let version = 0
let opening
const $ = selector => document.querySelector(selector)
// Mirrors chat/bond.mjs; refreshed from /api/bond. The server enforces every unlock.
let bond = { dailyCap: 8, unlocks: { couplePhoto: 50, memories: 75, lover: 100 } }
const unlockLabels = { couplePhoto: '星空約會限定合照', memories: '回憶相簿', lover: '戀人模式' }
const status = $('#status')
const message = $('#message')
const list = $('#messages')
const canShare = Boolean(account.sub && account.turnSharing)
const sharing = sharingControls(request)
const roomList = $('#room-list')
const roomStatus = $('#room-list-status')
let rooms = []
let primary = ''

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
  const url = new URL(path, location.origin)
  if (account.sub && selected && path !== '/api/rooms') url.searchParams.set('room', selected)
  const response = await fetch(url, {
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
      localStorage.removeItem(guestKey)
      if (guestSelection) {
        const rooms = load(localStorage, 'onlyyou-guest-rooms', []).filter(room => room.id !== guestSelection)
        localStorage.setItem('onlyyou-guest-rooms', JSON.stringify(rooms))
        sessionStorage.removeItem(selectionKey)
      }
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
  const local = cloudEnabled
    ? combineScheduleMessages(state.localMessages, cloudMessages)
    : state.localMessages
  const result = []
  let i = 0
  for (const msg of remote) {
    while (i < local.length && (local[i].at ?? 0) < msg.at) {
      result.push(local[i++])
    }
    result.push(msg)
  }
  return result.concat(local.slice(i)).slice(-120)
}

function applySession(session) {
  if (session.version < version) return
  version = session.version
  state.partner = session.partner
  state.portrait = session.portrait
  state.affinity = session.affinity
  state.bondDay = session.affinityDay
  state.bondToday = session.affinityToday ?? 0
  remoteMessages = session.messages
  state.messages = mergeMessages(remoteMessages)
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
      const { jobs, localMessages, pending, pendingSchedule } = state
      sessionStorage.setItem(accountCache, JSON.stringify({
        jobs, localMessages, pending, pendingSchedule
      }))
    } else {
      localStorage.setItem(guestKey, JSON.stringify(state))
    }
  }
  catch {
    status.textContent = '瀏覽器無法保存這次的變更。'
    return false
  }
  return true
}

function portraitUrl() {
  return roomImage(state.portrait, selected ? '' : '/partner.jpg')
}

function roomImage(portrait, fallback) {
  return /^[a-f0-9]{64}$/.test(portrait?.id) ? '/portraits/' + portrait.id : fallback
}

function avatarFor(name, url) {
  const avatar = document.createElement(url ? 'img' : 'span')
  avatar.className = 'avatar'
  if (url) {
    avatar.src = url
    avatar.alt = ''
  } else {
    avatar.classList.add('avatar-initial')
    avatar.textContent = Array.from(name)[0]
    avatar.setAttribute('aria-hidden', 'true')
  }
  return avatar
}

function chooseRoom(id) {
  sessionStorage.setItem(selectionKey, JSON.stringify(id))
  location.reload()
}

function roomSummary(id, data) {
  return { id, partner: data.partner, portrait: data.portrait, last: data.messages?.at(-1)?.text }
}

function guestRooms() {
  const entries = [{ id: '', seed: defaults }, ...load(localStorage, 'onlyyou-guest-rooms', [])]
  return entries.map(({ id, seed }) => roomSummary(id,
    load(localStorage, id ? 'onlyyou-guest-room-' + id : 'onlyyou-v1', seed)))
}

function renderRooms() {
  const query = $('#room-search').value.trim().toLocaleLowerCase()
  const activeId = selected || primary
  const entries = rooms.map(room => room.id === activeId && version ? roomSummary(room.id, state) : room)
    .filter(room => room.partner.name.toLocaleLowerCase().includes(query))
  roomList.replaceChildren(...entries.map(room => {
    const button = document.createElement('button')
    button.className = 'room-item'
    const active = room.id === activeId
    if (active) button.setAttribute('aria-current', 'true')
    const description = document.createElement('span')
    const name = document.createElement('strong')
    const last = document.createElement('small')
    name.textContent = room.partner.name
    last.textContent = room.last || '尚無訊息'
    description.append(name, last)
    button.append(avatarFor(room.partner.name, roomImage(room.portrait, room.id === primary ? '/partner.jpg' : '')), description)
    button.addEventListener('click', () => active ? message.focus() : chooseRoom(room.id === primary ? '' : room.id))
    return button
  }))
  roomStatus.textContent = query && !entries.length ? '找不到符合的聊天室。' : ''
}

async function loadRooms() {
  if (account.sub) {
    ({ rooms, primary } = await request('/api/rooms', 'GET'))
    if (selected && !rooms.some(room => room.id === selected)) return chooseRoom('')
  } else {
    rooms = guestRooms()
  }
  renderRooms()
}

$('#room-search').addEventListener('input', renderRooms)

// The browser's required check treats a string of spaces as a value.
function readText(field, output, prompt) {
  const value = field.value.trim()
  if (!value) {
    field.focus()
    if (output.textContent === prompt) return value
    output.textContent = prompt
    field.addEventListener('input', () => {
      if (output.textContent === prompt) output.textContent = ''
    }, { once: true })
  }
  return value
}

function readPartner(form, output) {
  const fields = form.elements
  const name = readText(fields.namedItem('name'), output, '請輸入角色名字。')
  if (!name) return
  const bio = readText(fields.namedItem('bio'), output, '請輸入角色的個性與背景。')
  if (!bio) return
  const nickname = fields.namedItem('nickname')
  return {
    name, bio, tone: fields.namedItem('tone').value, voiceStyle: fields.namedItem('voiceStyle').value.trim(),
    ...(nickname && { nickname: nickname.value.trim() })
  }
}

let creatingRoom
$('#new-room-form').addEventListener('submit', async event => {
  event.preventDefault()
  const button = event.currentTarget.querySelector('.primary')
  if (button.disabled) return
  const partner = readPartner(event.currentTarget, $('#new-room-error'))
  if (!partner) return
  creatingRoom ??= makeId()
  const id = creatingRoom
  button.disabled = true
  $('#new-room-error').textContent = ''
  try {
    if (account.sub) {
      await request('/api/rooms', 'POST', { id, partner })
    } else {
      const entries = load(localStorage, 'onlyyou-guest-rooms', [])
      if (entries.length >= 29 && !entries.some(room => room.id === id)) throw Error('最多可建立 30 個聊天室。')
      const seed = { partner, sessionId: id, affinity: 12, messages: [], jobs: [], localMessages: [] }
      if (!entries.some(room => room.id === id)) {
        entries.push({ id, seed })
        localStorage.setItem('onlyyou-guest-rooms', JSON.stringify(entries))
      }
      localStorage.setItem('onlyyou-guest-room-' + id, JSON.stringify(seed))
    }
    chooseRoom(id)
  } catch (error) {
    $('#new-room-error').textContent = error.message
  } finally {
    button.disabled = false
  }
})

function render() {
  const url = portraitUrl()
  const portrait = $('.portrait img')
  portrait.hidden = !url
  if (url && portrait.getAttribute('src') !== url) portrait.src = url
  portrait.alt = state.partner.name + '的肖像'
  $('#portrait-initial').hidden = Boolean(url)
  $('#portrait-initial').textContent = Array.from(state.partner.name)[0]
  $('#chat-avatar').replaceChildren(avatarFor(state.partner.name, url))
  document.querySelectorAll('[data-name]').forEach(node => { node.textContent = state.partner.name })
  $('#bio').textContent = state.partner.bio
  $('#affinity').textContent = state.affinity + ' / 100'
  $('#progress').value = state.affinity
  renderBond()
  list.replaceChildren(...state.messages.map(item => {
    const row = document.createElement('div')
    row.className = item.mine ? 'row mine' : 'row'
    if (!item.mine) {
      row.append(avatarFor(state.partner.name, url))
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
  renderRooms()
}

function appendScheduledMessage(text) {
  speak(text)
  const item = { text, at: Date.now() }
  state.localMessages = [...state.localMessages, item].slice(-120)
  if (cloudEnabled) {
    state.messages = mergeMessages(remoteMessages)
  } else {
    state.messages.push(item)
    state.messages = state.messages.slice(-120)
  }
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
    $('#settings-error').textContent = ''
    form.elements.namedItem('voiceStyle').value = ''
    form.elements.namedItem('nickname').value = ''
    for (const [name, value] of Object.entries(state.partner)) {
      const field = form.elements.namedItem(name)
      if (field) field.value = value
    }
    if (!$('#portrait-form button').disabled) {
      $('#portrait-description').value = state.portrait?.description ?? ''
      $('#portrait-status').textContent = ''
      $('#portrait-upload-status').textContent = ''
    }
  }
  dialog.showModal()
  if (dialog.id === 'memories') showMemories()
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
  const values = readPartner(event.currentTarget, $('#settings-error'))
  if (!values) return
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
request('/api/portraits/status', 'GET').then(({ enabled }) => {
  $('#portrait-form').hidden = !enabled
  $('#portrait-upload-form').hidden = !enabled
}).catch(() => {})
$('#portrait-form').addEventListener('submit', async event => {
  event.preventDefault()
  const button = event.currentTarget.querySelector('button')
  const description = readText($('#portrait-description'), $('#portrait-status'), '請輸入肖像外觀描述。')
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
$('#portrait-upload-form').addEventListener('submit', async event => {
  event.preventDefault()
  const button = event.currentTarget.querySelector('button')
  const output = $('#portrait-upload-status')
  const file = $('#portrait-file').files[0]
  if (!file || button.disabled) return
  if (file.size === 0 || file.size > 15 * 1024 * 1024) {
    output.textContent = '請選擇 15 MB 以內的照片。'
    return
  }
  const source = URL.createObjectURL(file)
  button.disabled = true
  output.textContent = '正在上傳照片…'
  try {
    const photo = await loadImage(source).catch(() => { throw Error('無法讀取照片，請改用 JPG、PNG 或 WebP。') })
    if (photo.naturalWidth < 64 || photo.naturalHeight < 64) throw Error('照片的寬和高都要至少 64 像素。')
    // Shrink in the browser so phone photos stay well under the upload limit.
    const scale = Math.min(1, 1024 / Math.max(photo.naturalWidth, photo.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(photo.naturalWidth * scale)
    canvas.height = Math.round(photo.naturalHeight * scale)
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(photo, 0, 0, canvas.width, canvas.height)
    const image = canvas.toDataURL('image/jpeg', 0.88).split(',')[1]
    await ensureSession()
    applySession(await request('/api/session/portrait/upload', 'POST', { image }, 60000))
    $('#portrait-file').value = ''
    output.textContent = '照片已套用至角色卡、聊天頭像和合照。'
  } catch (error) {
    output.textContent = error.name === 'TimeoutError' ? '上傳逾時，請再試一次。' : error.message
  } finally {
    URL.revokeObjectURL(source)
    button.disabled = false
  }
})
document.querySelectorAll('.suggestions button').forEach(button => button.addEventListener('click', () => {
  message.value = button.textContent
  message.dispatchEvent(new Event('input'))
  message.focus()
}))
$('#chat-form').addEventListener('submit', async event => {
  event.preventDefault()
  const send = $('.send')
  if (send.disabled) return
  const text = readText(message, status, '請輸入訊息。')
  if (!text) return
  cancelVoice?.()
  voiceStatus.textContent = ''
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
const voiceStatus = $('#voice-status')
const mic = $('#mic')
const sound = $('#sound')
let speaking = false

let partnerVoice = false
let playing
request('/api/voice/status', 'GET').then(({ enabled }) => { partnerVoice = enabled }).catch(() => {})

function stopPlayback() {
  playing?.pause()
  playing = undefined
  window.speechSynthesis?.cancel()
}

// Prefer the server's natural partner voice; fall back to the browser voice if it is unavailable.
async function speak(text) {
  if (!speaking) return
  if (partnerVoice) {
    try {
      const { audio, type } = await request('/api/voice', 'POST', { text }, 30000)
      if (!speaking) return
      stopPlayback()
      playing = new Audio('data:' + type + ';base64,' + audio)
      await playing.play()
      return
    } catch (error) {
      if (!speaking) return
      if (error.name === 'NotAllowedError') {
        voiceStatus.textContent = '瀏覽器擋下了自動播放，請點一下頁面後再試。'
        return
      }
    }
  }
  speakWithBrowser(text)
}

function speakWithBrowser(text) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return
  // Playback errors must never make a saved chat or scheduled delivery look unsuccessful.
  try {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'zh-TW'
    utterance.onerror = event => {
      if (!speaking || ['canceled', 'interrupted'].includes(event.error)) return
      voiceStatus.textContent = ['language-unavailable', 'voice-unavailable'].includes(event.error)
        ? '找不到中文朗讀語音，請檢查裝置的語音設定。'
        : '語音朗讀失敗，請檢查瀏覽器的音訊播放設定。'
    }
    speechSynthesis.speak(utterance)
  } catch {
    voiceStatus.textContent = '目前無法朗讀，請檢查裝置的語音設定。'
  }
}

sound.addEventListener('click', () => {
  if (!partnerVoice && (!window.speechSynthesis || !window.SpeechSynthesisUtterance)) {
    voiceStatus.textContent = '這個瀏覽器不支援語音播放。'
    return
  }
  speaking = !speaking
  sound.setAttribute('aria-pressed', speaking)
  sound.textContent = speaking ? '♫ 語音開啟' : '♫ 語音關閉'
  voiceStatus.textContent = speaking ? '收到新訊息時會自動朗讀。' : ''
  if (!speaking) stopPlayback()
})

function explainMicrophoneAccess() {
  voiceStatus.textContent = '使用麥克風需要 HTTPS 連線。'
  if (!account.origin) return
  const site = new URL(account.origin)
  if (site.protocol !== 'https:' || site.href !== site.origin + '/') return
  const link = document.createElement('a')
  link.href = site.origin + '/'
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = '在新分頁開啟 HTTPS 聊天室'
  voiceStatus.append(link, '。目前的訪客對話會留在這裡。')
}

let cancelVoice, stopVoice
const speechErrors = {
  'not-allowed': '未取得麥克風權限。請在瀏覽器的網站設定中允許使用麥克風，再試一次。',
  'service-not-allowed': '目前無法使用語音辨識服務，請檢查瀏覽器設定。',
  'audio-capture': '無法使用麥克風，請檢查裝置是否連接或正被占用。',
  'no-speech': '沒有聽到語音，請再試一次。',
  'language-not-supported': '這個瀏覽器不支援繁體中文語音辨識。',
  network: '無法連線到語音辨識服務，請檢查網路或改用文字輸入。'
}
// Listening again cannot fix these, so they end the voice input.
const fatalSpeechErrors = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported', 'network']
const voiceSilenceLimitMs = 60_000
mic.addEventListener('click', async () => {
  if (cancelVoice) return stopVoice()
  if (!window.isSecureContext) return explainMicrophoneAccess()
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Recognition) {
    voiceStatus.textContent = '這個瀏覽器不支援語音輸入，可使用文字聊天。'
    return
  }
  let recognition, stream, silenceTimer, stopTimer
  let finished = false
  let started = false
  let stopping = false
  // The browser ends a recognition session after a pause. Keep listening until the user presses ■.
  const base = message.value
  let committed = ''
  let heard = ''
  let interim = ''
  let lastHeard = Date.now()
  let sessionStart = 0
  let quickEnds = 0
  const listening = '正在聆聽，說完後按 ■ 結束。'
  const starting = '請確認麥克風權限，按 ■ 取消。'

  // Returns true when the speech no longer fits in the message box.
  function show() {
    const remaining = Math.max(0, message.maxLength - base.length)
    const spoken = committed + heard + interim
    message.value = base + spoken.slice(0, remaining)
    return spoken.length > remaining
  }
  function finish() {
    finished = true
    cancelVoice = undefined
    stopVoice = undefined
    clearInterval(silenceTimer)
    clearTimeout(stopTimer)
    window.removeEventListener('pagehide', cancel)
    document.removeEventListener('visibilitychange', stopIfHidden)
    message.removeEventListener('input', cancel)
    stream?.getTracks().forEach(track => track.stop())
    mic.textContent = '♩'
    mic.classList.remove('listening')
    mic.setAttribute('aria-label', '語音輸入')
  }
  // Keep what was recognized and hand the message box back to the user.
  function complete(note) {
    committed += heard + interim
    heard = interim = ''
    const overflow = show()
    finish()
    const spoken = Boolean(committed.trim())
    if (spoken) {
      message.dispatchEvent(new Event('input'))
      message.focus()
    }
    voiceStatus.textContent = note ?? (!spoken ? speechErrors['no-speech']
      : overflow ? '已達 500 字上限，請確認辨識內容。' : '確認文字後即可傳送。')
  }
  function stopIfHidden() {
    if (document.hidden) cancel()
  }
  // Leaving the page, typing or sending ends listening without touching the message box again.
  function cancel() {
    finish()
    voiceStatus.textContent = ''
    recognition.abort()
  }
  function stop() {
    if (!started) return cancel()
    if (stopping) return
    stopping = true
    voiceStatus.textContent = '正在整理語音內容…'
    // The final result arrives before onend. Do not wait forever if the browser never ends.
    stopTimer = setTimeout(() => {
      if (finished) return
      complete()
      recognition.abort()
    }, 3000)
    recognition.stop()
  }
  function listen() {
    sessionStart = Date.now()
    if (stream) recognition.start(stream.getAudioTracks()[0])
    else recognition.start()
    started = true
  }
  try {
    recognition = new Recognition()
    recognition.lang = 'zh-TW'
    recognition.interimResults = true
    // Android Chrome repeats earlier phrases in continuous mode. Restarting after each phrase avoids it.
    recognition.continuous = !/Android/i.test(navigator.userAgent)
    cancelVoice = cancel
    stopVoice = stop
    mic.textContent = '■'
    mic.classList.add('listening')
    mic.setAttribute('aria-label', '結束語音輸入')
    voiceStatus.textContent = starting
    window.addEventListener('pagehide', cancel)
    document.addEventListener('visibilitychange', stopIfHidden)
    message.addEventListener('input', cancel)
    recognition.onstart = () => { if (!finished && !stopping) voiceStatus.textContent = listening }
    recognition.onresult = event => {
      if (finished) return
      let final = ''
      let pending = ''
      for (const result of event.results) {
        if (result.isFinal) final += result[0].transcript
        else pending += result[0].transcript
      }
      heard = final
      interim = pending
      lastHeard = Date.now()
      quickEnds = 0
      if (show()) stop()
    }
    recognition.onerror = event => {
      if (finished || !fatalSpeechErrors.includes(event.error)) return
      complete(speechErrors[event.error])
      recognition.abort()
    }
    recognition.onend = () => {
      if (finished) return
      committed += heard + interim
      heard = interim = ''
      if (stopping) return complete()
      quickEnds = Date.now() - sessionStart < 1000 ? quickEnds + 1 : 0
      if (quickEnds >= 3) return complete('語音辨識一直中斷，請改用文字輸入或稍後再試。')
      try { listen() }
      catch { complete('語音辨識中斷，請再按一次 ♩。') }
    }
    silenceTimer = setInterval(() => {
      if (finished || stopping || Date.now() - lastHeard < voiceSilenceLimitMs) return
      complete(committed + heard + interim ? '一分鐘沒有聽到聲音，已停止聆聽。確認文字後即可傳送。'
        : '一分鐘沒有聽到聲音，已停止聆聽。')
      recognition.abort()
    }, 1000)
    // Older implementations only support start() with the browser's default input.
    if (typeof Recognition.available === 'function' && navigator.mediaDevices?.getUserMedia) {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (finished) return stream.getTracks().forEach(track => track.stop())
    }
    listen()
  } catch (error) {
    if (finished) return
    finish()
    voiceStatus.textContent = error.name === 'NotAllowedError'
      ? speechErrors['not-allowed'] : '目前無法啟動麥克風，請檢查裝置與權限。'
  }
})

function isUnlocked(reward) {
  return state.affinity >= bond.unlocks[reward]
}

function renderBond() {
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
  const gained = state.bondDay === today ? state.bondToday : 0
  $('#bond-today').textContent = state.affinity >= 100 ? '好感度已滿 ♡'
    : gained >= bond.dailyCap ? '今天的好感度已達上限，明天再來找我吧。'
    : '今天已增加 ' + gained + ' / ' + bond.dailyCap + ' 點'
  $('#unlocks').replaceChildren(...Object.entries(bond.unlocks).map(([reward, level]) => {
    const item = document.createElement('li')
    const open = state.affinity >= level
    item.className = open ? 'open' : ''
    item.append(Object.assign(document.createElement('span'), { textContent: (open ? '♥ ' : '🔒 ') + unlockLabels[reward] }),
      Object.assign(document.createElement('span'), { textContent: open ? '已解鎖' : level + ' 分' }))
    return item
  }))
  const lover = isUnlocked('lover')
  document.body.classList.toggle('lover', lover)
  $('#lover-badge').hidden = !lover
  $('#memories-open').setAttribute('aria-disabled', !isUnlocked('memories'))
  const starry = $('#photo-style option[value="starry"]')
  starry.disabled = !isUnlocked('couplePhoto')
  starry.textContent = '星空約會・限定' + (starry.disabled ? '（好感度 ' + bond.unlocks.couplePhoto + ' 解鎖）' : '')
  if (starry.disabled && starry.selected) $('#photo-style').value = 'realistic'
}

request('/api/bond', 'GET').then(value => { bond = value; renderBond() }).catch(() => {})

function wrapText(context, text, width) {
  const lines = []
  let line = ''
  for (const char of text) {
    if (context.measureText(line + char).width > width && line) { lines.push(line); line = '' }
    line += char
  }
  return line ? [...lines, line] : lines
}

async function drawMemoryCard(album) {
  const card = document.createElement('canvas')
  card.width = 1080
  card.height = 1350
  const context = card.getContext('2d')
  const background = context.createLinearGradient(0, 0, 1080, 1350)
  background.addColorStop(0, '#fff0f6')
  background.addColorStop(1, '#f6bcd5')
  context.fillStyle = background
  context.fillRect(0, 0, 1080, 1350)
  context.textAlign = 'center'
  const url = portraitUrl()
  let top = 90
  if (url) {
    try {
      const portrait = await loadImage(url)
      context.save()
      context.beginPath()
      context.arc(540, 190, 110, 0, Math.PI * 2)
      context.clip()
      drawCover(context, portrait, 430, 80, 220, 220)
      context.restore()
      top = 340
    } catch {}
  }
  context.fillStyle = '#53253e'
  context.font = 'bold 64px Georgia, "Microsoft JhengHei", serif'
  context.fillText('我們的回憶', 540, top + 40)
  context.font = '30px "Microsoft JhengHei", sans-serif'
  context.fillStyle = '#8c315b'
  context.fillText(album.partner + ' 對你說過最甜的話', 540, top + 95)
  let y = top + 150
  context.textAlign = 'left'
  for (const line of album.lines) {
    context.font = '34px "Microsoft JhengHei", sans-serif'
    const rows = wrapText(context, line.text, 820).slice(0, 3)
    const height = 50 + rows.length * 48
    if (y + height > 1240) break
    context.fillStyle = '#ffffffd0'
    context.beginPath()
    context.roundRect(90, y, 900, height, 28)
    context.fill()
    context.fillStyle = '#c2185b'
    context.font = 'bold 34px Georgia, serif'
    context.fillText('♥', 115, y + 58)
    context.fillStyle = '#3b1a2c'
    context.font = '34px "Microsoft JhengHei", sans-serif'
    rows.forEach((row, i) => context.fillText(row, 165, y + 58 + i * 48))
    y += height + 22
  }
  context.textAlign = 'center'
  context.fillStyle = '#8c315b'
  context.font = '28px Georgia, "Microsoft JhengHei", serif'
  context.fillText('OnlyYou ♡ ' + new Date().toLocaleDateString('zh-TW'), 540, 1300)
  return card
}

async function showMemories() {
  const output = $('#memories-status')
  const image = $('#memories-card')
  $('#memories-actions').hidden = true
  image.hidden = true
  if (!isUnlocked('memories')) {
    output.textContent = '好感度達到 ' + bond.unlocks.memories + ' 分就能解鎖回憶相簿。目前 ' + state.affinity + ' 分，繼續陪我聊天吧。'
    return
  }
  output.textContent = '正在整理我們的回憶…'
  try {
    await ensureSession()
    const album = await request('/api/memories', 'POST', {}, 30000)
    if (!album.lines.length) {
      output.textContent = '我們還沒有足夠的回憶，多聊幾句再來看看吧。'
      return
    }
    const card = await drawMemoryCard(album)
    image.src = card.toDataURL('image/png')
    image.alt = album.partner + '的回憶卡：' + album.lines.map(line => line.text).join('／')
    image.hidden = false
    $('#memories-download').href = image.src
    const blob = await new Promise(resolve => card.toBlob(resolve, 'image/png'))
    const file = blob && new File([blob], 'onlyyou-memories.png', { type: 'image/png' })
    const share = $('#memories-share')
    share.hidden = !(file && navigator.canShare?.({ files: [file] }))
    share.onclick = () => navigator.share({ files: [file], title: '我們的回憶' }).catch(() => {})
    $('#memories-actions').hidden = false
    output.textContent = ''
  } catch (error) {
    output.textContent = error.name === 'TimeoutError' ? '整理回憶逾時，請再試一次。' : error.message
  }
}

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

let coupleAsyncEnabled = false
const photoJobKey = 'onlyyou-couple-job-' + (account.sub || state.sessionId) + '-' + (selected || 'primary')

async function showCoupleResult(encoded, type, output) {
  if (!/^image\/(png|jpeg|webp)$/.test(type) || typeof encoded !== 'string') throw Error('生圖服務未回傳可用圖片。')
  const original = 'data:' + type + ';base64,' + encoded
  const generated = new Image()
  generated.src = original
  await generated.decode()
  const card = document.createElement('canvas')
  card.width = 1024
  card.height = 840
  const context = card.getContext('2d')
  drawCover(context, generated, 0, 0, 1024, 768)
  context.fillStyle = '#f8e3ec'
  context.fillRect(0, 768, 1024, 72)
  context.fillStyle = '#53253e'
  context.font = 'bold 42px Georgia, "Microsoft JhengHei", serif'
  context.textAlign = 'center'
  context.fillText('OnlyYou ♡ ' + state.partner.name, 512, 816, 970)
  const preview = new Image()
  preview.src = card.toDataURL('image/png')
  preview.alt = 'AI 生成的雙人合照卡'
  const photoDownload = document.createElement('a')
  photoDownload.href = original
  photoDownload.download = 'onlyyou-couple.' + ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' })[type]
  photoDownload.textContent = '下載原始合照'
  const cardDownload = document.createElement('a')
  cardDownload.href = preview.src
  cardDownload.download = 'onlyyou-couple-card.png'
  cardDownload.textContent = '下載合照卡'
  const links = document.createElement('span')
  links.className = 'photo-downloads'
  links.append(photoDownload, cardDownload)
  output.replaceChildren(preview, links)
}

async function waitForCouple(id, output) {
  for (let i = 0; i < 240; i++) {
    const job = await request('/api/couple/jobs/' + id, 'GET', undefined, 15000)
    if (job.status === 'completed') {
      await showCoupleResult(job.image, job.type, output)
      sessionStorage.removeItem(photoJobKey)
      return
    }
    if (job.status === 'failed') {
      sessionStorage.removeItem(photoJobKey)
      throw Error(job.error || '合照生成失敗，請重新提交。')
    }
    output.textContent = job.status === 'queued' ? '合照已排隊，正在等待處理…' : '正在生成合照（第 ' + job.attempt + ' 次嘗試）…'
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
  output.textContent = '合照仍在處理。重新整理頁面即可繼續查看進度。'
}

request('/api/couple/status', 'GET').then(({ enabled, asyncEnabled, provider }) => {
  coupleAsyncEnabled = Boolean(asyncEnabled)
  $('#photo-form button.primary').disabled = !enabled
  if (!enabled) $('#photo-result').textContent = 'AI 合照服務尚未啟用，請使用團隊驗收站。'
  else if (provider === 'mock') $('#photo-result').textContent = '目前為壓測模式：合照圖片是模擬輸出。'
  const pending = sessionStorage.getItem(photoJobKey)
  if (enabled && asyncEnabled && pending) {
    const button = $('#photo-form button.primary')
    button.disabled = true
    waitForCouple(pending, $('#photo-result'))
      .catch(error => { $('#photo-result').textContent = error.message })
      .finally(() => { button.disabled = false })
  }
}).catch(() => { $('#photo-result').textContent = '目前無法確認 AI 合照服務狀態。' })

$('#photo-form').addEventListener('submit', async event => {
  event.preventDefault()
  const file = $('#photo-file').files[0]
  const output = $('#photo-result')
  if (!file || !file.type.startsWith('image/')) {
    output.textContent = '請選擇圖片檔，例如 JPG、PNG 或 WebP。'
    return
  }
  if (file.size === 0 || file.size > 10 * 1024 * 1024) {
    output.textContent = file.size === 0 ? '這個檔案是空的，請換一張照片。' : '圖片超過 10 MB，請縮小後再試。'
    return
  }
  const button = event.currentTarget.querySelector('.primary')
  const source = URL.createObjectURL(file)
  button.disabled = true
  output.textContent = '正在生成同框合照，請稍候…'
  try {
    await ensureSession()
    if (!state.portrait?.id) throw Error('請先到伴侶設定生成角色肖像。')
    const user = await loadImage(source).catch(() => { throw Error('無法讀取照片，請改用 JPG、PNG 或 WebP。') })
    if (user.naturalWidth < 64 || user.naturalHeight < 64) throw Error('照片的寬和高都要至少 64 像素。')
    const scale = Math.min(1, 448 / Math.max(user.naturalWidth, user.naturalHeight))
    const upload = document.createElement('canvas')
    upload.width = Math.round(user.naturalWidth * scale)
    upload.height = Math.round(user.naturalHeight * scale)
    if (Math.min(upload.width, upload.height) < 64) throw Error('照片過於狹長，請裁切後再試。')
    const uploadContext = upload.getContext('2d')
    uploadContext.fillStyle = '#fff'
    uploadContext.fillRect(0, 0, upload.width, upload.height)
    uploadContext.drawImage(user, 0, 0, upload.width, upload.height)
    const userImage = upload.toDataURL('image/jpeg', 0.88).split(',')[1]
    const input = { userImage, style: $('#photo-style').value }
    if (coupleAsyncEnabled) {
      const job = await request('/api/couple/jobs', 'POST', input, 20000)
      sessionStorage.setItem(photoJobKey, job.id)
      await waitForCouple(job.id, output)
    } else {
      const { image, type } = await request('/api/couple', 'POST', input, 55000)
      await showCoupleResult(image, type, output)
    }
  } catch (error) {
    output.textContent = error.name === 'TimeoutError' ? '生成等候逾時，請稍後重試。' : error.message
  } finally {
    URL.revokeObjectURL(source)
    button.disabled = false
  }
})
// Member 4: cloud schedule UI
const scheduleForm = $('#schedule-form')
const scheduleButton = scheduleForm.querySelector('.primary')

const scheduleNotice = document.createElement('output')
scheduleNotice.setAttribute('role', 'status')

const scheduleSyncNotice = document.createElement('small')
scheduleSyncNotice.setAttribute('role', 'status')

const abandonSchedule = document.createElement('button')
abandonSchedule.type = 'button'
abandonSchedule.className = 'quiet'
abandonSchedule.textContent = '放棄重試'
abandonSchedule.hidden = true

scheduleForm.append(scheduleNotice)
if (cloudEnabled || state.pendingSchedule) scheduleForm.append(scheduleSyncNotice, abandonSchedule)

function updateScheduleForm() {
  const pending = state.pendingSchedule

  $('#schedule-time').readOnly = Boolean(pending) || scheduleSubmitting
  $('#schedule-text').readOnly = Boolean(pending) || scheduleSubmitting

  scheduleButton.disabled =
    scheduleSubmitting || Boolean(pending && !cloudEnabled)

  scheduleButton.textContent = pending
    ? '重試原排程'
    : '新增排程'

  abandonSchedule.hidden =
    !pending || scheduleSubmitting

  const hint = scheduleForm.querySelector('p')

  if (cloudEnabled) {
    hint.textContent =
      '後端排程已啟用，關閉頁面後仍可由後端執行。舊有本機排程維持原本模式。'
  } else if (pending) {
    hint.textContent =
      '後端排程目前未啟用。尚有未確認的請求，請勿直接重複建立。'
  } else {
    hint.textContent =
      '關閉頁面後，到期訊息會在下次開啟時送達。'
  }
}

function restorePendingSchedule() {
  const pending = state.pendingSchedule
  if (!pending) return

  const date = new Date(pending.scheduledAt)
  const local = new Date(
    date.getTime() - date.getTimezoneOffset() * 60000
  )

  $('#schedule-time').value =
    local.toISOString().slice(0, 16)

  $('#schedule-text').value = pending.text

  scheduleNotice.textContent =
    '有一筆尚未確認的排程，可以使用原識別碼安全重試。'

  updateScheduleForm()
}

abandonSchedule.addEventListener('click', () => {
  if (scheduleSubmitting || !state.pendingSchedule) return

  if (!window.confirm(
    '原請求可能已成功建立。放棄重試不會取消後端排程，請先確認排程清單。確定放棄？'
  )) return

  delete state.pendingSchedule
  save()

  $('#schedule-time').value = ''

  scheduleNotice.textContent =
    '已放棄重試。請確認是否已有相同排程。'

  updateScheduleForm()
  refreshCloudSchedules()
})

const scheduleClient = cloudEnabled
  ? createScheduleClient({
      request,
      onSnapshot({ jobs, messages, newMessages }) {
        const changed =
          JSON.stringify(cloudMessages) !==
          JSON.stringify(messages)

        cloudJobs = jobs
        cloudMessages = messages

        if (changed) {
          state.messages = mergeMessages(remoteMessages)
          render()
        }

        renderJobs()

        // Only read newly delivered messages in the visible page.
        if (document.visibilityState === 'visible') {
          for (const item of newMessages) {
            speak(item.text)
          }
        }
      }
    })
  : null

async function refreshCloudSchedules() {
  if (!scheduleClient) return

  try {
    await scheduleClient.refresh()
    scheduleSyncNotice.textContent = ''
  } catch (error) {
    scheduleSyncNotice.textContent =
      '暫時無法同步後端排程，稍後將再試。'
  }
}

function renderJobs() {
  const local = state.jobs.map(job => ({
    ...job,
    source: 'local'
  }))

  const cloud = cloudJobs
    .filter(job => job.status === 'pending')
    .map(job => ({
      ...job,
      time: job.scheduledAt,
      source: 'cloud'
    }))

  const jobs = [...local, ...cloud]
    .sort((a, b) => a.time - b.time)

  $('#scheduled').replaceChildren(...jobs.map(job => {
    const item = document.createElement('div')
    item.className = 'job'

    const detail = document.createElement('span')

    const label = cloudEnabled
      ? (job.source === 'cloud' ? '【後端】' : '【本機】')
      : ''

    detail.textContent =
      label +
      new Date(job.time).toLocaleString('zh-TW') +
      ' · ' + job.text

    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'quiet'
    cancel.textContent = '取消'

    cancel.disabled =
      job.source === 'cloud' &&
      cancellingCloudJobs.has(job.id)

    cancel.addEventListener('click', async () => {
      if (job.source === 'local') {
        state.jobs = state.jobs.filter(
          entry => entry.id !== job.id
        )
        save()
        renderJobs()
        return
      }

      if (cancellingCloudJobs.has(job.id)) return

      cancellingCloudJobs.add(job.id)
      cancel.disabled = true

      try {
        await scheduleClient.cancel(job.id)
        cloudJobs = cloudJobs.filter(
          entry => entry.id !== job.id
        )
        scheduleNotice.textContent = '已取消排程。'
      } catch (error) {
        scheduleNotice.textContent = error.message
      } finally {
        cancellingCloudJobs.delete(job.id)
        renderJobs()
        await refreshCloudSchedules()
      }
    })

    item.append(detail, cancel)
    return item
  }))
}

async function submitCloudSchedule() {
  if (scheduleSubmitting || !cloudEnabled) return

  scheduleSubmitting = true
  updateScheduleForm()

  try {
    await ensureSession()

    const pending = prepareScheduleRequest(
      state.pendingSchedule,
      $('#schedule-text').value.trim(),
      new Date($('#schedule-time').value).getTime(),
      makeId
    )

    state.pendingSchedule = pending

    // Persist the request ID before contacting the server.
    if (!save()) {
      throw Error('無法保存重試識別碼，尚未送出排程。')
    }

    scheduleNotice.textContent = '正在建立排程…'

    const { job } = await scheduleClient.create(pending)

    if (!job || job.id !== pending.requestId) {
      throw Error('無法確認排程結果，請重試原請求。')
    }

    delete state.pendingSchedule
    save()

    $('#schedule-time').value = ''

    cloudJobs = [
      ...cloudJobs.filter(entry => entry.id !== job.id),
      job
    ]

    renderJobs()

    scheduleNotice.textContent =
      job.status === 'pending'
        ? '排程已保存至後端。'
        : '已確認原排程狀態：' + job.status

  } catch (error) {
    scheduleNotice.textContent = state.pendingSchedule
      ? error.message + ' 請使用原請求重試。'
      : error.message
  } finally {
    scheduleSubmitting = false
    updateScheduleForm()
    await refreshCloudSchedules()
  }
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

$('#schedule-form').addEventListener('submit', async event => {
  event.preventDefault()

  if (cloudEnabled) {
    await submitCloudSchedule()
    return
  }

  // Never silently convert an uncertain cloud request to a local job.
  if (state.pendingSchedule) {
    scheduleNotice.textContent =
      '請先處理尚未確認的後端排程。'
    return
  }
  const input = $('#schedule-time')
  const time = new Date(input.value).getTime()
  if (!Number.isFinite(time) || time <= Date.now()) {
    input.setCustomValidity('請選擇未來的時間。')
    input.reportValidity()
    return
  }
  const text = readText($('#schedule-text'), scheduleNotice, '請輸入排程訊息。')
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
    if (
      current.sub !== account.sub ||
      Boolean(current.sub && current.cloudSchedule) !== cloudEnabled
    ) return location.reload()

    if (account.sub) applySession(await request('/api/session', 'GET'))
    await refreshCloudSchedules()
  } catch { status.textContent = '目前無法更新對話，請重新整理。' }
})
// Check ownership before displaying a previously cached guest conversation.
function startDeviceState() {
  if (state.pending && !message.value) message.value = state.pending.message
  renderJobs()
  deliverJobs()
  setInterval(deliverJobs, 1000)

  // Member 4: preserve local jobs and start cloud synchronization
  updateScheduleForm()
  restorePendingSchedule()

  if (cloudEnabled) {
    refreshCloudSchedules()
    setInterval(refreshCloudSchedules, 5000)
  }
  if (state.pending && state.messages.some(m => m.requestId === state.pending.requestId)) {
    if (message.value === state.pending.message) message.value = ''
    delete state.pending
    save()
  }
}
try { await loadRooms() } catch { roomStatus.textContent = '目前無法載入聊天室清單。' }
ensureSession().catch(() => { status.textContent = '目前無法載入會話，傳送時會再試一次。' })

