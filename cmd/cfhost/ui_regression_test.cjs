const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

test('automatic continuation and background generation remain visible independently', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  f.context.infoLine = (label, value) => `${label}:${value}\n`
  f.context.fmtTime = value => value || '—'
  const before = ['candidates', 'operations'].map(page => f.pageRefreshSignature(page))
  f.store.state.manualQueue = [{ nextCheck: '2026-11-17T15:00:00+08:00', pending: { 'manual.example': {} } }]
  f.store.state.cfstSchedule = { progress: '下载测速 2/20' }
  f.store.state.candidateRefresh = { running: true, readyTargets: ['recover.example'] }
  f.store.state.automaticRepair = { passed: 3, failed: 1, pending: { 'slow.example': {} }, nextCheck: '2026-11-17T16:00:00+08:00' }
  const output = vm.runInContext('automaticMaintenanceInfo()', f.context)
  assert.match(output, /通过 3 · 失败 1 · 未完成 1/)
  assert.match(output, /下载测速 2\/20/)
  assert.match(output, /1 个域名待处理 · 2026-11-17T15:00:00/)
  assert.match(output, /域名维护独立执行/)
  assert.match(output, /2026-11-17T16:00:00/)
  assert.match(output, /1 个域名等待修复/)
  for (const [index, page] of ['candidates', 'operations'].entries()) assert.notEqual(f.pageRefreshSignature(page), before[index])
})

test('history distinguishes queued, unfinished and failed work with phase timings', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  f.context.fmtTime = value => value
  f.context.fmtDuration = value => `${value}ms`
  f.context.jobLabel = value => value
  f.context.row = { success: true, deferredCount: 1, stages: { samples: 10, verification: 1200, commit: 20 } }
  let output = vm.runInContext('historyRow(row)', f.context)
  assert.match(output, /等待续跑/)
  assert.match(output, /域名与候选验证 1200ms/)
  assert.doesNotMatch(output, />失败</)
  f.context.row = { success: true, queued: true }
  output = vm.runInContext('historyRow(row)', f.context)
  assert.match(output, /已排队/)
  assert.doesNotMatch(output, />成功</)
  f.context.row = { success: false, error: 'actual failure' }
  assert.match(vm.runInContext('historyRow(row)', f.context), />失败</)
})

test('automatic slice settings preserve numeric edits', () => {
  const f = fixture()
  f.store.configDraft.repair = {}
  f.context.updateSaveBar = () => {}
  for (const [name, value] of Object.entries({ timeSliceSeconds: 120, domainSliceSeconds: 30, concurrency: 3, continueAfterSeconds: 30 })) {
    f.listeners.input({ target: { dataset: { configPath: `repair.${name}`, configType: 'number' }, value: String(value) } })
    assert.equal(f.store.configDraft.repair[name], value)
  }
})

function fixture() {
  const listeners = {}
  const node = { classList: { contains: () => false }, addEventListener() {} }
  const context = vm.createContext({
    document: { addEventListener: (name, listener) => { listeners[name] = listener }, querySelector: () => node },
    window: { addEventListener() {} },
    matchMedia: () => ({ addEventListener() {} }),
    AbortController, setTimeout, clearTimeout,
  })
  for (const name of ['motion', 'core', 'interactions', 'events']) {
    const source = readFileSync(join(__dirname, 'web/js', `${name}.js`), 'utf8')
    vm.runInContext(name === 'events' ? source.replace(/\nboot\(\)\s*$/, '') : source, context)
  }
  vm.runInContext(`
    updateShellStatus = () => {}
    updateDashboardStatus = () => {}
    renderPage = () => {}
    createRipple = () => {}
    store.config = { cfst: { threads: 200 }, domains: [] }
    store.configDraft = deepClone(store.config)
    store.state = { running: false, mappings: {}, logs: [] }
  `, context)
  return { context, listeners, ...vm.runInContext('({ store, refreshStatus, persistConfig, pageRefreshSignature, handleClick })', context) }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

test('clear shortcut confirms scope and persists automatic-apply off', async () => {
  const f = fixture()
  const calls = []
  f.store.config.autoApply = true
  f.context.toast = () => {}
  f.context.jobLabel = value => value
  f.context.confirmAction = async (title, description, label, danger) => {
    assert.match(description, /其他内容/)
    assert.match(description, /关闭自动应用/)
    assert.equal(danger, true)
    return true
  }
  f.context.api = async (path, options) => {
    calls.push([path, options?.method])
    return path === '/api/hosts/clear' ? { removedRules: 3, autoApply: false } : { running: false, hostsClearedAt: '2026-11-17T00:00:00+08:00', logs: [] }
  }
  await f.handleClick({ target: { closest: selector => selector === '[data-op]' ? { dataset: { op: 'clear' } } : null } })
  assert.deepEqual(calls.map(c => c[0]), ['/api/hosts/clear', '/api/status'])
  assert.equal(calls[0][1], 'POST')
  assert.equal(f.store.config.autoApply, false)
  assert.equal(f.store.configSaving, false)
})

test('canceling clear or unsaved settings never changes Hosts', async () => {
  const f = fixture()
  let requests = 0, confirmations = 0
  f.context.api = async () => { requests++; return {} }
  f.context.toast = () => {}
  f.context.confirmAction = async () => { confirmations++; return false }
  await vm.runInContext('clearHosts()', f.context)
  assert.equal(confirmations, 1)
  assert.equal(requests, 0)
  f.store.dirty = true
  await vm.runInContext('clearHosts()', f.context)
  assert.equal(confirmations, 1)
  assert.equal(requests, 0)
})

test('container clear removes only its target from saved settings and preserves in-flight edits', async () => {
  const f = fixture()
  const started = deferred()
  const pending = deferred()
  const calls = []
  f.store.config.hosts = { containerTargets: ['test-target', 'other-target'] }
  f.store.configDraft.hosts = { containerTargets: ['test-target', 'other-target'] }
  f.context.confirmAction = async () => true
  f.context.toast = () => {}
  f.context.updateSaveBar = () => {}
  f.context.api = async (path, options) => {
    calls.push(path)
    if (path === '/api/hosts/container/clear') {
      assert.equal(options.method, 'POST')
      assert.equal(JSON.parse(options.body).name, 'test-target')
      started.resolve()
      return pending.promise
    }
    assert.equal(path, '/api/status')
    return { containerCleanupPending: ['test-target'] }
  }
  const clearing = f.handleClick({ target: {
    closest: selector => selector === '[data-clear-container-host]' ? { dataset: { clearContainerHost: 'test-target' } } : null,
  } })
  await started.promise
  assert.equal(f.store.configSaving, true)
  f.listeners.input({ target: { dataset: { configPath: 'cfst.threads', configType: 'number' }, value: '321' } })
  f.listeners.change({ target: { dataset: { containerHostTarget: 'another-target' }, checked: true } })
  await assert.rejects(f.persistConfig(f.store.configDraft), /配置正在保存/)
  pending.resolve({ status: 'pending' })
  await clearing
  assert.deepEqual(calls, ['/api/hosts/container/clear', '/api/status'])
  assert.deepEqual([...f.store.config.hosts.containerTargets], ['other-target'])
  assert.deepEqual([...f.store.configDraft.hosts.containerTargets], ['another-target', 'other-target'])
  assert.equal(f.store.configDraft.cfst.threads, 321)
  assert.equal(f.store.dirty, true)
  assert.equal(f.store.configSaving, false)
})

test('budget deferrals are waiting states while real failures remain errors', () => {
  const f = fixture()
  f.context.jobLabel = value => value
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  const wait = 'CFST deferred until 2026-11-17T00:23:34+08:00; cached candidates remain available for verification'
  f.context.wait = wait
  assert.equal(vm.runInContext('budgetWaitUntil(wait)', f.context), '2026-11-17T00:23:34+08:00')
  assert.match(vm.runInContext('historyRow({kind:"optimize", error:wait, success:false})', f.context), /等待预算/)
  assert.equal(vm.runInContext('budgetWaitUntil("HTTP 403")', f.context), '')
  assert.match(vm.runInContext('historyRow({kind:"optimize", error:"HTTP 403", success:false})', f.context), /失败/)
})

test('HTTP probe and rate limit changes invalidate their visible pages', () => {
  const { store, pageRefreshSignature } = fixture()
  const domains = pageRefreshSignature('domains')
  store.state.httpProbe = { 'origin.example': { available: true, statusCode: 403 } }
  assert.notEqual(pageRefreshSignature('domains'), domains)
  const operations = pageRefreshSignature('operations')
  store.state.cfstRateLimit = { active: true, statusCode: 429 }
  assert.notEqual(pageRefreshSignature('operations'), operations)
})

test('Hosts pause invalidates pages and never presents old mappings as healthy', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/dashboard-domains.js'), 'utf8'), f.context)
  f.store.config.domains = [{ host: 'old.example', enabled: true, class: 'latency', mode: 'http' }]
  f.store.state.mappings = { 'old.example': '104.16.0.1' }
  const dashboard = f.pageRefreshSignature('dashboard')
  const domains = f.pageRefreshSignature('domains')
  f.store.state.hostsMaintenance = { blocked: true, error: 'binding differs', nextCheck: '2026-11-16T16:00:00Z' }
  assert.notEqual(f.pageRefreshSignature('dashboard'), dashboard)
  assert.notEqual(f.pageRefreshSignature('domains'), domains)
  const counts = vm.runInContext('statusCounts()', f.context)
  assert.equal(counts.ok, 0)
  assert.equal(counts.unverified, 1)
  assert.match(vm.runInContext('renderHealthRows()', f.context), /状态待确认/)
  assert.doesNotMatch(vm.runInContext('renderHealthRows()', f.context), /chip success/)
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  f.store.state.candidateReserve = { status: 'ready', usableCount: 0, minimumCount: 10 }
  assert.match(vm.runInContext('candidateReserveInfo()', f.context), /候选自动补充已暂停/)
  f.store.state.hostsMaintenance = { blocked: false }
  assert.equal(vm.runInContext('statusCounts().ok', f.context), 1)
  f.store.state.hostsBinding = 'diverged'
  assert.equal(vm.runInContext('statusCounts().ok', f.context), 0)
})

test('a retained Transmission mapping stays visible as direct verification pending', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/dashboard-domains.js'), 'utf8'), f.context)
  const host = 'tracker.example'
  f.store.config.domains = [{ host, enabled: true, class: 'latency', mode: 'tracker' }]
  f.store.state.mappings = { [host]: '104.16.0.1' }
  f.store.state.domainStatus = { [host]: 'retained · 104.16.0.1 · Transmission announce accepted · direct unconfirmed · TLS handshake failed' }
  f.store.state.domainHealth = { [host]: { failureClass: 'tls' } }
  f.store.expandedDomainHost = host
  const counts = vm.runInContext('statusCounts()', f.context)
  assert.equal(counts.ok, 0)
  assert.equal(counts.failed, 0)
  assert.equal(counts.unverified, 1)
  assert.match(vm.runInContext('renderHealthRows()', f.context), /Transmission 回报成功，CFHost 直连待确认/)
  const rows = vm.runInContext('domainRowsHTML(store.config.domains, store.config.domains)', f.context)
  assert.match(rows, /直连待确认/)
  assert.match(rows, /TLS 握手/)
  f.store.state.domainStatus[host] = f.store.state.domainStatus[host].replace('direct unconfirmed', 'direct probe failed')
  assert.equal(vm.runInContext('statusCounts().unverified', f.context), 1)
})

test('paused logs ignore new live log lines', () => {
  const { store, pageRefreshSignature } = fixture()
  store.logPaused = true
  store.frozenLogs = ['frozen']
  const before = pageRefreshSignature('logs')
  store.state.logs.push('new live line')
  assert.equal(pageRefreshSignature('logs'), before)
})

test('copy logs uses the current search and paused snapshot', async () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  const copies = []
  f.context.navigator = { clipboard: { writeText: async text => copies.push(text) } }
  f.context.toast = () => {}
  f.store.logPaused = true
  f.store.logQuery = 'Tracker'
  f.store.frozenLogs = ['tracker verified', 'CFST candidate']
  f.store.state.logs = [...f.store.frozenLogs, 'tracker detail from after pause']
  vm.runInContext('updateLogResults()', f.context)
  await f.handleClick({ target: { closest: selector => selector === '[data-action]' ? { dataset: { action: 'copy-logs' } } : null } })
  assert.deepEqual(copies, ['tracker verified'])
})

test('copy logs excludes matching lines received while the search field blocks a poll render', async () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  const copies = []
  f.context.navigator = { clipboard: { writeText: async text => copies.push(text) } }
  f.context.toast = () => {}
  f.context.document.activeElement = { tagName: 'INPUT' }
  f.store.page = 'logs'
  f.store.logQuery = 'Tracker'
  f.store.state.logs = ['tracker on screen', 'CFST other line']
  vm.runInContext('updateLogResults()', f.context)
  f.context.api = async () => ({ logs: [...f.store.state.logs, 'tracker new line'] })
  await f.refreshStatus()
  const copy = { target: { closest: selector => selector === '[data-action]' ? { dataset: { action: 'copy-logs' } } : null } }
  await f.handleClick(copy)
  vm.runInContext('updateLogResults()', f.context)
  await f.handleClick(copy)
  assert.deepEqual(copies, ['tracker on screen', 'tracker on screen\ntracker new line'])
})

test('overview and domain filters distinguish queued checks from failures and disabled domains', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/dashboard-domains.js'), 'utf8'), f.context)
  f.store.config.domains = [
    { host: 'queued.example', enabled: true },
    { host: 'failed.example', enabled: true },
    { host: 'disabled.example', enabled: false },
  ]
  f.store.state.mappings = { 'queued.example': '104.16.0.1' }
  f.store.state.domainStatus = { 'queued.example': 'unresolved · verification deferred · continuation pending' }
  f.store.state.automaticRepair = { pending: { 'queued.example': {} } }
  f.store.domainFilter = 'failed'
  assert.equal(vm.runInContext('statusCounts().queued', f.context), 1)
  assert.equal(vm.runInContext('statusCounts().failed', f.context), 1)
  const output = vm.runInContext('unresolvedNotice()', f.context)
  assert.match(output, /等待验证续跑/)
  assert.doesNotMatch(output, /verification deferred|disabled\.example/)
  assert.equal(vm.runInContext('filteredDomains().filtered.map(domain => domain.host).join(",")', f.context), 'queued.example,failed.example')
})

test('configuration and status reads time out during startup and manual refresh', async () => {
  const f = fixture()
  const timeouts = []
  const requests = []
  f.context.setTimeout = callback => { timeouts.push(callback); return timeouts.length }
  f.context.clearTimeout = () => {}
  f.context.api = (path, { signal }) => new Promise((_, reject) => {
    requests.push(path)
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  })
  const load = vm.runInContext('loadAll()', f.context)
  assert.deepEqual(requests, ['/api/config', '/api/status'])
  timeouts.forEach(expire => expire())
  await assert.rejects(load, /请求超时/)
  assert.equal(f.store.state.logs.length, 0)
})

test('command selection keeps the accessible option in view', () => {
  const f = fixture()
  const inputAttrs = new Map([['aria-expanded', 'true'], ['aria-activedescendant', 'command-option-0']])
  const input = {
    getAttribute: key => inputAttrs.get(key),
    setAttribute: (key, value) => inputAttrs.set(key, value),
  }
  const selection = ['true', 'false']
  let scrolled = false
  const options = selection.map((_, index) => ({
    id: `command-option-${index}`,
    setAttribute: (key, value) => { if (key === 'aria-selected') selection[index] = value },
    scrollIntoView: ({ block }) => { scrolled = block === 'nearest' },
  }))
  f.context.document.querySelector = () => input
  f.context.document.getElementById = id => options.find(option => option.id === id)
  f.store.commandItems = [{ label: '概览' }, { label: '域名' }]
  vm.runInContext('selectCommand(1)', f.context)
  assert.deepEqual(selection, ['false', 'true'])
  assert.equal(inputAttrs.get('aria-activedescendant'), 'command-option-1')
  assert.equal(scrolled, true)
})

test('concurrent status polls share one request and recover after a failure', async () => {
  const f = fixture()
  const pending = deferred()
  let requests = 0
  f.context.api = () => { requests++; return pending.promise }
  const polls = [f.refreshStatus(), f.refreshStatus(), f.refreshStatus()]
  assert.equal(requests, 1)
  pending.reject(new Error('connection lost'))
  await Promise.all(polls)
  assert.equal(f.store.connectionError, 'connection lost')
  assert.equal(f.store.statusRequest, null)
  f.context.api = () => { requests++; return Promise.resolve({ logs: ['reconnected'] }) }
  await f.refreshStatus()
  assert.equal(requests, 2)
  assert.equal(f.store.state.logs[0], 'reconnected')
  assert.equal(f.store.connectionError, '')
})

test('status poll timeout aborts and allows reconnection', async () => {
  const f = fixture()
  let timeout
  f.context.setTimeout = callback => { timeout = callback; return 1 }
  f.context.clearTimeout = () => {}
  f.context.api = (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('timed out')))
  })
  const poll = f.refreshStatus()
  timeout()
  await poll
  assert.equal(f.store.connectionError, 'timed out')
  assert.equal(f.store.statusRequest, null)
})

for (const olderResult of ['success', 'failure']) {
  test(`manual refresh supersedes a late poll ${olderResult} and shares its read with the next poll`, async () => {
    const f = fixture()
    const slow = deferred()
    const fresh = deferred()
    const statuses = [slow, fresh]
    f.context.api = async path => path === '/api/config' ? { domains: [] } : statuses.shift().promise
    const oldPoll = f.refreshStatus()
    const reload = vm.runInContext('loadAll()', f.context)
    const nextPoll = f.refreshStatus()
    assert.equal(statuses.length, 0)
    fresh.resolve({ mappings: { 'domain.example': '172.67.10.55' } })
    await Promise.all([reload, nextPoll])
    const checkedAt = f.store.statusCheckedAt
    if (olderResult === 'success') slow.resolve({ mappings: { 'domain.example': '172.67.10.1' } })
    else slow.reject(new Error('old poll unavailable'))
    await oldPoll
    assert.equal(f.store.state.mappings['domain.example'], '172.67.10.55')
    assert.equal(f.store.statusCheckedAt, checkedAt)
    assert.equal(f.store.connectionError, '')
  })
}

test('configuration refresh failure leaves a successful status read connected', async () => {
  const f = fixture()
  f.store.connectionError = 'previous outage'
  f.context.api = async path => {
    if (path === '/api/config') throw new Error('config read failed')
    return { logs: ['service connected'] }
  }
  f.context.toast = () => {}
  const refresh = { dataset: { action: 'refresh' }, getAttribute: () => null, setAttribute() {}, removeAttribute() {} }
  await f.handleClick({ target: { closest: selector => selector === '[data-action]' ? refresh : null } })
  assert.equal(f.store.connectionError, '')
  assert.equal(f.store.state.logs[0], 'service connected')
})

test('overview polls update the status regions without calling the route renderer', async () => {
  const f = fixture()
  f.store.renderSignature = f.pageRefreshSignature()
  f.context.api = async () => ({ ...f.store.state, automaticRepair: { pending: { 'domain.example': {} } } })
  f.context.renderPage = () => assert.fail('poll replaced the overview')
  let updates = 0
  f.context.updateDashboardStatus = () => { updates++ }
  await f.refreshStatus()
  await f.refreshStatus()
  assert.equal(updates, 1)
})

test('failed settings saves preserve the saved configuration and draft', async () => {
  const f = fixture()
  f.store.configDraft.cfst.threads = 123
  f.store.dirty = true
  f.context.api = () => Promise.reject(new Error('disk full'))
  await assert.rejects(f.persistConfig(f.store.configDraft), /disk full/)
  assert.equal(f.store.config.cfst.threads, 200)
  assert.equal(f.store.configDraft.cfst.threads, 123)
  assert.equal(f.store.dirty, true)
  assert.equal(f.store.configSaving, false)
})

test('edits made during a slow save remain unsaved instead of disappearing', async () => {
  const f = fixture()
  const pending = deferred()
  f.store.configDraft.cfst.threads = 123
  f.store.dirty = true
  f.context.api = (_, options) => { const saved = JSON.parse(options.body); return pending.promise.then(() => saved) }
  const save = f.persistConfig(f.store.configDraft)
  f.store.configDraft.cfst.threads = 124
  pending.resolve()
  await save
  assert.equal(f.store.config.cfst.threads, 123)
  assert.equal(f.store.configDraft.cfst.threads, 124)
  assert.equal(f.store.dirty, true)
})

test('overlapping config writes and domain writes with a settings draft are blocked', async () => {
  const f = fixture()
  let requests = 0
  f.context.api = (_, options) => { requests++; return Promise.resolve(JSON.parse(options.body)) }
  const first = f.persistConfig(f.store.configDraft)
  await assert.rejects(f.persistConfig(f.store.configDraft), /正在保存/)
  await first
  assert.equal(requests, 1)
  assert.equal(f.store.dirty, false)
  f.store.configDraft.cfst.threads = 123
  f.store.dirty = true
  await assert.rejects(f.persistConfig(f.store.config), /未保存/)
  assert.equal(requests, 1)
  assert.equal(f.store.configDraft.cfst.threads, 123)
})

test('new settings edits do not undo domains or server normalization from a pending save', async () => {
  const f = fixture()
  const pending = deferred()
  f.context.api = () => pending.promise
  const save = f.persistConfig({ cfst: { threads: 200 }, domains: [{ host: 'new.example' }] })
  f.store.configDraft.cfst.threads = 123
  pending.resolve({ cfst: { threads: 200, normalized: true }, domains: [{ host: 'new.example' }] })
  await save
  assert.equal(f.store.configDraft.cfst.threads, 123)
  assert.equal(f.store.configDraft.cfst.normalized, true)
  assert.equal(f.store.configDraft.domains[0].host, 'new.example')
  assert.equal(f.store.dirty, true)
})

test('canceling refresh keeps the settings draft without reading the API', async () => {
  const f = fixture()
  f.store.configDraft.cfst.threads = 123
  f.store.dirty = true
  f.context.confirmAction = () => Promise.resolve(false)
  f.context.api = () => { throw new Error('refresh should not request data') }
  const refresh = { dataset: { action: 'refresh' }, getAttribute: () => null }
  await f.handleClick({ target: { closest: selector => selector === '[data-action]' ? refresh : null } })
  assert.equal(f.store.configDraft.cfst.threads, 123)
  assert.equal(f.store.dirty, true)
})

test('domain save failures produce a toast instead of an unhandled rejection', async () => {
  const f = fixture()
  const pending = deferred()
  f.context.saveDomain = () => Promise.reject(new Error('duplicate domain'))
  f.context.toast = (title, message, type) => pending.resolve({ title, message, type })
  f.listeners.click({ target: { closest: selector => selector === '[data-save-domain]' ? { dataset: { saveDomain: 'new' } } : null } })
  const result = await pending.promise
  assert.equal(result.message, 'duplicate domain')
  assert.equal(result.type, 'error')
})

test('opening a page lists paused domains safely; polling does not reopen the notice', async () => {
  const f = fixture()
  const modals = []
  f.context.openModal = html => modals.push(html)
  f.store.state.maintenanceFailureLimit = 30
  f.store.state.maintenancePaused = [{ host: '<offline.example>', failureStreak: 131 }]
  vm.runInContext('showMaintenancePauseNotice()', f.context)
  assert.equal(modals.length, 1)
  assert.match(modals[0], /部分站点已暂停维护/)
  assert.match(modals[0], /&lt;offline.example&gt;/)
  assert.match(modals[0], /131/)
  f.context.api = () => Promise.resolve(f.store.state)
  await f.refreshStatus()
  await f.refreshStatus()
  assert.equal(modals.length, 1)
  // A fresh page opening calls the notice again, without a persistent dismissal.
  vm.runInContext('showMaintenancePauseNotice()', f.context)
  assert.equal(modals.length, 2)
})

test('no paused domains means no popup; resume requires explicit confirmation', async () => {
  const f = fixture()
  let popups = 0, requests = 0
  f.context.openModal = () => popups++
  vm.runInContext('showMaintenancePauseNotice()', f.context)
  assert.equal(popups, 0)
  f.store.config.domains = [{ host: 'offline.example', enabled: true }]
  f.store.state.maintenancePaused = [{ host: 'offline.example', failureStreak: 30 }]
  f.context.confirmAction = () => Promise.resolve(false)
  f.context.api = () => { requests++; return Promise.resolve({}) }
  await vm.runInContext('resumeDomainMaintenance(0)', f.context)
  assert.equal(requests, 0)
  f.context.confirmAction = () => Promise.resolve(true)
  f.context.toast = () => {}
  f.context.api = (path, options) => {
    requests++
    if (path === '/api/domain-resume') {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { host: 'offline.example' })
      return Promise.resolve({ status: 'resumed' })
    }
    return Promise.resolve({ maintenancePaused: [], domainHealth: { 'offline.example': { failureStreak: 0 } } })
  }
  await vm.runInContext('resumeDomainMaintenance(0)', f.context)
  assert.equal(requests, 2)
  assert.equal(f.store.state.maintenancePaused.length, 0)
})


test('candidate and operation pages refresh for cooldown and admission changes', () => {
  const { store, pageRefreshSignature } = fixture()
  for (const page of ['candidates', 'operations']) {
    const before = pageRefreshSignature(page)
    store.state.cfstSchedule = { nextAllowedAt: new Date().toISOString(), reason: page }
    assert.notEqual(pageRefreshSignature(page), before)
  }
})

test('reserve eligibility changes refresh both candidate and operation pages', () => {
  const { store, pageRefreshSignature } = fixture()
  const before = ['candidates', 'operations'].map(page => pageRefreshSignature(page))
  store.state.candidateReserve = { status: 'ready', usableCount: 0, minimumCount: 10 }
  for (const [index, page] of ['candidates', 'operations'].entries()) {
    assert.notEqual(pageRefreshSignature(page), before[index])
  }
})

test('reserve settings preserve explicit zero and numeric interval through edits', () => {
  const f = fixture()
  f.store.configDraft.repair = { candidateMinCount: 10, candidateRefreshMinutes: 360 }
  f.context.updateSaveBar = () => {}
  f.listeners.input({ target: { dataset: { configPath: 'repair.candidateMinCount', configType: 'number' }, value: '0' } })
  f.listeners.input({ target: { dataset: { configPath: 'repair.candidateRefreshMinutes', configType: 'number' }, value: '360' } })
  assert.equal(f.store.configDraft.repair.candidateMinCount, 0)
  assert.equal(f.store.configDraft.repair.candidateRefreshMinutes, 360)
})

test('reserve display separates expired storage from usable reserve and cooldown', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  f.context.infoLine = (label, value) => `${label}:${value}`
  f.context.fmtTime = value => value
  f.store.state.candidateReserve = { status: 'waiting', freshCount: 0, usableCount: 0, minimumCount: 10, nextAllowedAt: '2026-11-12T20:00:00+08:00' }
  const output = vm.runInContext('candidateReserveInfo()', f.context)
  assert.match(output, /有效候选储备:0\/10/)
  assert.match(output, /等待补充间隔或源冷却/)
  assert.match(output, /2026-11-12T20:00:00\+08:00/)
})

test('expired provider cooldown displays recovery pending without a new scan', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  f.store.state.cfstRateLimit = { active: true, mode: 'cooldown', detectedAt: '2026-01-01T00:00:00Z', until: new Date(Date.now() - 60000).toISOString() }
  assert.equal(vm.runInContext('cfstCooldownMeta().label', f.context), '待恢复验证')
  f.store.state.cfstRateLimit.until = new Date(Date.now() + 3600000).toISOString()
  assert.equal(vm.runInContext('cfstCooldownMeta().label', f.context), '冷却中')
})


test('additional download source input stays a list through settings edits', () => {
  const f = fixture()
  f.context.updateSaveBar = () => {}
  f.listeners.input({ target: { dataset: { configPath: 'cfst.downloadUrls', configType: 'lines' }, value: 'https://cf.xiu2.xyz/url\n\n https://speed.cloudflare.com/__down?bytes=5000000 ' } })
  assert.deepEqual(Array.from(f.store.configDraft.cfst.downloadUrls), ['https://cf.xiu2.xyz/url', 'https://speed.cloudflare.com/__down?bytes=5000000'])
})

test('one cooling source is not displayed as a global download freeze', () => {
  const f = fixture()
  vm.runInContext(readFileSync(join(__dirname, 'web/js/candidates-ops-logs.js'), 'utf8'), f.context)
  f.store.state.cfstSources = { first: { rateLimit: { active: true, until: new Date(Date.now() + 3600000).toISOString() } }, second: { rateLimit: { active: false } } }
  assert.equal(vm.runInContext('cfstCooldownMeta().active', f.context), false)
  assert.equal(vm.runInContext('cfstCooldownMeta().label', f.context), '部分源冷却')
})

test('Tracker UI marks a multi-IP report as a healthy connection', () => {
  const f = fixture()
  f.store.config.tracker = { realAnnounce: true }
  for (const [announce, passed, label, variant] of [
    ['accepted', true, 'Tracker 已接受汇报', 'success'],
    ['multi-ip', false, 'Tracker 连接正常', 'success'],
    ['rejected', false, '候选可达，汇报被拒', 'warning'],
    ['unconfirmed', false, '候选可达，汇报未确认', 'warning'],
  ]) {
    f.store.state.trackerSamples = { 'site.example': { available: true, tested: true, reachable: true, passed, announce } }
    const result = vm.runInContext("trackerSampleMeta({ host: 'site.example', mode: 'tracker', class: 'latency' })", f.context)
    assert.equal(result.label, label)
    assert.equal(result.variant, variant)
  }
  vm.runInContext(readFileSync(join(__dirname, 'web/js/dashboard-domains.js'), 'utf8'), f.context)
  f.store.trackerRuntime = { 'site.example': { data: {
    trackerStatus: 'ConnectedMultiIP', matchedTorrents: 1, connectedTorrents: 1, connectedPercent: 100,
    lastAnnounceResult: 'PTT:多IP汇报同一资源',
  } } }
  const runtime = vm.runInContext("trackerRuntimePanel({ host: 'site.example', mode: 'tracker' })", f.context)
  assert.match(runtime, /chip success[^>]*><span class="dot"><\/span>连接正常/)
  assert.match(runtime, /连接 1 · 失败 0/)
  assert.match(runtime, /PTT:多IP汇报同一资源/)
})
