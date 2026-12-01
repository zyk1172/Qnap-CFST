function renderSettings() {
  if (!store.configDraft) store.configDraft = deepClone(store.config)
  const config = store.configDraft
  return `
    ${pageHeader('设置', '按功能分区调整 CFST、验证、Repair、Hosts、Tracker 与 GitHub 同步。')}
    <div class="settings-layout">
      <aside class="card settings-nav">
        ${settingsNavButton('speed', '测速', 'bolt', true)}
        ${settingsNavButton('verify', '验证策略', 'shield')}
        ${settingsNavButton('repair', 'Repair 与优化', 'repair')}
        ${settingsNavButton('hosts', 'Hosts 与 Tracker', 'host')}
        ${settingsNavButton('sync', 'GitHub 同步', 'github')}
      </aside>
      <div>
        ${settingsSection('speed', 'CFST 测速', '控制 CloudflareSpeedTest 的候选生成、延迟和下载测速参数。', `
          <div class="form-grid">
            ${numberField('cfst.maxDelayMs', '延迟上限', config.cfst.maxDelayMs, 'ms')}
            ${numberField('cfst.maxLossRate', '最大丢包率', config.cfst.maxLossRate, '0 ~ 1', '0.01')}
            ${numberField('cfst.minSpeedMB', '最低下载速度', config.cfst.minSpeedMB, 'MB/s', '0.1')}
            ${numberField('cfst.threads', '测速线程', config.cfst.threads)}
            ${numberField('cfst.pingTimes', 'Ping 次数', config.cfst.pingTimes)}
            ${numberField('cfst.downloadCount', '下载测速数量', config.cfst.downloadCount)}
            ${numberField('cfst.downloadSeconds', '单 IP 下载时长', config.cfst.downloadSeconds, '秒')}
            ${numberField('cfst.runTimeoutMinutes', 'CFST 测速超时', config.cfst.runTimeoutMinutes, '分钟')}
            ${numberField('cfst.degradedDownloadMB', '冷却后恢复探测下载量', config.cfst.degradedDownloadMB, 'MB', '0.5')}
            ${numberField('cfst.degradedDownloadCount', '冷却后恢复探测数量（最多 5）', config.cfst.degradedDownloadCount, '个')}
            ${numberField('cfst.degradedDownloadSeconds', '冷却后恢复探测时长（最多 3 秒）', config.cfst.degradedDownloadSeconds, '秒')}
            ${numberField('cfst.rateLimitFallbackMinutes', '无 Retry-After 时冷却', config.cfst.rateLimitFallbackMinutes, '分钟')}
            ${textField('cfst.downloadUrl', '主测速 URL', config.cfst.downloadUrl, '', 'span-2')}
            <div class="field span-2"><label for="cfst-download-urls">其他测速 URL（每行一个）</label><textarea id="cfst-download-urls" data-config-path="cfst.downloadUrls" data-config-type="lines" rows="3">${esc((config.cfst.downloadUrls || []).join('\n'))}</textarea><span class="hint">按轮次选择可用源；每轮只测速一次。相同后端共享限流冷却。</span></div>
          </div>
          ${switchRow('cfst.ipv6', 'IPv6 IP 池', '开启后 CFST 使用 ipv6.txt 候选池。', config.cfst.ipv6)}
          <div class="alert info">自动任务遇到 429 或带 Retry-After 的 503 后暂停下载测速，冷却后先进行少量恢复探测。手动操作可跳过内部预算；新的服务端拒绝仍会记录并停止本轮下载。</div>
        `)}

        ${settingsSection('verify', '域名验证', '决定候选 IP 是否真正适用于目标站点，严格 HTTP 会识别挑战页和占位页。', `
          <div class="form-grid">
            ${numberField('verifyTimeoutSeconds', '验证超时', config.verifyTimeoutSeconds, '秒')}
            ${numberField('verify.httpRetries', 'HTTP 重试次数', config.verify.httpRetries)}
            ${numberField('verify.candidateLimit', '每轮每域名候选数', config.verify.candidateLimit)}
            ${numberField('verify.minBodyBytes', 'HTTP 200 最小正文', config.verify.minBodyBytes, 'bytes')}
            ${numberField('verify.maxRedirects', '最大跳转次数', config.verify.maxRedirects)}
            ${textField('verify.blockPatterns', '挑战页 / 占位页规则', config.verify.blockPatterns, '正则表达式', 'span-2')}
          </div>
          ${switchRow('verify.strictHttp', '严格 HTTP 验证', '要求最终 2xx，并检查正文大小与挑战页特征。', config.verify.strictHttp)}
          <div class="alert info" style="margin-top:14px">
            ${icon('info')}
            <div>
              <strong>域名策略类别</strong>
              <span>latency：验证域名后按低延迟优先；bandwidth：验证域名后按高吞吐优先；normal：不做 HTTP/Tracker 有效性验证，直接使用 CFST 候选中延迟最低的 IP；follow：不独立测速或验证，直接复用所选已有域名的当前映射 IP。</span>
            </div>
          </div>
        `)}

        ${settingsSection('repair', 'Repair 与完整优化', '自动维护默认只修复失效域名；Full Optimize 是显式的全局重新选择操作。', `
          <div class="form-grid">
            ${numberField('repairIntervalMinutes', 'Repair 间隔', config.repairIntervalMinutes, '分钟')}
            ${numberField('repair.timeSliceSeconds', '自动验证时间片', config.repair.timeSliceSeconds ?? 120, '秒；到期保存进度，提交结果与同步另行收尾')}
            ${numberField('repair.domainSliceSeconds', '每域名自动验证时间片', config.repair.domainSliceSeconds ?? 30, '秒；自动单次请求不超过此值一半')}
            ${numberField('repair.concurrency', '自动验证并发域名', config.repair.concurrency ?? 3, '1～8；Tracker 探测仍串行')}
            ${numberField('repair.continueAfterSeconds', '未完成验证续跑间隔', config.repair.continueAfterSeconds ?? 30, '秒；真实失败仍遵守站点退避')}
            ${numberField('repair.candidateTTLMinutes', '候选缓存 TTL', config.repair.candidateTTLMinutes, '分钟')}
            ${numberField('repair.candidateMinCount', '有效候选储备下限', config.repair.candidateMinCount, '0 关闭自动补充；按活动策略统计，最多 200 个')}
            ${numberField('repair.candidateRefreshMinutes', '候选补充最小间隔', config.repair.candidateRefreshMinutes, '分钟；仍遵守全局测速间隔与各源冷却')}
            ${numberField('repair.failureThreshold', '完整测速失败阈值', config.repair.failureThreshold, '次')}
            ${numberField('repair.refreshCooldownMinutes', '全局测速最小间隔', config.repair.refreshCooldownMinutes, '分钟')}
            ${numberField('repair.refreshMaxBackoffMinutes', 'Refresh 最大退避', config.repair.refreshMaxBackoffMinutes, '分钟')}
            ${numberField('optimize.intervalMinutes', '完整优化周期', config.optimize.intervalMinutes, '分钟')}
            ${numberField('optimize.retryMinutes', '优化失败重试', config.optimize.retryMinutes, '分钟')}
            ${numberField('bandwidth.maxDelayMs', 'Bandwidth 最大延迟', config.bandwidth.maxDelayMs, 'ms')}
            ${numberField('bandwidth.maxLossRate', 'Bandwidth 最大丢包率', config.bandwidth.maxLossRate, '0 ~ 1', '0.01')}
            ${numberField('bandwidth.minSpeedMB', 'Bandwidth 最低速度', config.bandwidth.minSpeedMB, 'MB/s', '0.1')}
          </div>
          ${switchRow('autoRepair', '自动 Smart Repair', '按 Repair 间隔检查当前映射；空闲时按储备下限补充候选。补充任务只更新候选池。', config.autoRepair)}
          ${switchRow('optimize.scheduledFull', '允许周期性全局优化', '开启后才会按完整优化周期重新选择所有域名。默认关闭；手动“完整优化”不受此开关影响。', config.optimize.scheduledFull)}
          <div class="alert info" style="margin-top:14px">
            ${icon('info')}
            <div>
              <strong>自动维护采用逐域名修复</strong>
              <span>自动验证保存已完成结果和剩余候选，未完成不计作失败。不同域名有限并发，探测开始至少间隔 250 ms；自动探测每个 IP 尝试一次。CFST 独立生成候选，不占用域名维护任务。手动操作继续使用完整配置并突破内部预算。</span>
            </div>
          </div>
        `)}

        ${settingsSection('hosts', 'Hosts 与 Tracker', '控制宿主机 Hosts、真实 Tracker announce，以及从 Transmission / qBittorrent 自动发现测试种子。', `
          <div class="form-grid">
            ${textField('hostsPath', 'Hosts 路径', config.hostsPath)}
            ${numberField('hosts.backupRetention', 'Hosts 备份保留', config.hosts.backupRetention, '份')}
            ${textField('hosts.legacyStateMapPath', '旧 hosts-map.tsv 导入路径', config.hosts.legacyStateMapPath, '', 'span-2')}
            ${textField('tracker.samplesPath', '手工 Tracker 样本文件', config.tracker.samplesPath, '', 'span-2')}
            ${numberField('tracker.retries', 'Tracker announce 重试', config.tracker.retries)}
            ${numberField('tracker.announcePort', 'Tracker announce 端口', config.tracker.announcePort)}
            ${textField('tracker.userAgent', 'Tracker User-Agent', config.tracker.userAgent)}
            ${textField('tracker.peerIdPrefix', 'Peer ID 前缀', config.tracker.peerIdPrefix)}
          </div>
          ${switchRow('autoApply', '自动应用与恢复 Hosts', '成功提交后写入宿主机及已选容器；启动和定时检查恢复受管区块。', config.autoApply)}
          <div class="section">
            <h3>容器 Hosts 管理</h3>
            <p class="hint">勾选目标并保存。取消勾选并保存后自动清理该容器的 CFHost 规则；停机或失败时保留清理任务并重试。单独清理也会关闭该容器的同步。Docker socket 权限很高，仅在可信网络启用。</p>
            ${store.state?.containerHostsError ? `<div class="alert info">${esc(store.state.containerHostsError)}</div>` : ''}
            ${containerHostsChoices(config)}
          </div>
          ${switchRow('tracker.realAnnounce', 'Tracker 真实 announce', '通过候选 IP 连接 Tracker。收到 HTTP 200 + 合法 bencode 后，一般 Tracker 业务错误仍算候选可达；但 Could not connect to tracker / Failed to connect to tracker 等明确上游连接失败的错误仍判失败并继续换候选。', config.tracker.realAnnounce)}
          ${switchRow('tracker.autoDiscover', '自动从下载器发现 Tracker 测试种子', 'Repair / Full Optimize 前自动读取已完成种子；不会暂停、重启、reannounce 或修改下载器任务。', config.tracker.autoDiscover)}

          <div class="alert info" style="margin-top:14px">
            ${icon('info')}
            <div>
              <strong>下载器地址要从 CFHost 容器内可访问</strong>
              <span>如果 Transmission / qBittorrent 运行在同一台 NAS 上，bridge 模式下通常填写 NAS 的局域网 IP，不要填写 127.0.0.1。自动发现只选已完成任务，并只读取 hash 与 Tracker URL。</span>
            </div>
          </div>

          <div class="form-grid">
            ${textField('tracker.autoSamplesPath', '自动样本缓存', config.tracker.autoSamplesPath, '', 'span-2')}
            ${numberField('tracker.discoveryTimeoutSeconds', '自动发现超时', config.tracker.discoveryTimeoutSeconds, '秒')}
            ${numberField('tracker.maxTrackerLookups', '下载器 Tracker 补查上限', config.tracker.maxTrackerLookups, '个完成任务（每个 Tracker 找到 1 个样本即停止）')}
          </div>

          <div class="grid cols-2 section">
            <div class="card" style="box-shadow:none">
              <div class="card-head"><div><h3 class="card-title">Transmission</h3><div class="card-subtitle">读取 torrent-get：hashString / leftUntilDone / trackers</div></div></div>
              <div class="card-body">
                ${switchRow('tracker.transmission.enabled', '启用 Transmission', '从 Transmission RPC 自动寻找目标 Tracker 的已完成种子。', config.tracker.transmission.enabled)}
                <div class="form-grid">
                  ${textField('tracker.transmission.url', 'RPC 地址', config.tracker.transmission.url, 'http://192.168.1.10:9091/transmission/rpc', 'span-2')}
                  ${textField('tracker.transmission.username', '用户名', config.tracker.transmission.username)}
                  ${passwordField('tracker.transmission.password', '密码', config.tracker.transmission.password)}
                </div>
              </div>
            </div>

            <div class="card" style="box-shadow:none">
              <div class="card-head"><div><h3 class="card-title">qBittorrent</h3><div class="card-subtitle">读取 completed torrents，并在需要时查询 trackers</div></div></div>
              <div class="card-body">
                ${switchRow('tracker.qbittorrent.enabled', '启用 qBittorrent', '通过 qB WebUI API 自动寻找目标 Tracker 的已完成种子。', config.tracker.qbittorrent.enabled)}
                <div class="form-grid">
                  ${textField('tracker.qbittorrent.url', 'WebUI 地址', config.tracker.qbittorrent.url, 'http://192.168.1.10:8080', 'span-2')}
                  ${textField('tracker.qbittorrent.username', '用户名', config.tracker.qbittorrent.username)}
                  ${passwordField('tracker.qbittorrent.password', '密码', config.tracker.qbittorrent.password)}
                </div>
              </div>
            </div>
          </div>

          <div class="page-actions" style="margin-top:14px">
            <button class="btn secondary small" data-action="discover-trackers">${icon('search')}立即从下载器发现</button>
          </div>
        `)}

        ${settingsSection('sync', 'GitHub 同步', '将映射和状态以一个原子 commit 发布给其他设备。', `
          <div class="form-grid">
            ${textField('sync.repository', '仓库', config.sync.repository)}
            ${textField('sync.branch', '分支', config.sync.branch)}
            ${textField('sync.tokenFile', 'Token 文件', config.sync.tokenFile, '', 'span-2')}
            ${textField('sync.commitMessage', 'Commit 信息', config.sync.commitMessage, '', 'span-2')}
          </div>
          ${switchRow('sync.enabled', '自动 GitHub 同步', 'Hosts 自动应用成功后，映射有变化时自动发布。', config.sync.enabled)}
        `)}

        <div id="save-bar" class="save-bar">
          <span>有未保存的设置更改</span>
          <div class="page-actions">
            <button class="btn secondary small" data-action="discard-settings">放弃</button>
            <button class="btn small" data-action="save-settings">${icon('check')}保存设置</button>
          </div>
        </div>
      </div>
    </div>
  `
}

function settingsNavButton(id, label, iconName, active = false) {
  return `<button data-settings-nav="${id}" class="${active ? 'is-active' : ''}">${icon(iconName)}<span>${esc(label)}</span></button>`
}

function settingsSection(id, title, description, content) {
  return `
    <section id="settings-${id}" class="card settings-section">
      <div class="card-head"><div><h2 class="card-title">${esc(title)}</h2><div class="card-subtitle">${esc(description)}</div></div></div>
      <div class="card-body">${content}</div>
    </section>
  `
}

function numberField(path, label, value, hint = '', step = '1') {
  return `<div class="field"><label for="config-${path}">${esc(label)}</label><input id="config-${path}" type="number" step="${step}" data-config-path="${path}" data-config-type="number" value="${esc(value)}">${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</div>`
}

function textField(path, label, value, placeholder = '', className = '') {
  return `<div class="field ${className}"><label for="config-${path}">${esc(label)}</label><input id="config-${path}" type="text" data-config-path="${path}" value="${esc(value)}" placeholder="${esc(placeholder)}"></div>`
}

function passwordField(path, label, value, placeholder = '') {
  return `<div class="field"><label for="config-${path}">${esc(label)}</label><input id="config-${path}" type="password" autocomplete="new-password" data-config-path="${path}" value="${esc(value)}" placeholder="${esc(placeholder)}"></div>`
}

function switchRow(path, title, description, checked) {
  return `
    <label class="switch-row">
      <span class="switch-copy"><strong>${esc(title)}</strong><small>${esc(description)}</small></span>
      <span class="switch"><input type="checkbox" aria-label="${esc(title)}" data-config-path="${path}" data-config-type="bool" ${checked ? 'checked' : ''}><span></span></span>
    </label>
  `
}

function emptyState(text) {
  return `<div class="empty-state">${esc(text)}</div>`
}

function jobLabel(kind) {
	if (kind === 'clear') return '清空 CFHost 规则'
  return ({ run: 'CFST 测速', repair: '智能 Repair', reserve: '补充候选', optimize: '完整优化', maintain: '单域名维护' })[kind] || kind || '任务'
}

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(element => { element.innerHTML = icon(element.dataset.icon) })
}

function animateNumbers() {
  if (reducedMotion.matches) return
  document.querySelectorAll('[data-animate-number]').forEach(element => {
    const target = Number(element.dataset.animateNumber) || 0
    const started = performance.now()
    const duration = 580
    const tick = now => {
      if (!element.isConnected) return
      const progress = reducedMotion.matches ? 1 : Math.min((now - started) / duration, 1)
      const eased = 1 - Math.pow(1 - progress, 4)
      element.textContent = Math.round(target * eased).toLocaleString()
      if (progress < 1) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

function containerHostsChoices(config) {
  const selected = config.hosts.containerTargets || []
  const pending = store.state?.containerCleanupPending || []
  const targets = new Map((store.state?.containerHosts || []).map(item => [item.name, item]))
  for (const name of [...selected, ...pending]) if (!targets.has(name)) targets.set(name, {name, state:'missing', status:'等待容器'})
  if (!targets.size) return emptyState('未发现容器；启用 Docker 控制后等待列表刷新。')
  return [...targets.values()].sort((a,b) => a.name.localeCompare(b.name)).map(item => `
    <div class="switch-row">
      <div class="switch-copy"><strong>${esc(item.name)}</strong><small>${esc(item.state)} · ${esc(pending.includes(item.name) ? '等待清理 · ' + (item.status || '等待重试') : item.status || '未同步')}</small></div>
      <button class="btn secondary small" data-clear-container-host="${esc(item.name)}">清理规则</button>
      <label class="switch"><input type="checkbox" aria-label="同步 ${esc(item.name)} 的 Hosts" data-container-host-target="${esc(item.name)}" ${selected.includes(item.name) ? 'checked' : ''}><span></span></label>
    </div>`).join('')
}
