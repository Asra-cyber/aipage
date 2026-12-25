// 文档右上角的菜单和分享：文档详情、修改历史、访问记录、谁能打开。api、$、toast、settle、reloadPage 来自 app.js
{
  const { id } = $('#reader-actions').dataset
  const panel = $('#panel')
  const body = $('#panel-body')
  const share = $('#share')

  /** 面板的内容由服务端给出，每次打开都重新取 */
  async function openPanel(name) {
    try {
      await settle()
      const res = await fetch(`/d/${id}/${name}`)
      if (res.redirected) return void (location.href = `/login?next=${encodeURIComponent(location.pathname)}`)
      if (!res.ok) throw new Error('现在打不开，请刷新页面后重试')
      body.innerHTML = await res.text()
    } catch (err) {
      return toast(err.message)
    }
    panel.dataset.show = name
    if (!panel.open) panel.showModal()
  }

  document.addEventListener('click', (e) => {
    const name = e.target.closest('button[data-panel]')?.dataset.panel
    const sharing = e.target.closest('[data-share-open]')
    if (e.target.closest('.menu-list :is(a, button)')) e.target.closest('details').open = false
    if (name) openPanel(name)
    if (sharing) {
      panel.close()
      share.showModal()
    }
  })
  for (const dialog of [panel, share]) {
    dialog?.addEventListener('click', (e) => (e.target === dialog || e.target.closest('[data-close]')) && dialog.close())
  }
  panel.addEventListener('close', () => body.replaceChildren())

  // ── 修改历史 ──
  // 点开某一版时才去取它改了哪些地方
  body.addEventListener('toggle', async ({ target }) => {
    const box = target.open && $('.revision-body', target)
    if (!box || box.childElementCount) return
    box.textContent = '正在比对'
    try {
      const res = await fetch(`/d/${id}/history/${target.dataset.revision}`)
      if (!res.ok) throw new Error()
      box.innerHTML = await res.text()
    } catch {
      box.textContent = '没能取到，收起后再点开重试'
    }
  }, true)
  body.addEventListener('click', async (e) => {
    const button = e.target.closest('[data-restore]')
    if (!button) return
    button.disabled = true
    try {
      await api('POST', `/documents/${id}/restore`, { revision: Number(button.dataset.restore) })
      sessionStorage.setItem('switched', '已恢复。原来的内容还在修改历史里')
      reloadPage()
    } catch (err) {
      panel.close()
      toast(err.message)
    }
  })

  // ── 分享 ──
  const form = $('#share-form')
  if (form) {
    const note = $('#share-note')
    const LABELS = Object.fromEntries([...form.elements.share].map((input) => [input.value, $('b', input.parentElement).textContent]))
    const NOTES = { private: '只有你能打开，之前发出去的链接已经失效', members: '已生效，把链接发给对方就行', public: '已公开，拿到链接的任何人都能看' }

    async function apply(range, canEdit) {
      try {
        const now = await api('PUT', `/documents/${id}/share`, { share: range, can_edit: canEdit })
        share.dataset.share = now.share
        form.can_edit.checked = now.can_edit
        note.textContent = NOTES[now.share]
        for (const label of $$('[data-shared]')) {
          label.dataset.shared = now.share
          label.textContent = LABELS[now.share]
        }
      } catch (err) {
        form.share.value = share.dataset.share
        note.textContent = [err.message, err.hint].filter(Boolean).join('。')
      }
      $('#share-confirm').hidden = true
      $('#share-edit').hidden = share.dataset.share === 'private'
    }
    form.addEventListener('change', () => {
      const range = form.share.value
      // 公开到互联网要再确认一次，确认之前不生效
      if (range === 'public' && share.dataset.share !== 'public') {
        $('#share-confirm').hidden = false
        note.textContent = ''
        return
      }
      apply(range, range !== 'private' && form.can_edit.checked)
    })
    $('#share-public').addEventListener('click', () => apply('public', form.can_edit.checked))
    // 没有确认就关掉，恢复成现在的范围
    share.addEventListener('close', () => {
      form.share.value = share.dataset.share
      $('#share-confirm').hidden = true
      note.textContent = ''
    })
  }
}
