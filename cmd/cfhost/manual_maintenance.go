package main

import (
	"context"
	"fmt"
	"time"
)

// A request owns its remaining domains across scheduler ticks and restarts.
// Only the mapping-job owner updates the queue. Readers see immutable snapshots.
type manualRequest struct {
	Kind           string                         `json:"kind"`
	Host           string                         `json:"host,omitempty"`
	Initialized    bool                           `json:"initialized,omitempty"`
	Pending        map[string]AutomaticDomainWork `json:"pending,omitempty"`
	RefreshTargets []string                       `json:"refreshTargets,omitempty"`
	Scanning       bool                           `json:"scanning,omitempty"`
	Refreshed      bool                           `json:"refreshed,omitempty"`
	NextCheck      string                         `json:"nextCheck,omitempty"`
	Announced      []int                          `json:"announced,omitempty"`
}

func (a *App) enqueueManual(ctx context.Context, cfg Config, kind, host string) error {
	if err := a.preflightMaintenanceHosts(cfg, time.Now(), true); err != nil {
		return err
	}
	a.mu.Lock()
	for _, req := range a.state.ManualQueue {
		if req.Kind == kind && req.Host == host {
			a.mu.Unlock()
			a.appendLog("manual %s already queued; retaining verification progress", kind)
			return nil
		}
	}
	wait := len(a.state.ManualQueue) > 0
	a.state.ManualQueue = append(a.state.ManualQueue, manualRequest{Kind: kind, Host: host})
	a.mu.Unlock()
	if err := a.persistStateStrict(); err != nil {
		a.mu.Lock()
		a.state.ManualQueue = a.state.ManualQueue[:len(a.state.ManualQueue)-1]
		a.mu.Unlock()
		return err
	}
	if wait {
		a.appendLog("manual %s queued after pending verification", kind)
		return nil
	}
	return a.continueManual(ctx, cfg, automaticPolicy(cfg), a.verifyDomain)
}

func (a *App) checkpointManual(request *manualRequest) error {
	a.mu.Lock()
	if request == nil {
		a.state.ManualQueue = a.state.ManualQueue[1:]
	} else {
		snapshot := *request
		snapshot.Pending = copyAutomaticWork(request.Pending)
		snapshot.RefreshTargets = append([]string(nil), request.RefreshTargets...)
		snapshot.Announced = append([]int(nil), request.Announced...)
		a.state.ManualQueue[0] = snapshot
	}
	a.mu.Unlock()
	return a.persistStateStrict()
}

func (a *App) continueManual(ctx context.Context, cfg Config, policy automaticRepairPolicy, probe automaticProbeFunc) error {
	a.mu.RLock()
	if len(a.state.ManualQueue) == 0 {
		a.mu.RUnlock()
		return nil
	}
	req := a.state.ManualQueue[0]
	req.Pending = copyAutomaticWork(req.Pending)
	req.RefreshTargets = append([]string(nil), req.RefreshTargets...)
	current := copyMappings(a.state.Mappings)
	health := copyHealth(a.state.DomainHealth)
	statuses := copyStatuses(a.state.DomainStatus)
	nextRefresh := a.state.NextRefresh
	a.mu.RUnlock()
	ctx = withManualOperation(ctx)
	op := ctx.Value(manualOperationKey{}).(*manualOperation)
	for _, id := range req.Announced {
		op.announced[id] = true
	}
	if req.Scanning {
		// No completed scan was checkpointed. A forced retry requires a new
		// user action, and stale measurements must not complete this optimize.
		if err := a.checkpointManual(nil); err != nil {
			return err
		}
		return fmt.Errorf("manual %s interrupted during CFST; no completed measurements", req.Kind)
	}
	optimize := req.Kind == "optimize"
	repair := req.Kind == "repair"
	mappings := copyMappings(current)
	if req.Host == "" {
		mappings = retainEnabledMappings(current, cfg)
	}
	if req.Host != "" {
		if d, ok := configuredDomain(cfg, req.Host); !ok || !d.Enabled {
			if err := a.checkpointManual(nil); err != nil {
				return err
			}
			return fmt.Errorf("domain removed or disabled: %s", req.Host)
		}
	}
	if !req.Initialized {
		targets := map[string]bool{}
		for _, d := range cfg.Domains {
			if !d.Enabled || isFollowDomain(d) || (req.Host != "" && req.Host != d.Host) {
				continue
			}
			targets[d.Host] = true
			req.Pending[d.Host] = AutomaticDomainWork{}
		}
		a.resetManualSweeps(targets)
		if optimize {
			a.mu.Lock()
			a.state.LastOptimizeAttempt = time.Now().Format(time.RFC3339)
			a.mu.Unlock()
		}
		req.Initialized = true
		if err := a.checkpointManual(&req); err != nil {
			return err
		}
	}
	for host := range req.Pending {
		d, ok := configuredDomain(cfg, host)
		if !ok || !d.Enabled || isFollowDomain(d) {
			delete(req.Pending, host)
		}
	}
	refreshDue := len(req.Pending) == 0 && len(req.RefreshTargets) > 0
	if refreshDue {
		for _, host := range req.RefreshTargets {
			if d, ok := configuredDomain(cfg, host); ok && d.Enabled && !isFollowDomain(d) {
				ip := current[host]
				key := automaticWorkKey(cfg, d, ip)
				req.Pending[host] = AutomaticDomainWork{Candidates: true, AfterRefresh: true, SkipIP: ip, CurrentIP: ip, Key: key,
					CurrentTransportFailed: repair && health[host].RepairRecheckKey == key}
			}
		}
		req.RefreshTargets = nil
	}
	if !req.Refreshed && (refreshDue || optimize) && len(req.Pending) > 0 {
		a.mu.RLock()
		generating := a.state.CandidateRefresh.Running
		a.mu.RUnlock()
		if generating {
			// Leave the job slot free while another producer owns the CFST lock.
			// Re-evaluate the original refresh targets when the scheduler returns.
			a.appendLog("manual %s waiting for active CFST", req.Kind)
			return nil
		}
		a.setJobProgress("CFST 测速", "生成本次维护共享的候选", 1, 4, 0, 0)
		// Persist admission before launching the child so a restart cannot
		// replay a forced scan that already reached the provider.
		req.Scanning = true
		if err := a.checkpointManual(&req); err != nil {
			return err
		}
		fresh, err := a.runCFSTFor(ctx, cfg, "manual "+req.Kind)
		if err != nil {
			a.mu.Lock()
			for host := range req.Pending {
				a.state.DomainStatus[host] = "unresolved · CFST refresh failed · " + err.Error()
			}
			a.mu.Unlock()
			if saveErr := a.checkpointManual(nil); saveErr != nil {
				return saveErr
			}
			return err
		}
		a.storeCandidates(fresh, cfg)
		req.Scanning = false
		req.Refreshed = true
		if err := a.checkpointManual(&req); err != nil {
			return err
		}
	}
	if automaticConfigKey(cfg) != automaticConfigKey(a.snapshotConfig()) {
		return a.checkpointManual(&req)
	}
	scope := cfg
	scope.Domains = nil
	for _, d := range cfg.Domains {
		w, ok := req.Pending[d.Host]
		if !ok {
			continue
		}
		key := automaticWorkKey(cfg, d, current[d.Host])
		if w.Key != key {
			if w.Key != "" {
				a.mu.Lock()
				delete(a.state.CandidateSweeps, d.Host)
				a.mu.Unlock()
			}
			w = AutomaticDomainWork{Key: key, CurrentIP: current[d.Host], SkipIP: current[d.Host], Ranked: optimize, Candidates: optimize}
			if optimize {
				w.SkipIP = ""
			}
		}
		req.Pending[d.Host] = w
		scope.Domains = append(scope.Domains, d)
	}
	a.mu.RLock()
	pool := append([]Candidate(nil), a.state.Candidates...)
	a.mu.RUnlock()
	if optimize {
		pool = freshCandidates(pool, time.Duration(cfg.Repair.CandidateTTLMinutes)*time.Minute, time.Now())
	} else {
		pool = repairCandidates(pool, current, cfg, time.Now())
	}
	probeCtx, cancel := context.WithTimeout(ctx, policy.Slice)
	defer cancel()
	samples, results := a.verifySlice(probeCtx, scope, policy, req.Pending, pool, health, map[string]int64{}, repair, probe)
	if err := ctx.Err(); err != nil {
		return err
	}
	if automaticConfigKey(cfg) != automaticConfigKey(a.snapshotConfig()) {
		return a.checkpointManual(&req)
	}
	var unresolved string
	var verified []string
	for r := range results {
		host := r.Domain.Host
		if !r.Done {
			req.Pending[host] = r.Work
			statuses[host] = "unresolved · 待续"
			if remaining := a.cachedCandidatesRemaining(host); remaining > 0 {
				statuses[host] += fmt.Sprintf(" · 剩余 %d 个候选", remaining)
			} else if r.Work.RetryLeft > 0 {
				statuses[host] += " · 等待复查临时失败"
			}
			continue
		}
		delete(req.Pending, host)
		h := health[host]
		h.RepairRecheckKey = r.repairRecheckKey()
		health[host] = h
		if r.Preserved {
			statuses[host] = trackerPreservedStatus(r)
			health[host] = trackerPreservedOutcome(health[host], r.Detail, time.Now())
			continue
		}
		if r.Passed {
			mappings[host] = r.IP
			statuses[host] = r.Detail
			health[host] = domainOutcome(health[host], true, r.Detail, time.Now(), cfg, host)
			h := health[host]
			if normalModeSkipsVerification(r.Domain) {
				h.LastVerifiedIP = ""
			} else {
				h.LastVerifiedIP = r.IP
			}
			health[host] = h
			verified = append(verified, host)
			continue
		}
		if r.NeedsRefresh && !req.Refreshed {
			req.RefreshTargets = append(req.RefreshTargets, host)
			statuses[host] = "unresolved · 等待补充候选"
			continue
		}
		unresolved = r.Detail
		statuses[host] = "unresolved · " + r.Detail
		if r.NeedsRefresh {
			statuses[host] += " · 候选已耗尽"
		}
		if current[host] != "" {
			statuses[host] += " · stale retained · " + current[host]
		}
		health[host] = domainOutcome(health[host], false, r.Detail, time.Now(), cfg, host)
	}
	for _, d := range cfg.Domains {
		if d.Enabled && isFollowDomain(d) && (req.Host == "" || req.Host == d.Host || req.Host == d.Follow) {
			if !applyFollowMapping(cfg, d, mappings, statuses, health) && req.Host == d.Host {
				unresolved = statuses[d.Host]
			}
		}
	}
	pending := len(req.Pending) + len(req.RefreshTargets)
	delay := policy.ContinueAfter
	if len(req.Pending) == 0 && len(req.RefreshTargets) > 0 {
		// There is nothing left to probe until we obtain new measurements.
		delay = 0
	}
	req.NextCheck = time.Now().Add(delay).Format(time.RFC3339Nano)
	req.Announced = op.announcedIDs()
	a.setJobProgress("提交映射", fmt.Sprintf("待续 %d 个域名", pending), 3, 4, 0, 0)
	if err := a.commitResolutionCheckpoint(ctx, cfg, mappings, statuses, health, nextRefresh, optimize && pending == 0, resolutionCheckpoint{manual: &req, verified: verified}); err != nil {
		return err
	}
	a.reconcileTransmissionTrackerKeepaliveAfterRepair(probeCtx, scope, samples, current, mappings)
	if pending > 0 {
		req.Announced = op.announcedIDs()
		a.appendLog("manual %s: %d domains pending; continue at %s", req.Kind, pending, req.NextCheck)
		return a.checkpointManual(&req)
	}
	if req.Host != "" && unresolved != "" {
		return fmt.Errorf("%s unresolved: %s", req.Host, unresolved)
	}
	return nil
}
