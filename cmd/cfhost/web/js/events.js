document.addEventListener('click', event => {
  handleClick(event).catch(error => toast('操作失败', error.message || String(error), 'error'))
})

async function handleClick(event) {
  createRipple(event)

  const nav = event.target.closest('[data-nav]')
  if (nav) {
    if (nav.hasAttribute('data-domain-review')) {
      store.domainFilter = 'failed'
      store.domainQuery = ''
    }
    navigate(nav.dataset.nav)
    return
  }

  const job = event.target.closest('[data-job]')
  if (job) {
    await runJob(job.dataset.job)
    return
  }

  const op = event.target.closest('[data-op]')
  if (op) {
    const action = op.dataset.op
    if (['run', 'repair', 'optimize'].includes(action)) await runJob(action)
    else if (action === 'apply') await applyHosts()
    else if (action === 'clear') await clearHosts()
    else if (action === 'sync') await syncGitHub()
    return
  }

  const clearTarget = event.target.closest('[data-clear-container-host]')
  if (clearTarget) {
    await clearContainerHosts(clearTarget.dataset.clearContainerHost)
    return
  }
  const actionButton = event.target.closest('[data-action]')
  const action = actionButton?.dataset.action
  if (action === 'open-sidebar') openSidebar()
  else if (action === 'close-sidebar') closeSidebar()
  else if (action === 'open-command') openCommand()
  else if (action === 'close-command') closeCommand()
  else if (action === 'open-appearance') openAppearance()
  else if (action === 'refresh') {
    if (actionButton.getAttribute('aria-busy') === 'true') return
    if (store.configSaving) {
      toast('正在保存设置', '保存完成后再刷新。')
      return
    }
    if (store.dirty && !await confirmAction('刷新并放弃更改', '刷新会放弃未保存的设置，重新读取当前配置。', '放弃并刷新', true)) return
    actionButton.setAttribute('aria-busy', 'true')
    try {
      await loadAll()
      renderPage(false, false)
      updateShellStatus()
      toast('已刷新', '配置和运行状态已重新读取。', 'success')
    } catch (error) {
      updateShellStatus()
      toast('刷新失败', error.message, 'error')
    } finally {
      actionButton.removeAttribute('aria-busy')
    }
  } else if (action === 'close-modal') closeModal(false)
  else if (action === 'confirm-modal') closeModal(true)
  else if (action === 'view-paused-domains') { closeModal(); navigate('domains') }
  else if (action === 'add-domain') openDomainEditor()
  else if (action === 'save-settings') await saveSettings()
  else if (action === 'discard-settings') discardSettings()
  else if (action === 'discover-trackers') {
    await discoverTrackerSamplesNow()
  } else if (action === 'copy-logs') {
    try {
      const logs = store.renderedLogs
      if (!logs.length) return
      await navigator.clipboard.writeText(logs.join('\n'))
      toast('日志已复制', `${logs.length} 行`, 'success')
    } catch (error) {
      toast('复制失败', error.message, 'error')
    }
  } else if (action === 'toggle-log-pause') {
    if (!store.logPaused) store.frozenLogs = [...(store.state.logs || [])]
    store.logPaused = !store.logPaused
    actionButton.classList.toggle('secondary', !store.logPaused)
    actionButton.querySelector('.log-pause-icon').innerHTML = icon(store.logPaused ? 'play' : 'pause')
    actionButton.querySelector('.log-pause-copy').textContent = store.logPaused ? '继续' : '暂停'
    $('#log-mode').textContent = `CFHost runtime · ${store.logPaused ? 'PAUSED' : 'LIVE'}`
    updateLogResults()
  }

  const theme = event.target.closest('[data-theme-choice]')
  if (theme) {
    setTheme(theme.dataset.themeChoice)
    return
  }

  const expandDomain = event.target.closest('[data-domain-expand]')
  if (expandDomain) {
    const index = Number(expandDomain.dataset.domainExpand)
    const domain = store.config?.domains?.[index]
    if (domain) {
      const opening = store.expandedDomainHost !== domain.host
      store.expandedDomainHost = opening ? domain.host : ''
      const runtime = opening && domain.mode === 'tracker' && domain.class !== 'follow' ? loadTrackerRuntime(domain) : null
      if (!runtime) updateDomainResults()
      if (opening) animateDomainDetail($(`#domain-detail-${index} .domain-detail-panel`))
      if (runtime) await runtime
    }
    return
  }

  const resume = event.target.closest('[data-resume-domain]')
  if (resume) { await resumeDomainMaintenance(Number(resume.dataset.resumeDomain)); return }

  const maintain = event.target.closest('[data-maintain-domain]')
  if (maintain) {
    await maintainDomain(Number(maintain.dataset.maintainDomain))
    return
  }

  const edit = event.target.closest('[data-edit-domain]')
  if (edit) {
    openDomainEditor(Number(edit.dataset.editDomain))
    return
  }

  const toggle = event.target.closest('[data-toggle-domain]')
  if (toggle) {
    await toggleDomain(Number(toggle.dataset.toggleDomain))
    return
  }

  const remove = event.target.closest('[data-delete-domain]')
  if (remove) {
    await deleteDomain(Number(remove.dataset.deleteDomain))
    return
  }

  const saveDomainButton = event.target.closest('[data-save-domain]')
  if (saveDomainButton) {
    await saveDomain(saveDomainButton.dataset.saveDomain)
    return
  }

  const filter = event.target.closest('[data-domain-filter]')
  if (filter) {
    if (store.domainFilter === filter.dataset.domainFilter) return
    store.domainFilter = filter.dataset.domainFilter
    selectSegment(filter)
    updateDomainResults()
    return
  }

  const sort = event.target.closest('[data-candidate-sort]')
  if (sort) {
    if (store.candidateSort === sort.dataset.candidateSort) return
    store.candidateSort = sort.dataset.candidateSort
    selectSegment(sort)
    updateCandidateOrder()
    return
  }

  const settingsNav = event.target.closest('[data-settings-nav]')
  if (settingsNav) {
    document.querySelector(`#settings-${settingsNav.dataset.settingsNav}`)?.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' })
    return
  }

  const command = event.target.closest('[data-command-index]')
  if (command) executeCommand(Number(command.dataset.commandIndex))

  // The appearance toggle buttons are not all inside .popover-anchor (the sidebar
  // footer one is not), so an outside-click must not immediately undo an open.
  if (action !== 'open-appearance' && !event.target.closest('.popover-anchor')) closeAppearance()
}

// Search inputs only patch the result region. Re-rendering the whole page used
// to replace the focused <input>, which left the document unfocused for ~80ms
// per keystroke and silently dropped every character typed faster than roughly
// 12 keys per second.
document.addEventListener('input', event => {
  if (event.target.matches?.('#domain-form select[name="class"]')) {
    syncDomainFollowSelector()
    return
  }

  if (event.target.id === 'domain-search') {
    store.domainQuery = event.target.value
    updateDomainResults()
    return
  }

  if (event.target.id === 'log-search') {
    store.logQuery = event.target.value
    updateLogResults()
    return
  }

  if (event.target.id === 'command-input') {
    store.commandIndex = 0
    renderCommands(event.target.value)
    return
  }

  const path = event.target.dataset.configPath
  if (path && store.configDraft) {
    const type = event.target.dataset.configType
    const value = type === 'number'
      ? Number(event.target.value)
      : type === 'bool'
        ? event.target.checked
        : type === 'lines' ? event.target.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) : event.target.value
    setPath(store.configDraft, path, value)
    store.dirty = !deepEqual(store.configDraft, store.config)
    updateSaveBar()
  }
})

document.addEventListener('change', event => {
  const target = event.target.dataset.containerHostTarget
  if (target && store.configDraft) {
    const selected = new Set(store.configDraft.hosts.containerTargets || [])
    if (event.target.checked) selected.add(target)
    else selected.delete(target)
    store.configDraft.hosts.containerTargets = [...selected].sort()
    store.dirty = !deepEqual(store.configDraft, store.config)
    updateSaveBar()
    return
  }
  const path = event.target.dataset.configPath
  if (!path || !store.configDraft) return
  const type = event.target.dataset.configType
  const value = type === 'number'
    ? Number(event.target.value)
    : type === 'bool'
      ? event.target.checked
      : type === 'lines' ? event.target.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) : event.target.value
  setPath(store.configDraft, path, value)
  store.dirty = !deepEqual(store.configDraft, store.config)
  updateSaveBar()
})

document.addEventListener('keydown', event => {
  const commandOpen = $('#command-overlay').classList.contains('is-open')
  const modalOpen = $('#modal-overlay').classList.contains('is-open')

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    if (!modalOpen) commandOpen ? closeCommand() : openCommand()
    return
  }

  if (event.key === 'Escape') {
    if (commandOpen) closeCommand()
    else if (modalOpen) closeModal(false)
    else if ($('#appearance-popover').classList.contains('is-open')) closeAppearance()
    else closeSidebar()
    return
  }

  const sidebarOpen = document.documentElement.classList.contains('sidebar-open')
  if (event.key === 'Tab' && (modalOpen || commandOpen || sidebarOpen)) {
    const overlay = $(modalOpen ? '#modal-overlay' : commandOpen ? '#command-overlay' : '#sidebar')
    const targets = overlay.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]')
    const first = targets[0]
    const last = targets[targets.length - 1]
    const focused = document.activeElement
    if (first && (event.shiftKey ? focused === first || focused === $('#modal-panel') : focused === last)) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next.focus()
    }
    return
  }

  if (!commandOpen || event.target.id !== 'command-input' || event.isComposing) return

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    selectCommand(store.commandIndex + 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    selectCommand(store.commandIndex - 1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    executeCommand(store.commandIndex)
  }
})

$('#command-overlay').addEventListener('click', event => {
  if (event.target === $('#command-overlay')) closeCommand()
})

$('#modal-overlay').addEventListener('click', event => {
  if (event.target === $('#modal-overlay')) closeModal(false)
})

window.addEventListener('hashchange', routeChanged)
mobileSidebar.addEventListener('change', event => {
  if (!event.matches) closeSidebar()
  $('#sidebar').inert = event.matches
})

window.addEventListener('scroll', () => {
  document.documentElement.classList.toggle('window-scrolled', scrollY > 12)
  updateSettingsNav()
}, { passive: true })

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if ((localStorage.getItem('cfhost-theme') || 'system') === 'system') setTheme('system')
})

window.addEventListener('beforeunload', event => {
  if (!store.dirty) return
  event.preventDefault()
  event.returnValue = ''
})

async function boot() {
  localStorage.removeItem('cfhost-sidebar-collapsed')
  document.documentElement.classList.remove('sidebar-collapsed')
  $('#sidebar').inert = mobileSidebar.matches

  renderNavigation()
  renderAppearance()

  try {
    await loadAll()
    store.page = currentPageFromHash()
    updateNavigation()
    renderPage(true)
    updateShellStatus()
    $('#app').setAttribute('aria-hidden', 'false')
    if (store.page === 'guide') focusGuideSection()
    $('#boot-screen').classList.add('is-hidden')
    store.polling = setInterval(() => refreshStatus({ quiet: false }), 3000)
    showMaintenancePauseNotice()
  } catch (error) {
    $('#boot-screen').innerHTML = `
      <div class="boot-logo"><span></span><span></span></div>
      <div class="boot-wordmark">CFHOST</div>
      <div class="boot-error" role="status">${esc(error.message)}</div>
      <button id="boot-retry" class="btn">重新连接</button>
    `
    $('#boot-retry').addEventListener('click', () => location.reload())
  }
}

boot()
