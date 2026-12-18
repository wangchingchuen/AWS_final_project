// Capture the device's calendar day before submitting, even if the job finishes after midnight.
export function filmDate(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('.')
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export function cropRect(width, height, ratio, zoom, center) {
  const w = Math.min(width, height * ratio) / zoom
  const h = w / ratio
  return {
    x: clamp(center.x - w / 2, 0, width - w),
    y: clamp(center.y - h / 2, 0, height - h),
    w, h
  }
}

async function loadImage(src) {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

function cropControl(onChange) {
  const canvas = document.querySelector('#crop-preview')
  const ctx = canvas.getContext('2d')
  const ratio = document.querySelector('#crop-ratio')
  const zoom = document.querySelector('#crop-zoom')
  let image, center, rect, drag

  function draw() {
    const aspect = ratio.value === 'square' ? 1 : ratio.value === 'portrait' ? 3/4 : image.width / image.height
    rect = cropRect(image.width, image.height, aspect, Number(zoom.value), center)
    const { x, y, w, h } = rect
    center = { x: x + w / 2, y: y + h / 2 }
    const scale = Math.min(1, 448 / Math.max(w, h))
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height)
    document.querySelector('#crop-percent').textContent = Math.round(zoom.value * 100) + '%'
    onChange(canvas)
  }

  function reset() {
    zoom.value = '1'
    center = { x: image.width / 2, y: image.height / 2 }
    drag = null
    draw()
  }

  function move(dx, dy) {
    center.x = rect.x + rect.w * (0.5 - dx)
    center.y = rect.y + rect.h * (0.5 - dy)
    draw()
  }

  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    canvas.setPointerCapture(event.pointerId)
    drag = event
  }
  canvas.onpointermove = event => {
    if (drag?.pointerId !== event.pointerId) return
    const bounds = canvas.getBoundingClientRect()
    move((event.clientX - drag.clientX) / bounds.width, (event.clientY - drag.clientY) / bounds.height)
    drag = event
  }
  canvas.onlostpointercapture = () => { drag = null }
  canvas.onkeydown = event => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!step) return
    event.preventDefault()
    move(step[0] / 40, step[1] / 40)
  }
  zoom.oninput = draw
  ratio.onchange = reset
  document.querySelector('#crop-reset').onclick = () => {
    ratio.value = 'original'
    reset()
  }
  return {
    setImage(source) {
      image = source
      // Very narrow images would shrink below the API's 64 px minimum.
      ratio.value = Math.max(image.width, image.height) > 7 * Math.min(image.width, image.height) ? 'square' : 'original'
      reset()
    },
    jpeg() {
      if (Math.min(canvas.width, canvas.height) < 64) throw Error('裁切範圍太小，請縮小倍率或改用正方形。')
      return canvas.toDataURL('image/jpeg', 0.88).split(',')[1]
    }
  }
}

// Seven rows per digit, five dots per row, like the date back on a film camera.
const digits = [
  [14,17,19,21,25,17,14], [4,12,4,4,4,4,14], [14,17,1,2,4,8,31],
  [30,1,1,14,1,1,30], [2,6,10,18,31,2,2], [31,16,16,30,1,1,30],
  [6,8,16,30,17,17,14], [31,1,2,4,8,8,8], [14,17,17,14,17,17,14],
  [14,17,17,15,1,2,12]
]
function stamp(ctx, day, right, bottom) {
  ctx.save()
  ctx.translate(right - 24, bottom - 24)
  ctx.fillStyle = '#ffcd55'
  ctx.shadowColor = '#7c2e00'
  ctx.shadowBlur = 4
  ctx.shadowOffsetY = 1
  let x = 0
  for (const char of [...day].reverse()) {
    if (char === '.') {
      ctx.fillRect(x - 9, -4, 4, 4)
      x -= 16
      continue
    }
    x -= 24
    digits[char].forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (bits & (16 >> col)) ctx.fillRect(x + col * 4, row * 4 - 28, 3.3, 3.3)
      }
    })
  }
  ctx.restore()
}

// Render once per photo. Switching paper or date never filters the print twice.
function instantPrint(image, preview, portrait) {
  const print = document.createElement('canvas')
  print.width = preview ? 416 : 1024
  print.height = print.width * 3/4
  const ctx = print.getContext('2d')
  ctx.fillStyle = '#e2d6d0'
  ctx.fillRect(0, 0, print.width, print.height)
  const width = preview ? print.width / 2 : print.width
  function place(source, x) {
    // The profile image's CSS dimensions can differ from its original aspect ratio.
    const sw = source.naturalWidth || source.width
    const sh = source.naturalHeight || source.height
    const fit = preview ? Math.min : Math.max
    const scale = fit(width / sw, print.height / sh)
    const w = sw * scale, h = sh * scale
    ctx.drawImage(source, x + (width - w) / 2, (print.height - h) / 2, w, h)
  }
  place(image, 0)
  if (preview) {
    if (typeof portrait === 'string') {
      ctx.fillStyle = '#644955'
      ctx.font = '15px sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(portrait, width * 1.5, print.height / 2)
    } else {
      place(portrait, width)
    }
    ctx.fillStyle = '#fff'
    ctx.fillRect(width - 1, 0, 2, print.height)
  }
  const pixels = ctx.getImageData(0, 0, print.width, print.height)
  const data = pixels.data
  // Lift shadows, warm highlights and add fine monochrome grain.
  let seed = 42
  for (let i = 0; i < data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const grain = (seed / 4294967296 - 0.5) * 11
    data[i] = data[i] * 0.94 + 15 + grain
    data[i+1] = data[i+1] * 0.93 + 12 + grain
    data[i+2] = data[i+2] * 0.88 + 16 + grain
  }
  ctx.putImageData(pixels, 0, 0)
  return print
}

const papers = {
  pink:  { paper: '#f8e3ec', ink: '#53253e' },
  white: { paper: '#fcfbf7', ink: '#302c29' },
  black: { paper: '#1c1b1c', ink: '#efb879' }
}

function drawCard(canvas, print, color, day, name) {
  const { paper, ink } = papers[color]
  const side = 68, top = 92, bottom = 178
  canvas.width = 1024 + 2 * side
  canvas.height = top + 768 + bottom
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = paper
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  // A subtle embossed pattern along the instant film border.
  const tile = document.createElement('canvas')
  tile.width = tile.height = 6
  const grain = tile.getContext('2d')
  grain.fillStyle = color === 'black' ? '#ffffff0d' : '#29170809'
  grain.fillRect(0, 0, 2, 2)
  grain.fillRect(3, 3, 2, 2)
  ctx.fillStyle = ctx.createPattern(tile, 'repeat')
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.shadowColor = '#0004'
  ctx.shadowBlur = 6
  ctx.drawImage(print, side, top, 1024, 768)
  ctx.shadowBlur = 0
  if (day) stamp(ctx, day, side + 1024, top + 768)
  ctx.fillStyle = ink
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = color === 'white'
    ? '54px "Bradley Hand", "Kaiti TC", cursive'
    : color === 'black' ? 'bold 44px "Courier New", monospace' : 'bold 42px Georgia, "Microsoft JhengHei", serif'
  ctx.fillText('OnlyYou ♡ ' + name, canvas.width / 2, canvas.height - bottom / 2, 970)
}

function cardControl(jobKey) {
  const result = document.querySelector('#photo-result')
  const canvas = result.querySelector('canvas')
  const date = result.querySelector('#card-date')
  const links = result.querySelector('.photo-downloads')
  const download = result.querySelector('#photo-card')
  const original = result.querySelector('#photo-original')
  let print, name, day, pending
  const frame = () => result.querySelector('input[name="frame"]:checked').value
  function render() {
    drawCard(canvas, print, frame(), date.checked ? day : '', name)
    if (!links.hidden) download.href = canvas.toDataURL('image/png')
  }
  function savePreferences() {
    sessionStorage.setItem(jobKey, JSON.stringify({ ...pending, color: frame(), dated: date.checked }))
  }
  result.onchange = () => {
    render()
    if (pending) savePreferences()
  }
  function track(job) {
    pending = job
    if (!job) {
      sessionStorage.removeItem(jobKey)
      return
    }
    if (Object.hasOwn(papers, job.color)) {
      result.querySelector('input[value="' + job.color + '"]').checked = true
      date.checked = job.dated
    }
    savePreferences()
  }
  function show(image, partner, generatedDay, type, portrait) {
    result.hidden = false
    name = partner
    day = generatedDay
    print = instantPrint(image, !type, portrait)
    links.hidden = !type
    result.querySelector('#card-day').textContent = type ? day : '使用生成當天的日期'
    result.querySelector('#card-note').hidden = Boolean(type)
    if (type) {
      original.href = image.src
      original.download = 'onlyyou-couple.' + ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' })[type]
    }
    render()
    if (type && result.closest('dialog').open) result.scrollIntoView({ block: 'nearest' })
  }
  return { show, track }
}

export function setupPhotos({ request, ensureSession, state, jobKey }) {
  const form = document.querySelector('#photo-form')
  const button = form.querySelector('.primary')
  const file = form.querySelector('#photo-file')
  const style = form.querySelector('#photo-style')
  const output = form.querySelector('#photo-status')
  const editor = form.querySelector('#photo-crop')
  const card = cardControl(jobKey)
  let enabled = false, asyncMode = false, busy = false, ready = false, hasResult = false
  const portrait = document.querySelector('.portrait img')
  const cropped = form.querySelector('#crop-preview')
  function refreshPreview() {
    if (editor.hidden || hasResult) return
    let right = '請先設定伴侶肖像'
    if (state.portrait?.id) {
      if (!portrait.complete) right = '肖像載入中…'
      else right = portrait.naturalWidth ? portrait : '無法載入伴侶肖像'
    }
    card.show(cropped, state.partner.name, filmDate(), null, right)
  }
  portrait.addEventListener('load', refreshPreview)
  portrait.addEventListener('error', refreshPreview)
  const crop = cropControl(refreshPreview)

  function updateControls() {
    button.disabled = busy || !enabled || !ready
    file.disabled = style.disabled = busy
    editor.inert = busy
  }

  file.onchange = async () => {
    const source = file.files[0]
    ready = false
    editor.hidden = true
    if (!hasResult) document.querySelector('#photo-result').hidden = true
    updateControls()
    if (!source) return
    if (!source.type.startsWith('image/')) {
      output.textContent = '請選擇圖片檔，例如 JPG、PNG 或 WebP。'
      return
    }
    if (source.size === 0 || source.size > 10 * 1024 * 1024) {
      output.textContent = source.size === 0 ? '這個檔案是空的，請換一張照片。' : '圖片超過 10 MB，請縮小後再試。'
      return
    }
    const url = URL.createObjectURL(source)
    try {
      const image = await loadImage(url)
      if (source !== file.files[0]) return
      if (Math.min(image.width, image.height) < 64) {
        output.textContent = '照片的寬和高都要至少 64 像素。'
        return
      }
      hasResult = false
      editor.hidden = false
      crop.setImage(image)
      ready = true
      if (enabled) output.textContent = ''
      updateControls()
    } catch {
      if (source === file.files[0]) output.textContent = '無法讀取照片，請改用 JPG、PNG 或 WebP。'
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  async function display({ image, type }, day, name) {
    if (!/^image\/(png|jpeg|webp)$/.test(type) || typeof image !== 'string') throw Error('生圖服務未回傳可用圖片。')
    const generated = await loadImage('data:' + type + ';base64,' + image)
    hasResult = true
    card.show(generated, name, day, type)
    output.textContent = '合照已完成，可直接換框或切換日期。'
  }

  async function waitForJob(pending) {
    const { id, day, name } = pending
    card.track(pending)
    for (let i = 0; i < 240; i++) {
      const job = await request('/api/couple/jobs/' + id, 'GET', undefined, 15000)
      if (job.status === 'completed') {
        // Before card dates were added, sessionStorage only contained the job ID.
        await display(job, day || filmDate(new Date(job.createdAt)), name || state.partner.name)
        card.track(null)
        return
      }
      if (job.status === 'failed') {
        card.track(null)
        throw Error(job.error || '合照生成失敗，請重新提交。')
      }
      output.textContent = job.status === 'queued' ? '合照已排隊，正在等待處理…' : '正在生成合照（第 ' + job.attempt + ' 次嘗試）…'
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    output.textContent = '合照仍在處理。重新整理頁面即可繼續查看進度。'
  }

  async function generate(pending) {
    const day = filmDate()
    busy = true
    updateControls()
    output.textContent = '正在生成同框合照，請稍候…'
    try {
      if (pending) return await waitForJob(pending)
      await ensureSession()
      if (!state.portrait?.id) throw Error('請先到伴侶設定生成或上傳角色肖像。')
      const name = state.partner.name
      const input = { userImage: crop.jpeg(), style: style.value }
      if (asyncMode) {
        const { id } = await request('/api/couple/jobs', 'POST', input, 20000)
        await waitForJob({ id, day, name })
      } else {
        await display(await request('/api/couple', 'POST', input, 55000), day, name)
      }
    } catch (error) {
      output.textContent = error.name === 'TimeoutError' ? '生成等候逾時，請稍後再試。' : error.message
    } finally {
      busy = false
      updateControls()
    }
  }

  form.onsubmit = event => {
    event.preventDefault()
    if (!button.disabled) generate()
  }
  request('/api/couple/status', 'GET').then(status => {
    enabled = status.enabled
    asyncMode = status.asyncEnabled
    updateControls()
    if (!enabled) output.textContent = 'AI 合照服務尚未啟用，請使用團隊驗收站。'
    else if (status.provider === 'mock') output.textContent = '目前為壓測模式：合照圖片是模擬輸出。'
    const pending = sessionStorage.getItem(jobKey)
    if (enabled && asyncMode && pending) {
      generate(pending.startsWith('{') ? JSON.parse(pending) : { id: pending })
    }
  }).catch(() => { output.textContent = '目前無法確認 AI 合照服務狀態。' })
  return refreshPreview
}
