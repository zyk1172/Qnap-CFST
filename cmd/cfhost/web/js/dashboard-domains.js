function unresolvedDomainsNow() {
  return (store.config?.domains || []).filter(domain => domain.enabled)
    .map(domain => ({ host: domain.host, ...domainHealthStatus(domain) }))
    .filter(item => item.kind !== 'ok')
}

function unresolvedNotice() {
  const pending = hostsMaintenanceBlocked() ? [] : unresolvedDomainsNow()
  const counts = statusCounts()
  const attention = counts.failed + counts.paused
  const order = { failed: 0, paused: 1, unverified: 2, queued: 3 }
  const shown = pending.sort((a, b) => order[a.kind] - order[b.kind]).slice(0, 4)
  return `
    <div id="dashboard-domain-notice" class="alert ${attention ? 'warning' : 'info'}" ${pending.length ? '' : 'hidden'}>
      <div id="dashboard-notice-icon" data-dashboard-live>${icon(attention ? 'warning' : 'clock')}</div>
      <div>
        <div id="dashboard-notice-copy" data-dashboard-live>
          <strong>${domainStatusSummary(counts)}</strong>
          ${shown.map(item => `<span class="alert-line">${esc(item.label)} · <code>${esc(item.host)}</code></span>`).join('')}
        </div>
        <button class="btn secondary small alert-action" data-nav="domains" data-domain-review>查看相关域名 ${icon('chevron')}</button>
      </div>
    </div>
  `
}

function renderDashboard() {
  const waitingUntil = budgetWaitUntil(store.state.lastError)
  const counts = statusCounts()
  const candidate = candidateStats()
  const history = [...(store.state.history || [])].reverse().slice(0, 5)
  const mapped = Object.keys(store.state.mappings || {}).length
  const actions = `
    <button class="btn secondary" data-job="repair">${icon('repair')}智能 Repair</button>
    <button class="btn" data-job="optimize">${icon('optimize')}完整优化</button>
  `

  return `
    ${pageHeader('概览', '查看 Cloudflare 优选、域名健康、自动修复与同步状态。', actions)}
    <div id="dashboard-job-notices" data-dashboard-live>
      ${store.state.lastError ? `
        <div class="alert ${waitingUntil ? 'warning' : ''}">${icon(waitingUntil ? 'clock' : 'warning')}<div><strong>${waitingUntil ? '等待自动测速间隔' : '最近任务失败'}</strong><span>${waitingUntil ? `自动任务最早 ${esc(fmtTime(waitingUntil))}；手动操作可跳过预算立即执行。` : esc(store.state.lastError)}</span></div></div>
      ` : ''}
      ${hostsMaintenanceBlocked() ? `<div class="alert warning">${icon('warning')}<div><strong>Hosts 异常，自动维护已暂停</strong><span>保留当前文件和映射，暂停站点探测与自动测速。恢复文件绑定后将自动恢复；也可手动 Repair 立即复查。</span><span>${esc(store.state.hostsMaintenance?.error || '文件绑定与 NAS 当前 Hosts 不一致')}</span>${store.state.hostsMaintenance?.nextCheck ? `<span>下次本地检查：${esc(fmtTime(store.state.hostsMaintenance.nextCheck))}</span>` : ''}</div></div>` : store.state.hostsBinding === 'unverified' ? `<div class="alert warning">${icon('warning')}<div><strong>宿主机 Hosts 绑定未验证</strong><span>请配置宿主机目录只读挂载及验证路径。</span></div></div>` : ''}
    </div>
    ${unresolvedNotice()}
    <div id="dashboard-hosts-notice" data-dashboard-live>
      ${store.state.hostsClearedAt && !store.config.autoApply ? `<div class="alert warning">${icon('info')}<div><strong>CFHost Hosts 规则已清空</strong><span>自动应用已关闭。下方保留的内部映射尚未写入 Hosts；点击“应用 Hosts”可重新应用。</span></div></div>` : ''}
    </div>
    <div id="dashboard-stats" class="grid cols-4 stat-grid" data-dashboard-live>
      ${statCard('运行状态', store.state.running ? jobLabel(store.state.currentJob) : '空闲', store.state.running ? '任务执行中' : '等待下一次计划任务', 'activity', store.state.running ? '' : 'success', false)}
      ${statCard('受管域名', counts.total, hostsMaintenanceBlocked() ? `${counts.unverified} 个状态待确认` : domainStatusSummary(counts, true), 'globe', 'info', true)}
      ${statCard('候选 IP', candidate.count, candidate.count ? `最低延迟 ${candidate.bestDelay.toFixed(1)} ms` : '尚未执行测速', 'network', '', true)}
      ${statCard('当前映射', mapped, store.state.lastOptimize ? `最近优化 ${fmtTime(store.state.lastOptimize, true)}` : '尚未完成完整优化', 'host', 'warning', true)}
    </div>

    <div class="grid split-main section">
      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">域名健康</h2><div class="card-subtitle">当前映射与最近验证状态</div></div>
          <button id="dashboard-domains-link" class="btn secondary small" data-nav="domains">查看全部 ${icon('chevron')}</button>
        </div>
        <div id="dashboard-health" class="card-body" data-dashboard-live>${renderHealthRows()}</div>
      </section>

      <section class="card">
        <div class="card-head"><div><h2 class="card-title">快捷操作</h2><div class="card-subtitle">常用维护操作</div></div></div>
        <div class="card-body">
          <div class="quick-grid">
            ${actionTile('run', '强制测速', '重新生成 CFST 候选', 'bolt')}
            ${actionTile('repair', '智能 Repair', '验证并修复失效映射', 'repair')}
            ${actionTile('optimize', '手动完整优化', '全局重测并重新选择所有域名', 'optimize')}
            ${actionTile('apply', '应用 Hosts', '写入当前已验证映射', 'host')}
            ${actionTile('clear', '全部清空', '仅清空 CFHost 添加的 Hosts 规则', 'trash', 'danger')}
            ${actionTile('sync', '同步 GitHub', '发布 hosts-map 与状态', 'sync')}
            ${actionTile('settings', '打开设置', '调整测速与策略', 'settings', '', true)}
          </div>
        </div>
      </section>
    </div>

    <div class="grid cols-2 section">
      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">最近任务</h2><div id="dashboard-history-count" class="card-subtitle" data-dashboard-live>最后 ${history.length} 次运行</div></div>
          <button class="btn secondary small" data-nav="operations">历史记录 ${icon('chevron')}</button>
        </div>
        <div id="dashboard-history" class="card-body" data-dashboard-live>${history.length ? `<div class="timeline">${history.map(historyTimelineItem).join('')}</div>` : emptyState('还没有运行记录')}</div>
      </section>
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">服务与同步</h2><div class="card-subtitle">调度器、Hosts 与 GitHub 状态</div></div></div>
        <div id="dashboard-service" class="card-body metric-stack" data-dashboard-live>
          ${infoLine('自动 Repair', store.config.autoRepair ? `每 ${store.config.repairIntervalMinutes} 分钟` : '关闭', store.config.autoRepair ? 'success' : '')}
          ${infoLine('周期全局优化', store.config.optimize.scheduledFull ? `每 ${store.config.optimize.intervalMinutes} 分钟` : '关闭（Repair 只修坏域名）', store.config.optimize.scheduledFull ? 'warning' : 'success')}
          ${infoLine('Hosts 自动应用', store.config.autoApply ? '启用' : '关闭', store.config.autoApply ? 'success' : '')}
          ${infoLine('GitHub 同步', syncSummary(), store.state.sync?.lastError ? 'danger' : store.state.sync?.lastSuccess ? 'success' : '')}
          ${store.state.migrationStatus ? infoLine('迁移状态', store.state.migrationStatus, 'info') : ''}
        </div>
      </section>
    </div>
  `
}

function updateDashboardStatus() {
  const template = document.createElement('template')
  template.innerHTML = renderDashboard()
  const notice = $('#dashboard-domain-notice')
  const nextNotice = template.content.getElementById(notice.id)
  if (nextNotice.hidden && notice.contains(document.activeElement)) $('#dashboard-domains-link').focus({ preventScroll: true })
  notice.hidden = nextNotice.hidden
  notice.className = nextNotice.className
  for (const section of $$('[data-dashboard-live]')) {
    const html = template.content.getElementById(section.id).innerHTML
    if (section.innerHTML !== html) section.innerHTML = html
  }
}

function statCard(label, value, foot, iconName, variant = '', animate = false) {
  return `
    <section class="card stat-card hoverable">
      <div class="stat-head"><span>${esc(label)}</span><span class="stat-icon ${variant}">${icon(iconName)}</span></div>
      <div class="stat-value" ${animate ? `data-animate-number="${Number(value) || 0}"` : ''}>${esc(value)}</div>
      <div class="stat-foot">${esc(foot)}</div>
    </section>
  `
}

function renderHealthRows() {
  const domains = (store.config.domains || []).filter(domain => domain.enabled)
  if (!domains.length) return emptyState('没有启用的域名')
  const mappings = store.state.mappings || {}
  return domains.slice(0, 8).map(domain => {
    const { kind, label, tone } = domainHealthStatus(domain)
    const detail = label === '直连待确认' ? 'Transmission 回报成功，CFHost 直连待确认，保留映射' : kind === 'ok' ? '映射可用' : label
    return `
      <div class="health-row">
        <span class="health-icon" style="color:var(--${tone}-ink)">${icon(domain.class === 'follow' ? 'sync' : domain.mode === 'tracker' ? 'activity' : 'globe')}</span>
        <div class="health-copy"><strong>${esc(domain.host)}</strong><small>${esc(detail)}</small></div>
        <span class="chip ${tone}"><span class="dot"></span>${mappings[domain.host] ? esc(mappings[domain.host]) : '未映射'}</span>
      </div>
    `
  }).join('')
}

function actionTile(action, title, description, iconName, tone = '', nav = false) {
  return `
    <button class="action-tile ${tone}" ${nav ? `data-nav="${action}"` : `data-op="${action}"`}>
      <span class="stat-icon ${tone}">${icon(iconName)}</span>
      <strong>${esc(title)}</strong><small>${esc(description)}</small>
    </button>
  `
}

function infoLine(label, value, variant = '') {
  const iconName = variant === 'danger' ? 'warning' : variant === 'success' ? 'check' : 'info'
  return `<div class="health-row"><span class="health-icon ${variant}">${icon(iconName)}</span><div class="health-copy"><strong>${esc(label)}</strong><small>${esc(value)}</small></div></div>`
}

function syncSummary() {
  const sync = store.state.sync || {}
  if (!store.config.sync.enabled) return '关闭'
  if (sync.lastError) return `失败 · ${sync.lastError}`
  if (sync.lastSuccess) return `最近成功 ${fmtTime(sync.lastSuccess, true)}`
  return '已启用 · 尚未发布'
}

function historyTimelineItem(item) {
  const waitingUntil = budgetWaitUntil(item.error)
  const success = !!item.success
  const unresolved = Number(item.unresolvedCount) || 0
  const names = item.unresolvedDomains || []
  const variant = waitingUntil ? 'warning' : !success ? 'danger' : unresolved ? 'warning' : 'success'
  const target = item.targetDomain ? `${esc(item.targetDomain)} · ` : ''
  const summary = waitingUntil ? `等待预算至 ${esc(fmtTime(waitingUntil))}；手动可立即执行` : success
    ? `${target}${item.mappingsBefore} → ${item.mappingsAfter} 映射 · ${item.candidateCount} 候选`
    : `${target}${esc(item.error || '执行失败')}`
  const leftover = success && unresolved
    ? `<small class="timeline-warning">${unresolved} 个域名未解析${names.length ? ` · ${esc(names.join('、'))}` : ''}</small>`
    : ''
  return `
    <div class="timeline-item">
      <span class="timeline-mark ${variant}">${icon(success && !unresolved ? 'check' : 'warning')}</span>
      <div class="timeline-copy"><strong>${esc(jobLabel(item.kind))}</strong><small>${summary}</small>${leftover}</div>
      <span class="timeline-time">${fmtTime(item.startedAt, true)}</span>
    </div>
  `
}

function trackerTorrentStatusLabel(status) {
  return ({
    0: '已停止',
    1: '等待校验',
    2: '校验中',
    3: '等待下载',
    4: '下载中',
    5: '等待做种',
    6: '做种中',
  })[Number(status)] || `未知（${status ?? '—'}）`
}

function trackerAnnounceStateLabel(state) {
  return ({
    0: 'Inactive',
    1: 'Waiting',
    2: 'Queued',
    3: 'Active',
  })[Number(state)] || `Unknown（${state ?? '—'}）`
}

function trackerUnixTime(value) {
  const seconds = Number(value) || 0
  return seconds > 0 ? fmtTime(new Date(seconds * 1000).toISOString()) : '—'
}

function trackerRuntimePanel(domain) {
  if (domain.mode !== 'tracker') return ''
  const entry = store.trackerRuntime?.[domain.host]
  if (!entry || entry.loading) {
    return `
      <div class="tracker-runtime-panel">
        <div class="tracker-runtime-head"><span>Transmission 状态</span><span class="chip info"><span class="dot"></span>读取中</span></div>
        <div class="domain-detail-wide"><span>实时状态</span><strong>正在读取此 Tracker 的 Transmission 汇报状态…</strong></div>
      </div>
    `
  }
  if (entry.error || !entry.data) {
    return `
      <div class="tracker-runtime-panel">
        <div class="tracker-runtime-head"><span>Transmission 状态</span><span class="chip warning"><span class="dot"></span>不可用</span></div>
        <div class="domain-detail-wide"><span>状态读取</span><strong>${esc(entry.error || '没有可用状态')}</strong></div>
      </div>
    `
  }

  const runtime = entry.data
  const trackerStatus = runtime.trackerStatus || 'Waiting'
  const statusLabel = ({
    Working: '正常',
    ConnectedMultiIP: '连接正常',
    Connected: '已连接（业务返回）',
    Partial: '部分失败',
    Error: '连接失败',
    Timeout: '超时',
    Waiting: '等待汇报',
    NoActive: '无活跃做种',
  })[trackerStatus] || trackerStatus
  const matched = Number(runtime.matchedTorrents) || 0
  const connected = Number(runtime.connectedTorrents) || 0
  const errors = Number(runtime.connectionFailures) || 0
  const connectedPercent = Number(runtime.connectedPercent) || 0
  const thresholdHealthy = errors <= 5 && connectedPercent >= 90
  const trackerVariant = trackerStatus === 'Working' || trackerStatus === 'Connected' || trackerStatus === 'ConnectedMultiIP'
    ? 'success'
    : trackerStatus === 'Waiting' || trackerStatus === 'NoActive' || (trackerStatus === 'Partial' && thresholdHealthy)
      ? 'warning'
      : 'danger'
  const seeding = Number(runtime.seedingTorrents) || 0
  const queued = Number(runtime.queuedTorrents) || 0
  const issues = Array.isArray(runtime.issues) ? runtime.issues : []
  const latestIssue = issues[0]
  const keepalive = runtime.keepalive || {}
  const keepaliveLabel = ({
    healthy: '健康',
    acceptable: '少量失败',
    waiting: '等待重报',
    observing: '观察中',
    observed: '观察完成',
    'reannounce-due': '准备重报',
    'reannounce-error': '重报失败',
    repair: '需要 Repair',
    idle: '空闲',
  })[keepalive.status] || (keepalive.status || '未触发')
  const rejectedIP = keepalive.rejectedIP || ''
  const repairText = rejectedIP
    ? `${keepaliveLabel} · 排除 ${rejectedIP}`
    : `${keepaliveLabel} · ${Number(keepalive.attempts) || 0}/3`

  return `
    <div class="tracker-runtime-panel">
      <div class="tracker-runtime-head">
        <span>Transmission 状态</span>
        <div class="domain-compact-chips">
          <span class="chip ${trackerVariant}"><span class="dot"></span>${esc(statusLabel)}</span>
          <span class="chip ${errors ? 'danger' : matched ? 'success' : 'warning'}">${errors ? `失败 ${errors}` : `匹配 ${matched}`}</span>
        </div>
      </div>
      <div class="domain-detail-grid tracker-runtime-grid">
        <div class="domain-detail-item"><span>Tracker 连接</span><strong class="${trackerVariant}">匹配 ${matched} · 连接 ${connected} · 失败 ${errors} · ${connectedPercent.toFixed(1)}%</strong></div>
        <div class="domain-detail-item"><span>做种</span><strong>做种 ${seeding} · 等待 ${queued}</strong></div>
        <div class="domain-detail-item"><span>最近 Announce</span><strong>${esc(trackerUnixTime(runtime.lastAnnounceTime))}</strong></div>
        <div class="domain-detail-item"><span>Repair / 保活</span><strong class="${errors ? 'danger' : ''}">${esc(repairText)}</strong></div>
      </div>
      <div class="domain-detail-wide tracker-result ${latestIssue ? 'danger' : trackerVariant}">
        <span>最近 Tracker 返回</span>
        <strong>${esc(latestIssue?.result || runtime.lastAnnounceResult || statusLabel)}</strong>
      </div>
    </div>
  `
}

function httpProbeMeta(domain) {
  if (domain.mode !== 'http') return { available: false, label: '—', variant: '', detail: '' }
  const runtime = store.state?.httpProbe?.[domain.host]
  if (!runtime?.available) return { available: false, label: '未探测', variant: '', detail: '' }
  const code = Number(runtime.statusCode) || 0
  const reachable = !!runtime.reachable
  return {
    available: true,
    reachable,
    code,
    label: code ? `HTTP ${code}` : '无 HTTP 响应',
    variant: reachable ? 'success' : 'danger',
    detail: runtime.detail || '',
  }
}

function httpRuntimePanel(domain) {
  if (domain.mode !== 'http') return ''
  const runtime = store.state?.httpProbe?.[domain.host]
  if (!runtime?.available) {
    return `
      <div class="tracker-runtime-panel">
        <div class="tracker-runtime-head"><span>HTTP 域名状态</span><span class="chip"><span class="dot"></span>未探测</span></div>
        <div class="domain-detail-wide"><span>探测状态</span><strong>尚未执行 HTTP 连通性验证；下一次 Repair、完整优化或单域名维护后会记录返回码。</strong></div>
      </div>
    `
  }

  const currentCode = Number(runtime.statusCode) || 0
  const successCode = Number(runtime.lastSuccessCode) || 0
  const failureCode = Number(runtime.lastFailureCode) || 0
  const reachable = !!runtime.reachable
  const variant = reachable ? 'success' : 'danger'
  const currentLabel = reachable
    ? (currentCode ? `HTTP ${currentCode} · 成功` : '连接成功')
    : (currentCode ? `HTTP ${currentCode} · 失败` : '连接失败 · 无 HTTP 响应')
  const successLabel = runtime.lastSuccessAt
    ? `${successCode ? `HTTP ${successCode}` : '成功'} · ${fmtTime(runtime.lastSuccessAt)}`
    : '—'
  const failureLabel = runtime.lastFailureAt
    ? `${failureCode ? `HTTP ${failureCode}` : '无 HTTP 响应'} · ${fmtTime(runtime.lastFailureAt)}`
    : '—'

  return `
    <div class="tracker-runtime-panel">
      <div class="tracker-runtime-head">
        <span>HTTP 域名状态</span>
        <div class="domain-compact-chips">
          <span class="chip ${variant}"><span class="dot"></span>${esc(currentLabel)}</span>
          <span class="chip ${currentCode ? variant : 'warning'}">${currentCode ? `Code ${currentCode}` : 'No Response'}</span>
        </div>
      </div>
      <div class="domain-detail-grid tracker-runtime-grid">
        <div class="domain-detail-item"><span>当前探测</span><strong class="${variant}">${esc(currentLabel)}</strong></div>
        <div class="domain-detail-item"><span>最近成功</span><strong>${esc(successLabel)}</strong></div>
        <div class="domain-detail-item"><span>最近失败</span><strong>${esc(failureLabel)}</strong></div>
        <div class="domain-detail-item"><span>最近检查</span><strong>${esc(fmtTime(runtime.checkedAt))}</strong></div>
      </div>
      <div class="domain-detail-wide tracker-result ${variant}">
        <span>HTTP 探测详情</span>
        <strong>${esc(runtime.detail || (reachable ? 'HTTP connectivity verified' : 'HTTP connectivity failed'))}</strong>
      </div>
    </div>
  `
}

function filteredDomains() {
  const domains = store.config.domains || []
  const query = store.domainQuery.trim().toLowerCase()
  const filtered = domains
    .map((domain, index) => ({ domain, index }))
    .filter(({ domain }) => {
      if (store.domainFilter === 'tracker' && (domain.mode !== 'tracker' || domain.class === 'follow')) return false
      if (store.domainFilter === 'enabled' && !domain.enabled) return false
      if (store.domainFilter === 'failed' && (!domain.enabled || domainHealthStatus(domain).kind === 'ok')) return false
      if (!query) return true
      return [domain.host, domain.follow, domain.class, domain.mode].some(value => String(value || '').toLowerCase().includes(query))
    })
    .sort((a, b) => {
      const trackerOrder = Number(b.domain.mode === 'tracker' && b.domain.class !== 'follow') - Number(a.domain.mode === 'tracker' && a.domain.class !== 'follow')
      return trackerOrder || a.index - b.index
    })
    .map(item => item.domain)
  return { domains, filtered }
}

function domainRowsHTML(domains, filtered) {
  const mappings = store.state.mappings || {}
  const statuses = store.state.domainStatus || {}
  const health = store.state.domainHealth || {}
  return filtered.length ? filtered.map(domain => {
    const realIndex = domains.indexOf(domain)
    const ip = mappings[domain.host]
    const domainHealth = health[domain.host] || {}
    const streak = domainHealth.failureStreak || 0
    const paused = !!maintenancePauseFor(domain.host)
    const sample = trackerSampleMeta(domain)
    const httpProbe = httpProbeMeta(domain)
    const maintaining = !!store.state?.running && store.state.currentJob === 'maintain' && store.state.currentDomain === domain.host
    const expanded = store.expandedDomainHost === domain.host
    const { label: healthLabel, tone: healthVariant } = domainHealthStatus(domain)
    const modeLabel = domain.class === 'follow' ? 'MAP' : domain.mode === 'tracker' ? 'TRK' : 'HTTP'
    const classLabel = domain.class === 'bandwidth' ? 'BW' : domain.class === 'normal' ? '普通' : domain.class === 'follow' ? '跟随' : 'LAT'
    const classVariant = domain.class === 'bandwidth' ? 'success' : domain.class === 'normal' ? 'warning' : domain.class === 'follow' ? 'primary' : 'info'
    const sampleCompact = domain.class === 'follow'
      ? (domain.follow ? `<span class="chip compact primary">→ ${esc(domain.follow)}</span>` : '')
      : domain.mode === 'tracker'
        ? `<span class="chip compact ${sample.variant}"><span class="dot"></span>${esc(sample.label)}</span>`
        : httpProbe.available
          ? `<span class="chip compact ${httpProbe.variant}"><span class="dot"></span>${esc(httpProbe.label)}</span>`
          : ''
    const detailItems = domain.class === 'follow'
      ? [
          ['跟随域名', domain.follow || '—'],
          ['当前 IP', ip || '—'],
          ['策略', 'follow · 直接复用目标域名当前 IP'],
          ['健康记录', domain.follow ? `由 ${domain.follow} 决定` : '未配置跟随目标'],
        ]
      : [
          ['配置', `${domain.endpoint || '/'} · ${domain.mode.toUpperCase()} / ${domain.class}`],
          ['当前 IP', ip || '—'],
          ['CFHost 探测', domain.mode === 'tracker' ? sample.label : httpProbe.label],
          ['健康记录', `连续失败 ${streak} · 最近成功 ${domainHealth.lastSuccess ? fmtTime(domainHealth.lastSuccess) : '—'}`],
          ['下次重试', domainHealth.nextCheck ? fmtTime(domainHealth.nextCheck) : '按维护计划检查'],
          ['候选遍历', candidateSweepText(domain.host)],
          ['失败类别', ({'configuration-or-authentication': '配置或认证', 'rate-limit': '站点限流', 'application-response': '业务响应未通过', 'restricted-edge': 'Cloudflare 边缘 IP 受限', dns: 'DNS 解析', tcp: 'TCP 建连', tls: 'TLS 握手', redirect: '跳转策略', 'http-transport': 'HTTP 请求或响应传输', 'upstream-http': '上游 HTTP 失败', network: '网络连接', http: 'HTTP 响应', unresolved: '尚未解决'})[domainHealth.failureClass] || '—'],
        ]

    return `
      <tr id="domain-row-${realIndex}" class="domain-main-row ${expanded ? 'is-expanded' : ''}">
        <td class="domain-primary-cell">
          <button class="domain-expand-button" data-domain-expand="${realIndex}" aria-expanded="${expanded ? 'true' : 'false'}" title="${expanded ? '收起详情' : '展开详情'}">
            <span class="domain-host-text" title="${esc(domain.host)}">${esc(domain.host)}</span>
            ${icon('chevron', 'domain-expand-chevron')}
          </button>
        </td>
        <td class="domain-meta-cell">
          <div class="domain-compact-chips">
            <span class="chip compact ${domain.class === 'follow' || domain.mode === 'tracker' ? 'primary' : ''}">${modeLabel}</span>
            <span class="chip compact ${classVariant}">${classLabel}</span>
          </div>
        </td>
        <td class="domain-ip-cell mono"><span class="domain-ip-text" title="${esc(ip || '未映射')}">${ip ? esc(ip) : '—'}</span></td>
        <td class="domain-status-cell">
          <div class="domain-status-compact">
            <span class="chip compact ${healthVariant}"><span class="dot"></span>${healthLabel}</span>
            ${sampleCompact}
          </div>
        </td>
        <td class="domain-actions-cell">
          <div class="table-actions domain-actions">
            ${paused ? `<button class="icon-button domain-action resume" data-resume-domain="${realIndex}" aria-label="恢复自动维护 ${esc(domain.host)}" title="恢复自动维护并清零连续失败计数" ${store.state?.running ? 'disabled' : ''}>${icon('play')}</button>` : ''}
            <button class="icon-button domain-action maintain" data-maintain-domain="${realIndex}" aria-label="手动维护 ${esc(domain.host)}" title="${domain.class === 'follow' ? '同步跟随域名当前 IP' : '手动维护一次，跳过自动维护限制'}" ${!domain.enabled || store.state?.running ? 'disabled' : ''}>${maintaining ? icon('activity') : icon(domain.class === 'follow' ? 'sync' : 'repair')}</button>
            <button class="icon-button domain-action edit" data-edit-domain="${realIndex}" aria-label="编辑 ${esc(domain.host)}" title="编辑">${icon('edit')}</button>
            <button class="icon-button domain-action toggle" data-toggle-domain="${realIndex}" aria-label="${domain.enabled ? '停用' : '启用'} ${esc(domain.host)}" title="${domain.enabled ? '停用' : '启用'}">${icon(domain.enabled ? 'pause' : 'play')}</button>
            <button class="icon-button domain-action delete" data-delete-domain="${realIndex}" aria-label="删除 ${esc(domain.host)}" title="删除">${icon('trash')}</button>
          </div>
        </td>
      </tr>
      ${expanded ? `
        <tr id="domain-detail-${realIndex}" class="domain-detail-row">
          <td colspan="5">
            <div class="domain-detail-panel">
              <div class="domain-detail-grid">
                ${detailItems.map(([label, value]) => `<div class="domain-detail-item"><span>${esc(label)}</span><strong class="${label === '当前 IP' ? 'mono' : ''}">${esc(value)}</strong></div>`).join('')}
              </div>
              ${domain.class === 'follow' ? `
                <div class="domain-detail-wide">
                  <span>跟随状态</span>
                  <strong>${esc(statuses[domain.host] || (domain.follow ? `等待同步 ${domain.follow}` : '未配置跟随目标'))}</strong>
                </div>
              ` : `
                <div class="domain-detail-wide">
                  <span>CFHost 探测详情</span>
                  <strong>${esc(domain.mode === 'tracker' ? (sample.detail || sample.label) : (httpProbe.detail || '尚未执行 HTTP 探测'))}</strong>
                </div>
                ${httpRuntimePanel(domain)}
                ${trackerRuntimePanel(domain)}
              `}
            </div>
          </td>
        </tr>
      ` : ''}
    `
  }).join('') : '<tr id="domain-empty"><td colspan="5" class="table-empty">没有符合条件的域名</td></tr>'
}

function updateDomainActions(actions, nextActions) {
  const incomingActions = new Map([...nextActions.children].map(button => [Object.keys(button.dataset)[0], button]))
  for (const button of [...actions.children]) {
    if (!incomingActions.has(Object.keys(button.dataset)[0])) button.remove()
  }
  const current = new Map([...actions.children].map(button => [Object.keys(button.dataset)[0], button]))
  let position = actions.firstElementChild
  for (const [action, incoming] of incomingActions) {
    const button = current.get(action) || incoming
    if (button !== incoming && button.outerHTML !== incoming.outerHTML) {
      button.disabled = incoming.disabled
      button.title = incoming.title
      button.setAttribute('aria-label', incoming.getAttribute('aria-label'))
      if (button.innerHTML !== incoming.innerHTML) button.innerHTML = incoming.innerHTML
    }
    if (button !== position) actions.insertBefore(button, position)
    position = button.nextElementSibling
  }
}

// Patch only the result region. Re-rendering the whole page would replace the
// focused search input and lose keystrokes typed while it is detached.
function updateDomainResults() {
  const { domains, filtered } = filteredDomains()
  const rows = $('#domain-rows')
  if (rows) {
    const active = document.activeElement
    const focusedRow = rows.contains(active) ? active.closest('.domain-main-row') : null
    const focusedAction = focusedRow && Object.keys(active.dataset).find(key => key.endsWith('Domain') || key === 'domainExpand')
    const template = document.createElement('template')
    template.innerHTML = domainRowsHTML(domains, filtered)
    const nextRows = [...template.content.children]
    const wanted = new Set(nextRows.map(row => row.id))
    for (const row of [...rows.children]) {
      if (!wanted.has(row.id)) row.remove()
    }
    const existing = new Map([...rows.children].map(row => [row.id, row]))
    let position = rows.firstElementChild
    for (const nextRow of nextRows) {
      const row = existing.get(nextRow.id) || nextRow
      if (row !== nextRow) {
        row.className = nextRow.className
        for (const [index, cell] of [...row.cells].entries()) {
          const nextCell = nextRow.cells[index]
          if (cell.outerHTML === nextCell.outerHTML) continue
          const toggle = cell.querySelector('.domain-expand-button')
          const panel = cell.querySelector('.domain-detail-panel')
          const actions = cell.querySelector('.domain-actions')
          if (toggle) {
            const nextToggle = nextCell.querySelector('.domain-expand-button')
            toggle.setAttribute('aria-expanded', nextToggle.getAttribute('aria-expanded'))
            toggle.title = nextToggle.title
          } else if (panel) {
            const nextPanel = nextCell.querySelector('.domain-detail-panel')
            if (panel.innerHTML !== nextPanel.innerHTML) panel.innerHTML = nextPanel.innerHTML
          } else if (actions) {
            updateDomainActions(actions, nextCell.querySelector('.domain-actions'))
          } else {
            cell.replaceWith(nextCell.cloneNode(true))
          }
        }
      }
      if (row !== position) rows.insertBefore(row, position)
      position = row.nextElementSibling
    }
    if (focusedRow && (document.activeElement !== active || active.disabled)) {
      const target = [...focusedRow.querySelectorAll('button:not(:disabled)')].find(button => focusedAction && focusedAction in button.dataset)
      const fallback = focusedRow.querySelector('.domain-expand-button')
      ;(focusedRow.isConnected ? target || fallback : $('#domain-search'))?.focus({ preventScroll: true })
    }
  }
  const count = $('#domain-count')
  if (count) count.textContent = `${filtered.length} / ${domains.length}`
}

function renderDomains() {
  const { domains, filtered } = filteredDomains()

  return `
    ${pageHeader('域名', '管理 Cloudflare 优选域名、Tracker 与跟随映射策略。', `<button class="btn" data-action="add-domain">${icon('plus')}添加域名</button>`)}
    <section class="card">
      <div class="card-body">
        <div class="toolbar domain-toolbar">
          <div class="search-field">${icon('search')}<input id="domain-search" type="search" value="${esc(store.domainQuery)}" aria-label="搜索域名、策略或跟随目标" placeholder="搜索域名、策略或跟随目标"></div>
          ${segmentedControl('域名筛选', 'domain-filter', store.domainFilter, [['all', '全部'], ['tracker', 'Tracker'], ['enabled', '已启用'], ['failed', '需关注']])}
          <span class="toolbar-spacer"></span>
          <span id="domain-count" class="chip info">${filtered.length} / ${domains.length}</span>
        </div>
        <div class="table-wrap domain-table-wrap">
          <table class="data-table domain-table">
            <colgroup>
              <col class="domain-col-host">
              <col class="domain-col-meta">
              <col class="domain-col-ip">
              <col class="domain-col-status">
              <col class="domain-col-actions">
            </colgroup>
            <thead><tr><th>域名</th><th>类型 / 策略</th><th>当前 IP</th><th>状态</th><th></th></tr></thead>
            <tbody id="domain-rows">
              ${domainRowsHTML(domains, filtered)}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `
}


function candidateSweepText(host) {
  const sweep = store.state.candidateSweeps?.[host]
  const request = store.state.manualQueue?.find(job => job.pending?.[host] || job.refreshTargets?.includes(host))
  const parts = []
  if (sweep?.remaining) parts.push(`已试 ${Object.keys(sweep.failed || {}).length} 个，剩余 ${sweep.remaining} 个候选`)
  if (request?.nextCheck && Date.parse(request.nextCheck) > Date.now()) parts.push(`${fmtTime(request.nextCheck)} 续跑`)
  return parts.join(' · ') || '无待遍历记录'
}
