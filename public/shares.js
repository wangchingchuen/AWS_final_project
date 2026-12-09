export function sharingControls(request) {
  const $ = id => document.getElementById(id)
  const dialog = $('share-dialog')
  const status = $('share-status')
  let activeId, activeLink
  let sequence = 0, listSequence = 0

  function setLink(link) {
    activeLink = link
    $('share-url').value = link?.url ?? ''
    $('share-address').hidden = $('share-copy').hidden = $('share-revoke').hidden = !link
    $('share-create').hidden = Boolean(link)
    $('share-expiry').textContent = link
      ? '有效至 ' + new Date(link.expiresAt).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })
      : '持有連結的人可以在 24 小時內閱讀這一輪。'
  }
  function busy(value) {
    $('share-create').disabled = $('share-revoke').disabled = value
  }
  async function preview(id) {
    const seq = ++sequence
    activeId = id
    setLink(null)
    $('share-create').hidden = $('share-preview').hidden = true
    $('share-expiry').textContent = ''
    $('share-prompt').textContent = $('share-reply').textContent = ''
    status.textContent = '正在讀取對話…'
    busy(false)
    if (!dialog.open) dialog.showModal()
    try {
      const turn = await request('/api/shares/preview/' + id, 'GET')
      if (seq !== sequence) return
      $('share-prompt').textContent = turn.text
      $('share-reply').textContent = turn.reply
      $('share-preview').hidden = false
      setLink(turn.link)
      status.textContent = ''
    } catch (error) { if (seq === sequence) status.textContent = error.message }
  }
  async function refresh() {
    const seq = ++listSequence
    const list = $('share-list'), feedback = $('share-list-status')
    list.replaceChildren()
    feedback.textContent = '正在讀取…'
    try {
      const { links } = await request('/api/shares', 'GET')
      if (seq !== listSequence) return
      feedback.textContent = links.length ? '' : '目前沒有分享中的對話。'
      for (const link of links) {
        const entry = document.createElement('li'), button = document.createElement('button')
        button.type = 'button'
        button.className = 'quiet'
        button.textContent = link.label
        button.addEventListener('click', () => preview(link.requestId))
        entry.append(button)
        list.append(entry)
      }
    } catch (error) { if (seq === listSequence) feedback.textContent = error.message }
  }
  async function change(revoke) {
    const seq = sequence
    busy(true)
    status.textContent = ''
    try {
      const result = revoke
        ? await request('/api/shares/revoke', 'POST', { requestId: activeId, linkId: activeLink.linkId })
        : await request('/api/shares', 'POST', { requestId: activeId })
      if ($('space').open) refresh()
      if (seq !== sequence) return
      setLink(result.link ?? null)
      status.textContent = revoke ? '已撤銷連結。' : '分享連結已建立。'
    } catch (error) { if (seq === sequence) status.textContent = error.message }
    finally { if (seq === sequence) busy(false) }
  }
  $('share-create').addEventListener('click', () => change(false))
  $('share-revoke').addEventListener('click', () => change(true))
  $('share-copy').addEventListener('click', async () => {
    const seq = sequence
    try {
      await navigator.clipboard.writeText(activeLink.url)
      if (seq === sequence) status.textContent = '已複製連結。'
    } catch {
      if (seq !== sequence) return
      $('share-url').focus()
      $('share-url').select()
      status.textContent = '請複製選取的連結。'
    }
  })
  dialog.addEventListener('close', () => { sequence++ })
  return { preview, refresh }
}
