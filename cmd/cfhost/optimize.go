package main

import (
	"context"
	"fmt"
	"time"
)

func (a *App) runFullOptimize(ctx context.Context, cfg Config) error {
	if isManualOperation(ctx) {
		return a.enqueueManual(ctx, cfg, "optimize", "")
	}
	if err := a.preflightMaintenanceHosts(cfg, time.Now(), true); err != nil { return err }
	attempt:=time.Now()
	a.setJobProgress("准备完整优化", "记录优化状态", 1, 5, 0, 0)
	a.mu.Lock(); a.state.LastOptimizeAttempt=attempt.Format(time.RFC3339); a.mu.Unlock()
	active := a.jobMaintenanceConfig(ctx,a.jobDueConfig(ctx,cfg,attempt))
	hasActive := false
	for _, d := range active.Domains {
		if d.Enabled && !isFollowDomain(d) { hasActive = true; break }
	}
	if !hasActive { a.appendLog("full optimize skipped: no active independent domains"); return nil }
	a.setJobProgress("准备完整优化", "准备完成", 1, 5, 1, 1)
	a.setJobProgress("CFST 测速", "重新生成全局候选池", 2, 5, 0, 0)
	candidates,err:=a.runCFST(ctx,cfg)
	if err!=nil{return err}
	if err:=ctx.Err();err!=nil{return fmt.Errorf("full optimize aborted before mapping changes: %w",err)}
	a.storeCandidates(candidates,cfg)
	a.mu.RLock();candidates=freshCandidates(append([]Candidate(nil),a.state.Candidates...),time.Duration(cfg.Repair.CandidateTTLMinutes)*time.Minute,time.Now());a.mu.RUnlock()
	a.setJobProgress("CFST 测速", fmt.Sprintf("得到 %d 个候选 IP", len(candidates)), 2, 5, 1, 1)
	a.setJobProgress("读取样本", "读取 Tracker 样本与下载器状态", 3, 5, 0, 0)
	samples:=a.loadSamples(ctx,cfg)
	if err:=ctx.Err();err!=nil{return fmt.Errorf("full optimize aborted before mapping changes: %w",err)}
	a.setJobProgress("读取样本", "样本准备完成", 3, 5, 1, 1)

	a.mu.RLock(); current:=copyMappings(a.state.Mappings); health:=copyHealth(a.state.DomainHealth); a.mu.RUnlock()
	mappings:=retainEnabledMappings(current,cfg)
	statuses:=make(map[string]string)

	for index,d:=range cfg.Domains {
		if err:=ctx.Err();err!=nil{return fmt.Errorf("full optimize aborted before commit: %w",err)}
		a.setJobDomainProgress("验证并选择域名", 4, 5, index+1, len(cfg.Domains), d.Host)
		if !d.Enabled { statuses[d.Host]="disabled"; delete(mappings,d.Host); continue }
		if jobMaintenancePaused(ctx,d,health) { statuses[d.Host]=maintenancePauseStatus(health[d.Host]); continue }
		if !jobDomainCheckDue(ctx,health[d.Host],attempt) && !isFollowDomain(d) { statuses[d.Host]="unresolved · retry deferred until "+health[d.Host].NextCheck;continue }
		oldIP:=current[d.Host]
		h:=health[d.Host]
		if isFollowDomain(d) {
			delete(mappings,d.Host)
			statuses[d.Host]="follow waiting · "+d.Follow
			continue
		}
		if normalModeSkipsVerification(d) {
			order:=orderedCandidates(candidates,d,"","",cfg)
			if len(order)==0 {
				h=domainOutcome(h,false,statuses[d.Host],time.Now(),cfg,d.Host);health[d.Host]=h
				if oldIP!="" {
					mappings[d.Host]=oldIP
					statuses[d.Host]="normal optimize unresolved · stale retained · "+oldIP
				} else {
					statuses[d.Host]="normal optimize unresolved · no CFST candidate"
				}
				continue
			}
			chosen:=order[0]
			mappings[d.Host]=chosen.IP
			statuses[d.Host]=fmt.Sprintf("normal optimized · lowest latency · %s · %.2f ms · verification skipped",chosen.IP,chosen.DelayMS)
			h=domainOutcome(h,true,"",time.Now(),cfg,d.Host);health[d.Host]=h
			a.appendLog("%s -> %s (normal full optimize · %.2f ms · verification skipped)",d.Host,chosen.IP,chosen.DelayMS)
			continue
		}
		if !domainRefreshable(d,cfg,samples) {
			h=domainOutcome(h,false,statuses[d.Host],time.Now(),cfg,d.Host);health[d.Host]=h
			if oldIP!="" {
				mappings[d.Host]=oldIP
				statuses[d.Host]="tracker sample missing · stale retained · "+oldIP
			} else {
				statuses[d.Host]="tracker sample missing"
			}
			continue
		}

		domainCtx,cancel,budget,hasBudget:=domainVerificationContext(ctx,len(cfg.Domains)-index)
		if !hasBudget {
			h=domainOutcome(h,false,statuses[d.Host],time.Now(),cfg,d.Host);health[d.Host]=h
			if oldIP!="" {
				mappings[d.Host]=oldIP
				statuses[d.Host]="optimize deferred · insufficient task budget · stale retained · "+oldIP
			} else {
				statuses[d.Host]="optimize deferred · insufficient task budget"
			}
			continue
		}

		order:=orderedCandidates(candidates,d,"","",cfg)
		resolved:=false
		lastDetail:="no candidate"
		oldHardFailed:=false
		tried:=make(map[string]bool)
		for _,candidate:=range order {
			if domainCtx.Err()!=nil {break}
			tried[candidate.IP]=true
			ok,detail:=a.verifyDomain(domainCtx,d,candidate.IP,cfg,samples)
			lastDetail=detail
			if !ok {
				if !failureNeedsCandidates(detail) {break}
				if verificationHardFailure(detail) && d.Mode=="http" && candidate.IP==oldIP {
					oldHardFailed=true
				}
				continue
			}
			mappings[d.Host]=candidate.IP
			statuses[d.Host]="optimized · "+candidate.IP+" · "+detail
			resolved=true
			break
		}
		if !resolved && oldIP!="" && !tried[oldIP] && domainCtx.Err()==nil {
			ok,detail:=a.verifyDomain(domainCtx,d,oldIP,cfg,samples)
			lastDetail=detail
			if ok {
				mappings[d.Host]=oldIP
				statuses[d.Host]="retained after optimize · "+oldIP+" · "+detail
				resolved=true
			} else if verificationHardFailure(detail) && d.Mode=="http" {
				oldHardFailed=true
			}
		}
		domainErr:=domainCtx.Err()
		cancel()
		if !resolved {
			if domainErr==context.DeadlineExceeded && ctx.Err()==nil {
				lastDetail=fmt.Sprintf("domain verification budget exceeded · %s",budget.Round(time.Second))
				a.appendLog("%s optimize verification budget exhausted after %s; continuing",d.Host,budget.Round(time.Second))
			}
			if oldIP!="" {
				mappings[d.Host]=oldIP
				statuses[d.Host]="optimize unresolved · "+lastDetail+" · stale retained · "+oldIP
    if oldHardFailed { statuses[d.Host] += " · HTTP hard failure" }
			} else {
				delete(mappings,d.Host)
				statuses[d.Host]="optimize unresolved · "+lastDetail
			}
			h=domainOutcome(h,false,statuses[d.Host],time.Now(),cfg,d.Host)
		} else {
			h=domainOutcome(h,true,"",time.Now(),cfg,d.Host)
		}
		health[d.Host]=h
	}
	if err:=ctx.Err();err!=nil{return fmt.Errorf("full optimize aborted before commit: %w",err)}
	for _,d:=range cfg.Domains {h:=health[d.Host];if d.Enabled && !isFollowDomain(d) && h.FailureStreak>0 && !maintenancePaused(d,health) {h.FailureClass=domainFailureClass(statuses[d.Host]);health[d.Host]=h}}
	applyFollowMappings(cfg,mappings,statuses,health)
	a.setJobProgress("应用结果", fmt.Sprintf("提交 %d 个域名映射", len(mappings)), 5, 5, 0, 0)
	if err:=a.commitMaintenanceResolution(ctx,cfg,samples,current,mappings,statuses,health,"",true);err!=nil{return err}
	a.completeJobProgress("完成", fmt.Sprintf("完整优化完成 · %d 个映射", len(mappings)))
	a.appendLog("full optimize completed: %d mappings",len(mappings))
	return nil
}
