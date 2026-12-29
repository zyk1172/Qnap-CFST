function renderAppearance() {
  const root = $('#appearance-popover')
  const mode = localStorage.getItem('cfhost-theme') || 'system'
  const options = [
    ['system', '跟随系统', 'monitor'],
    ['light', '浅色', 'sun'],
    ['dark', '深色', 'moon'],
    ['glass', '玻璃', 'glass'],
  ]
  root.innerHTML = `
    <div class="popover-title">外观</div>
    ${options.map(([id, label, iconName]) => `
      <button class="theme-option ${mode === id ? 'is-active' : ''}" data-theme-choice="${id}" aria-pressed="${mode === id}">
        ${icon(iconName)}<span>${label}</span><span class="theme-check">${icon('check')}</span>
      </button>
    `).join('')}
  `
}

function setTheme(mode) {
  localStorage.setItem('cfhost-theme', mode)
  document.documentElement.dataset.themeMode = mode
  const dark = matchMedia('(prefers-color-scheme: dark)').matches
  const resolved = mode === 'system' ? (dark ? 'dark' : 'light') : mode
  document.documentElement.dataset.theme = resolved
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'light' ? '#F4F5FA' : resolved === 'glass' ? '#0B1322' : '#0E1116')
  $$('[data-theme-choice]').forEach(button => {
    const active = button.dataset.themeChoice === mode
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-pressed', String(active))
  })
}

function openAppearance() {
  const open = $('#appearance-popover').classList.toggle('is-open')
  if (open) closeSidebar()
  $$('[data-action="open-appearance"]').forEach(button => button.setAttribute('aria-expanded', String(open)))
  if (open) $('#appearance-popover .is-active')?.focus({ preventScroll: true })
}

function closeAppearance() {
  const popover = $('#appearance-popover')
  if (!popover?.classList.contains('is-open')) return
  if (popover.contains(document.activeElement)) $('.popover-anchor button')?.focus({ preventScroll: true })
  popover.classList.remove('is-open')
  $$('[data-action="open-appearance"]').forEach(button => button.setAttribute('aria-expanded', 'false'))
}

function renderCommands(query = '') {
  const normalized = query.trim().toLowerCase()
  const navCommands = NAV_GROUPS.flatMap(group => group.items.map(item => ({
    type: '页面',
    label: item.label,
    description: item.hint,
    icon: item.icon,
    action: () => navigate(item.id),
  })))
  const actions = [
    { type: '操作', label: '强制 CFST 测速', description: '重新生成 Cloudflare 候选 IP', icon: 'bolt', action: () => runJob('run') },
    { type: '操作', label: '智能 Repair', description: '验证并修复当前映射', icon: 'repair', action: () => runJob('repair') },
    { type: '操作', label: '完整优化', description: '重新测速并择优全部域名', icon: 'optimize', action: () => runJob('optimize') },
    { type: '操作', label: '应用 Hosts', description: '写入当前已验证映射', icon: 'host', action: () => applyHosts() },
    { type: '操作', label: '同步 GitHub', description: '原子发布当前映射与状态', icon: 'sync', action: () => syncGitHub() },
  ]
  const domainCommands = (store.config?.domains || []).map(domain => ({
    type: '域名',
    label: domain.host,
    description: `${domain.mode.toUpperCase()} · ${domain.class}${domain.class === 'follow' && domain.follow ? ` · 跟随 ${domain.follow}` : ''}`,
    icon: 'globe',
    action: () => {
      store.domainQuery = domain.host
      navigate('domains')
    },
  }))
  const all = [...navCommands, ...actions, ...domainCommands].filter(item => {
    if (!normalized) return true
    return `${item.label} ${item.description} ${item.type}`.toLowerCase().includes(normalized)
  })
  store.commandItems = all
  store.commandIndex = Math.min(store.commandIndex, Math.max(all.length - 1, 0))
  const grouped = all.reduce((result, item, index) => {
    ;(result[item.type] ||= []).push({ ...item, index })
    return result
  }, {})
  const results = $('#command-results')
  results.innerHTML = Object.entries(grouped).map(([group, items]) => `
    <div role="group" aria-label="${esc(group)}">
    <div class="command-group-label" aria-hidden="true">${esc(group)}</div>
    ${items.map(item => `
      <div class="command-item" role="option" id="command-option-${item.index}" data-command-index="${item.index}" aria-selected="false">
        <span class="command-item-icon">${icon(item.icon)}</span>
        <span class="command-item-copy"><strong>${esc(item.label)}</strong><small>${esc(item.description)}</small></span>
        ${icon('chevron', 'command-item-chevron')}
      </div>
    `).join('')}
    </div>
  `).join('')
  $('#command-empty').hidden = !!all.length
  results.scrollTop = 0
  selectCommand(store.commandIndex)
}

function selectCommand(index) {
  const input = $('#command-input')
  const previous = document.getElementById(input.getAttribute('aria-activedescendant'))
  previous?.setAttribute('aria-selected', 'false')
  store.commandIndex = Math.max(0, Math.min(index, store.commandItems.length - 1))
  const selected = document.getElementById(`command-option-${store.commandIndex}`)
  if (selected) {
    selected.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', selected.id)
    if (input.getAttribute('aria-expanded') === 'true') selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } else {
    input.removeAttribute('aria-activedescendant')
  }
}

const overlayOpeners = new WeakMap()

function setOverlayOpen(overlay, open, initialFocus) {
  const app = $('#app')
  if (open) {
    if (!overlay.classList.contains('is-open')) overlayOpeners.set(overlay, document.activeElement)
    overlay.inert = false
    overlay.setAttribute('aria-hidden', 'false')
    overlay.classList.add('is-open')
    initialFocus.focus({ preventScroll: true })
    app.inert = true
  } else {
    app.inert = false
    const opener = overlayOpeners.get(overlay)
    if (overlay.contains(document.activeElement)) {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true })
      else $('#page-host').focus({ preventScroll: true })
    }
    overlayOpeners.delete(overlay)
    overlay.inert = true
    overlay.setAttribute('aria-hidden', 'true')
    overlay.classList.remove('is-open')
  }
}

function openCommand() {
  closeSidebar()
  closeAppearance()
  const input = $('#command-input')
  input.value = ''
  store.commandIndex = 0
  renderCommands()
  input.setAttribute('aria-expanded', 'true')
  setOverlayOpen($('#command-overlay'), true, input)
}

function closeCommand() {
  $('#command-input').setAttribute('aria-expanded', 'false')
  setOverlayOpen($('#command-overlay'), false)
}

function executeCommand(index) {
  const item = store.commandItems[index]
  if (!item) return
  closeCommand()
  Promise.resolve(item.action()).catch(error => toast('操作失败', error.message, 'error'))
}

function modalTemplate(title, description, body, actions) {
  return `
    <div class="modal-head">
      <div class="modal-head-copy"><h2 id="modal-title">${esc(title)}</h2>${description ? `<p>${esc(description)}</p>` : ''}</div>
      <button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close')}</button>
    </div>
    <div class="modal-body">${body}</div>
    <div class="modal-actions">${actions}</div>
  `
}

function openModal(html) {
  closeAppearance()
  const panel = $('#modal-panel')
  panel.innerHTML = html
  hydrateIcons(panel)
  setOverlayOpen($('#modal-overlay'), true, panel.querySelector('#domain-form input[name="host"]') || panel)
}

function closeModal(result = false) {
  setOverlayOpen($('#modal-overlay'), false)
  const resolver = store.modalResolver
  store.modalResolver = null
  if (resolver) resolver(result)
}

function confirmAction(title, description, confirmText = '确认', danger = false) {
  return new Promise(resolve => {
    store.modalResolver = resolve
    openModal(modalTemplate(
      title,
      '',
      `<div class="alert ${danger ? 'warning' : 'info'}">${icon(danger ? 'warning' : 'info')}<span>${esc(description)}</span></div>`,
      `<button class="btn secondary" data-action="close-modal">取消</button><button class="btn ${danger ? 'danger' : ''}" data-action="confirm-modal">${esc(confirmText)}</button>`,
    ))
  })
}

function syncDomainFollowSelector() {
  const form = $('#domain-form')
  if (!form) return
  const follow = form.elements.follow
  const strategy = form.elements.class
  if (!follow || !strategy) return
  const active = strategy.value === 'follow'
  follow.disabled = !active
  follow.required = active
  follow.closest('.field')?.classList.toggle('is-disabled', !active)
}

function openDomainEditor(index = null) {
  const current = index === null
    ? { host: '', follow: '', class: 'latency', mode: 'http', endpoint: '/', enabled: true }
    : store.config.domains[index]
  const title = index === null ? '添加域名' : '编辑域名'
  const sample = index === null ? null : trackerSampleMeta(current)
  const sampleBlock = sample && current.mode === 'tracker' && current.class !== 'follow'
    ? `<div class="field span-2"><label>Tracker 样本状态</label><div class="alert ${sample.variant === 'danger' ? '' : sample.variant === 'warning' ? 'warning' : 'info'}"><div><strong>${esc(sample.label)}</strong><span>${esc(sample.detail)}</span></div></div></div>`
    : ''
  const followOptions = (store.config.domains || [])
    .filter(domain => domain.host !== current.host && domain.class !== 'follow')
    .map(domain => `<option value="${esc(domain.host)}" ${current.follow === domain.host ? 'selected' : ''}>${esc(domain.host)}${domain.enabled ? '' : '（已停用）'}</option>`)
    .join('')
  const probe = current.httpProbe || {}
  const headerRefs = (probe.headers || []).map(item => `${item.name}=${item.valueRef}`).join('\n')
  const body = `
    <form id="domain-form" class="form-grid">
      <div class="field span-2"><label for="domain-host">域名</label><input id="domain-host" type="text" name="host" required value="${esc(current.host)}" placeholder="tracker.example.com"></div>
      <div class="field ${current.class === 'follow' ? '' : 'is-disabled'}"><label for="domain-follow">跟随域名</label><select id="domain-follow" name="follow" ${current.class === 'follow' ? 'required' : 'disabled'}><option value="">请选择已有域名</option>${followOptions}</select><span class="hint">仅 follow 策略生效；前三种策略下此项不会参与映射选择。</span></div>
      <div class="field"><label for="domain-endpoint">路径</label><input id="domain-endpoint" type="text" name="endpoint" value="${esc(current.endpoint || '/')}" placeholder="/"></div>
      <div class="field"><label for="domain-class">策略类别</label><select id="domain-class" name="class"><option value="latency" ${current.class === 'latency' || !current.class ? 'selected' : ''}>latency · 延迟优先（验证域名）</option><option value="bandwidth" ${current.class === 'bandwidth' ? 'selected' : ''}>bandwidth · 带宽优先（验证域名）</option><option value="normal" ${current.class === 'normal' ? 'selected' : ''}>normal · 普通（不验证域名）</option><option value="follow" ${current.class === 'follow' ? 'selected' : ''}>follow · 跟随已有域名（共享当前 IP）</option></select></div>
      <div class="field"><label for="domain-mode">验证类型</label><select id="domain-mode" name="mode"><option value="http" ${current.mode === 'http' ? 'selected' : ''}>HTTP</option><option value="tracker" ${current.mode === 'tracker' ? 'selected' : ''}>Tracker</option></select></div>
      <div class="field span-2">
        <label class="switch-row"><span class="switch-copy"><strong>启用域名</strong><small>关闭后不会参与 Repair 或 Optimize。</small></span><span class="switch"><input name="enabled" aria-label="启用域名" type="checkbox" ${current.enabled ? 'checked' : ''}><span></span></span></label>
      </div>
      ${sampleBlock}
      <div class="field span-2"><label class="switch-row"><span class="switch-copy"><strong>自定义 HTTP 验证</strong><small>仅 latency / bandwidth HTTP 域名生效。选择只读 API 路径；POST 可能被重复请求。</small></span><span class="switch"><input name="customProbe" aria-label="自定义 HTTP 验证" type="checkbox" ${current.httpProbe ? 'checked' : ''}><span></span></span></label></div>
      <div class="field"><label for="domain-probeMethod">请求方法</label><select id="domain-probeMethod" name="probeMethod"><option value="GET" ${(probe.method || 'GET') === 'GET' ? 'selected' : ''}>GET</option><option value="POST" ${probe.method === 'POST' ? 'selected' : ''}>POST</option></select></div>
      <div class="field"><label for="domain-probeContentType">正文类型</label><select id="domain-probeContentType" name="probeContentType"><option value="">无</option><option value="application/json" ${probe.contentType === 'application/json' ? 'selected' : ''}>application/json</option><option value="text/plain" ${probe.contentType === 'text/plain' ? 'selected' : ''}>text/plain</option><option value="application/x-www-form-urlencoded" ${probe.contentType === 'application/x-www-form-urlencoded' ? 'selected' : ''}>application/x-www-form-urlencoded</option></select></div>
      <div class="field span-2"><label for="domain-probeHeaders">自定义请求头引用（每行一个）</label><textarea id="domain-probeHeaders" name="probeHeaders" rows="3" placeholder="x-api-key=env:CFHOST_PROBE_MTEAM_KEY&#10;Authorization=file:api-auth">${esc(headerRefs)}</textarea><span class="hint">只填写引用，不输入密钥。环境变量需以 CFHOST_PROBE_ 开头；file:名称读取 /run/secrets/cfhost/当前域名/ 下的文件；环境变量需有对应的 _HOST 变量绑定当前域名。</span></div>
      <div class="field span-2"><label for="domain-probeBodyRef">POST 正文引用（可选）</label><input id="domain-probeBodyRef" type="text" name="probeBodyRef" value="${esc(probe.bodyRef || '')}" placeholder="file:api-probe-body"><span class="hint">正文也通过环境变量或只读文件提供；勿在配置中放入密钥。自定义路径不接受查询参数。</span></div>
      <div class="field span-2"><label for="domain-probeBodyRegex">响应正文匹配正则（可选）</label><input id="domain-probeBodyRegex" type="text" name="probeBodyRegex" value="${esc(probe.bodyRegex || '')}" placeholder="例如：code.*0"><span class="hint">默认检查 2xx 状态；若业务错误也返回 200，请填写成功响应的正则。跨域及降级跳转会被阻止。</span></div>
    </form>
  `
  openModal(modalTemplate(
    title,
    'follow 策略直接复用所选域名的当前 Hosts IP，不再单独测速或验证。',
    body,
    `<button class="btn secondary" data-action="close-modal">取消</button><button class="btn" data-save-domain="${index === null ? 'new' : index}">${icon('check')}保存</button>`,
  ))
  syncDomainFollowSelector()
}

async function saveDomain(indexToken) {
  const form = $('#domain-form')
  if (!form.reportValidity()) return
  const data = new FormData(form)
  const strategy = String(data.get('class') || 'latency')
  const domain = {
    host: String(data.get('host') || '').trim().toLowerCase(),
    follow: strategy === 'follow' ? String(data.get('follow') || '').trim().toLowerCase() : '',
    class: strategy,
    mode: String(data.get('mode') || 'http'),
    endpoint: String(data.get('endpoint') || '/').trim() || '/',
    enabled: form.elements.enabled.checked,
  }
  if (form.elements.customProbe.checked) {
    if (domain.mode !== 'http' || !['latency', 'bandwidth'].includes(strategy)) throw new Error('自定义 HTTP 验证需要选择 HTTP 类型及 latency 或 bandwidth 策略。')
    const headers = String(data.get('probeHeaders') || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
      const pos = line.indexOf('=')
      if (pos < 1) throw new Error('请求头每行需按 名称=env:变量 或 名称=file:文件 填写。')
      return { name: line.slice(0, pos).trim(), valueRef: line.slice(pos + 1).trim() }
    })
    domain.httpProbe = {
      method: String(data.get('probeMethod') || 'GET'),
      headers,
      bodyRef: String(data.get('probeBodyRef') || '').trim(),
      contentType: String(data.get('probeContentType') || ''),
      bodyRegex: String(data.get('probeBodyRegex') || '').trim(),
    }
  }
  const next = deepClone(store.config)
  if (indexToken === 'new') {
    next.domains.push(domain)
  } else {
    const index = Number(indexToken)
    const previous = next.domains[index]
    if (previous && previous.host !== domain.host) {
      next.domains.forEach(item => {
        if (item.follow === previous.host) item.follow = domain.host
      })
    }
    next.domains[index] = domain
  }
  await persistConfig(next)
  closeModal()
  toast('域名已保存', domain.host, 'success')
  renderPage(false)
}

async function deleteDomain(index) {
  const domain = store.config.domains[index]
  if (!domain) return
  const followers = (store.config.domains || []).filter(item => item.follow === domain.host)
  if (followers.length) {
    toast('无法删除', `${domain.host} 正被 ${followers.map(item => item.host).join('、')} 跟随，请先修改这些域名的策略。`, 'error')
    return
  }
  if (!await confirmAction('删除域名', `将从 CFHost 配置中移除 ${domain.host}。`, '删除', true)) return
  const next = deepClone(store.config)
  next.domains.splice(index, 1)
  await persistConfig(next)
  toast('域名已删除', domain.host, 'success')
  renderPage(false)
}

async function toggleDomain(index) {
  const next = deepClone(store.config)
  const domain = next.domains[index]
  if (!domain) return
  domain.enabled = !domain.enabled
  await persistConfig(next)
  toast(domain.enabled ? '域名已启用' : '域名已停用', domain.host, 'success')
  renderPage(false)
}

async function persistConfig(next) {
  if (store.configSaving) throw new Error('配置正在保存，请稍后再试。')
  if (store.dirty && next !== store.configDraft) throw new Error('有未保存的设置，请先到设置页保存或放弃更改。')
  const draftBefore = deepClone(store.configDraft)
  store.configSaving = true
  try {
    const saved = await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    })
    store.config = saved
    // Keep edits made while the save request was in flight.
    store.configDraft = mergeConfigEdits(saved, draftBefore, store.configDraft)
    store.dirty = !deepEqual(store.configDraft, saved)
    updateShellStatus()
  } finally {
    store.configSaving = false
  }
}

function mergeConfigEdits(saved, before, current) {
  const merged = deepClone(saved)
  for (const [key, value] of Object.entries(current)) {
    if (deepEqual(value, before[key])) continue
    merged[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeConfigEdits(saved[key], before[key], value)
      : deepClone(value)
  }
  return merged
}

async function saveSettings() {
  try {
    await persistConfig(store.configDraft)
    toast('设置已保存', '新的配置已写入 CFHost。', 'success')
    renderPage(false)
  } catch (error) {
    toast('保存失败', error.message, 'error')
  }
}

function discardSettings() {
  if (store.configSaving) {
    toast('正在保存设置', '保存完成后再放弃更改。')
    return
  }
  store.configDraft = deepClone(store.config)
  store.dirty = false
  renderPage(false)
  toast('已放弃更改', '设置恢复为当前已保存值。')
}

function updateSaveBar() {
  $('#save-bar')?.classList.toggle('is-visible', store.dirty)
}

async function loadTrackerRuntime(domain) {
  if (!domain || domain.mode !== 'tracker') return
  const host = domain.host
  if (!host) return
  if (!store.config?.tracker?.transmission?.enabled) {
    store.trackerRuntime[host] = { loading: false, error: 'Transmission 未启用' }
    updateDomainResults()
    return
  }

  const request = { loading: true, error: '', data: null }
  store.trackerRuntime[host] = request
  updateDomainResults()
  try {
    request.data = await readAPI(`/api/tracker-runtime?host=${encodeURIComponent(host)}`)
  } catch (error) {
    request.error = error.message || '读取 Transmission 状态失败'
  }
  request.loading = false
  if (store.trackerRuntime[host] === request && store.page === 'domains' && store.expandedDomainHost === host) {
    const panel = $('.domain-detail-panel .tracker-runtime-panel')
    if (panel) panel.outerHTML = trackerRuntimePanel(domain)
  }
}

async function maintainDomain(index) {
  const domain = store.config?.domains?.[index]
  if (!domain) return
  if (!domain.enabled) {
    toast('无法维护', `${domain.host} 当前已停用。`, 'error')
    return
  }
  if (store.state?.running) {
    const target = store.state.currentDomain ? ` · ${store.state.currentDomain}` : ''
    toast('已有任务运行中', `${jobLabel(store.state.currentJob)}${target}`, 'error')
    return
  }
  try {
    await api('/api/domain-maintain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: domain.host }),
    })
    toast('单域名维护已启动', domain.host, 'success')
    await refreshStatus({ quiet: true })
    renderPage(false, false)
  } catch (error) {
    toast('单域名维护启动失败', error.message, 'error')
  }
}

async function runJob(kind) {
  if (store.state?.running) {
    toast('已有任务运行中', jobLabel(store.state.currentJob), 'error')
    return
  }
  if (kind === 'optimize') {
    const ok = await confirmAction('执行完整优化', '手动操作将跳过内部测速间隔、源冷却、站点退避，运行一次 CFST，然后分批验证并提交各域名映射。', '开始优化')
    if (!ok) return
  }
  try {
    await api(`/api/${kind}`, { method: 'POST' })
    toast('任务已启动', jobLabel(kind), 'success')
    await refreshStatus({ quiet: true })
    renderPage(false)
  } catch (error) {
    toast('任务启动失败', error.message, 'error')
  }
}

async function applyHosts() {
  const ok = await confirmAction('应用 Hosts', `将当前已验证映射写入 ${store.config.hostsPath} 的 CFHost Marker。`, '应用 Hosts')
  if (!ok) return
  try {
    const result = await api('/api/apply', { method: 'POST' })
    toast('Hosts 已应用', result?.sync ? `同步：${result.sync}` : '宿主机 Hosts 已更新。', 'success')
    await refreshStatus({ quiet: true })
    renderPage(false)
  } catch (error) {
    toast('Hosts 应用失败', error.message, 'error')
  }
}

async function clearHosts() {
  if (store.state?.running) { toast('已有任务运行中', jobLabel(store.state.currentJob), 'error'); return }
  if (store.configSaving || store.dirty) { toast('请先处理设置', '保存或放弃未保存的设置后，再清空 Hosts 规则。', 'error'); return }
  if (!await confirmAction('全部清空 CFHost 规则', '只删除本容器添加的 CFHost Hosts 区块，保留文件中的其他内容，并关闭自动应用，避免后台重新写回。域名配置和候选结果保留，可通过“应用 Hosts”恢复。', '全部清空', true)) return
  if (store.configSaving || store.dirty) return
  store.configSaving = true
  try {
    const result = await api('/api/hosts/clear', { method: 'POST' })
    store.config.autoApply = false
    if (!store.dirty) store.configDraft = deepClone(store.config)
    await refreshStatus({ quiet: true })
    renderPage(false, false)
    toast('CFHost 规则已清空', `移除 ${Number(result.removedRules) || 0} 条规则；自动应用已关闭，其他 Hosts 内容保留。`, 'success')
  } catch (error) { toast('清空失败', error.message, 'error') }
  finally { store.configSaving = false }
}

async function clearContainerHosts(name) {
  if (store.configSaving || store.dirty) {
    toast('请先保存或放弃设置', '处理未保存的设置后再清理容器 Hosts。', 'error')
    return
  }
  if (!await confirmAction('清理容器 Hosts', `仅删除 ${name} 的 CFHost 受管区块，同时关闭该容器同步。停止的容器将在启动后重试。`, '清理', true)) return
  if (store.configSaving || store.dirty) return

  const selected = store.config.hosts.containerTargets || []
  store.configSaving = true
  try {
    await api('/api/hosts/container/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    // Merge the confirmed removal into the draft without resetting other edits.
    if (selected.includes(name)) {
      store.config.hosts.containerTargets = selected.filter(target => target !== name)
      store.configDraft.hosts.containerTargets = store.configDraft.hosts.containerTargets.filter(target => target !== name)
    }
    store.dirty = !deepEqual(store.configDraft, store.config)
    await refreshStatus({ quiet: true })
    renderPage(false, false)
    toast('已提交清理任务', `${name}：等待清理结果。`, 'success')
  } finally {
    store.configSaving = false
  }
}

async function syncGitHub() {
  try {
    await api('/api/sync', { method: 'POST' })
    toast('GitHub 同步完成', 'hosts-map.tsv 与 status.json 已原子发布。', 'success')
    await refreshStatus({ quiet: true })
    renderPage(false)
  } catch (error) {
    toast('GitHub 同步失败', error.message, 'error')
  }
}

function toast(title, message = '', type = '') {
  const stack = $('#toast-stack')
  const element = document.createElement('div')
  element.className = `toast ${type}`
  element.innerHTML = `<span class="toast-icon">${icon(type === 'success' ? 'check' : type === 'error' ? 'warning' : 'info')}</span><span class="toast-copy"><strong>${esc(title)}</strong>${message ? `<span>${esc(message)}</span>` : ''}</span>`
  stack.appendChild(element)
  requestAnimationFrame(() => element.classList.add('is-visible'))
  setTimeout(() => {
    element.classList.add('is-leaving')
    setTimeout(() => element.remove(), 200)
  }, type === 'error' ? 5200 : 3200)
}

const mobileSidebar = matchMedia('(max-width: 960px)')

function openSidebar() {
  closeAppearance()
  const sidebar = $('#sidebar')
  sidebar.inert = false
  document.documentElement.classList.add('sidebar-open')
  sidebar.setAttribute('role', 'dialog')
  sidebar.setAttribute('aria-modal', 'true')
  $('[data-action="open-sidebar"]')?.setAttribute('aria-expanded', 'true')
  $('.workspace').inert = true
  $('.nav-item.is-active')?.focus({ preventScroll: true })
}

function closeSidebar() {
  const root = document.documentElement
  if (!root.classList.contains('sidebar-open')) return
  const sidebar = $('#sidebar')
  const trigger = $('[data-action="open-sidebar"]')
  $('.workspace').inert = false
  root.classList.remove('sidebar-open')
  sidebar.removeAttribute('role')
  sidebar.removeAttribute('aria-modal')
  trigger?.setAttribute('aria-expanded', 'false')
  if (mobileSidebar.matches) trigger?.focus({ preventScroll: true })
  sidebar.inert = mobileSidebar.matches
}

function updateSettingsNav() {
  if (store.page !== 'settings') return
  const sections = $$('.settings-section')
  if (!sections.length) return
  let best = sections[0].id.replace('settings-', '')
  for (const section of sections) {
    if (section.getBoundingClientRect().top <= 155) best = section.id.replace('settings-', '')
  }
  $$('[data-settings-nav]').forEach(button => button.classList.toggle('is-active', button.dataset.settingsNav === best))
}

async function discoverTrackerSamplesNow() {
  if (store.dirty) {
    toast('请先保存设置', '下载器地址或凭据有未保存修改。', 'error')
    return
  }
  try {
    const result = await api('/api/tracker-samples/discover', { method: 'POST' })
    const report = result?.report || {}
    const domains = report.domains || []
    const source = []
    if (report.transmission) source.push(`Transmission ${report.transmission}`)
    if (report.qbittorrent) source.push(`qBittorrent ${report.qbittorrent}`)
    await refreshStatus({ quiet: true })
    if (domains.length) {
      toast('Tracker 样本发现完成', `${domains.length} 个域名 · ${source.join(' · ') || '已更新缓存'} · 可到域名页查看样本状态`, 'success')
    } else if (report.errors?.length) {
      toast('没有发现 Tracker 样本', report.errors.join('；'), 'error')
    } else {
      toast('没有发现 Tracker 样本', '请确认下载器中存在这些 Tracker 的已完成种子。')
    }
  } catch (error) {
    toast('自动发现失败', error.message, 'error')
  }
}

function maintenancePauseFor(host) {
  return (store.state?.maintenancePaused || []).find(item => item.host === host)
}

function showMaintenancePauseNotice() {
  const paused = store.state?.maintenancePaused || []
  if (!paused.length) return
  const limit = store.state.maintenanceFailureLimit || 30
  const list = paused.map(item => `<li><strong>${esc(item.host)}</strong> · 连续失败 ${esc(item.failureStreak)} 次</li>`).join('')
  openModal(modalTemplate(
    '部分站点已暂停维护',
    `以下域名连续修复失败达到 ${limit} 次，已暂停维护，避免反复测速影响其他站点。`,
    `<ul>${list}</ul><p>现有 Hosts 映射保留。站点恢复后，请在域名页面选择“恢复维护”；关闭提醒不会恢复维护，下次打开网页仍会提醒。</p>`,
    '<button class="btn secondary" data-action="close-modal">知道了</button><button class="btn" data-action="view-paused-domains">查看域名</button>',
  ))
}

async function resumeDomainMaintenance(index) {
  const domain = store.config?.domains?.[index]
  if (!domain || !maintenancePauseFor(domain.host)) return
  if (!await confirmAction('恢复站点维护', `恢复 ${domain.host} 后将清零连续失败计数，下一轮维护会重新尝试。请先确认站点已恢复。`, '恢复维护')) return
  await api('/api/domain-resume', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host: domain.host }),
  })
  await refreshStatus({ quiet: true })
  renderPage(false, false)
  toast('已恢复维护', domain.host, 'success')
}
