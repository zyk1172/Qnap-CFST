package main

import (
	"context"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestFullDownloadResultsKeepSmallLatencyReserve(t *testing.T) {
	for _, count := range []int{19, 20} {
		a, cfg := newRegressionApp(t)
		a.cfstBin = filepath.Join(a.dataDir, "fake-cfst")
		script := fmt.Sprintf(`#!/bin/sh
csv() {
  echo ip,sent,received,loss,delay,speed,colo
  i=1
  while [ "$i" -le "$1" ]; do echo "192.0.2.$i,4,4,0,$i,$2,"; i=$((i+1)); done
}
csv %d 10 > result.csv
csv 100 0 > latency-candidates.csv
`, count)
		if err := os.WriteFile(a.cfstBin, []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
		pool, _, err := a.runCFSTMode(context.Background(), cfg, false)
		if err != nil {
			t.Fatal(err)
		}
		if len(pool) != count+10 {
			t.Fatalf("measured %d: retained %d", count, len(pool))
		}
		for _, class := range []string{"normal", "bandwidth"} {
			for _, ip := range orderedCandidates(pool, Domain{Class: class}, "", "", cfg) {
				if ip.LatencyOnly {
					t.Fatalf("%s received unmeasured candidate", class)
				}
			}
		}
		host := Domain{Host: "test.example", Class: "latency", Enabled: true}
		batch := a.selectCandidateBatch(pool, host, "", cfg, true)
		if len(batch) != 3 || batch[2].IP != fmt.Sprintf("192.0.2.%d", count+1) || !batch[2].LatencyOnly {
			t.Fatalf("reserve not reachable in first repair batch: %+v", batch)
		}
		ranked := a.selectCandidateBatch(pool, host, "", cfg, false)
		if ranked[2].IP != "192.0.2.3" {
			t.Fatal("full optimization lost rank order")
		}
		cfg.Domains = []Domain{host}
		a.config = cfg
		a.state.Candidates = pool
		a.state.ManualQueue = []manualRequest{{Kind: "repair"}}
		calls := 0
		probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
			calls++
			return ip == batch[2].IP, "HTTP response"
		}
		if err := a.continueManual(context.Background(), cfg, shortAutomaticPolicy(), probe); err != nil {
			t.Fatal(err)
		}
		if calls != 3 || a.state.Mappings[host.Host] != batch[2].IP {
			t.Fatalf("could not select reserve in three calls: %+v", a.state.Mappings)
		}
	}
}

func TestManualSliceCommitsFastDomainAndResumesAfterRestart(t *testing.T) {
	a, cfg := newRegressionApp(t)
	cfg.AutoRepair = false
	cfg.AutoApply = true
	if err := os.WriteFile(cfg.HostsPath, []byte("127.0.0.1 localhost\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg.Domains = []Domain{{Host: "slow.example", Class: "latency", Mode: "http", Enabled: true}, {Host: "fast.example", Class: "latency", Mode: "http", Enabled: true}}
	a.config = cfg
	for i := 1; i <= 5; i++ {
		a.state.Candidates = append(a.state.Candidates, Candidate{IP: fmt.Sprintf("192.0.2.%d", i), DelayMS: float64(i), SpeedMB: 1, ObservedAt: time.Now().Format(time.RFC3339)})
	}
	a.state.ManualQueue = []manualRequest{{Kind: "repair"}}
	var mu sync.Mutex
	calls := map[string]int{}
	probe := func(ctx context.Context, d Domain, ip string, c Config, _ map[string]TrackerSample) (bool, string) {
		mu.Lock()
		calls[d.Host+ip]++
		mu.Unlock()
		if d.Host == "slow.example" && ip == "192.0.2.2" {
			<-ctx.Done()
			return false, "timeout"
		}
		return d.Host == "fast.example" && ip == "192.0.2.2", "HTTP response"
	}
	p := shortAutomaticPolicy()
	if err := a.continueManual(context.Background(), cfg, p, probe); err != nil {
		t.Fatal(err)
	}
	if a.state.Mappings["fast.example"] != "192.0.2.2" || len(a.state.ManualQueue) != 1 || a.state.DomainHealth["slow.example"].FailureStreak != 0 {
		t.Fatal("slow domain blocked commit or counted as failed")
	}
	contents, err := os.ReadFile(cfg.HostsPath)
	if err != nil || !strings.Contains(string(contents), "192.0.2.2 fast.example") || strings.Contains(string(contents), "slow.example") || !strings.Contains(string(contents), "127.0.0.1 localhost") {
		t.Fatalf("incorrect first-slice Hosts: %s (%v)", contents, err)
	}
	if calls["fast.example192.0.2.1"] != 1 || calls["fast.example192.0.2.2"] != 1 || len(calls) != 4 {
		t.Fatalf("unexpected probes: %v", calls)
	}
	if len(a.state.ManualQueue[0].Pending) != 1 || a.cachedCandidatesRemaining("slow.example") != 4 {
		t.Fatal("incorrect cursor for interrupted probe")
	}
	b := &App{dataDir: a.dataDir, config: cfg}
	b.loadState()
	if job := nextScheduledJob(time.Now().Add(time.Second), cfg, b.state); job != "manual-continue" {
		t.Fatalf("manual continuation not scheduled: %q", job)
	}
	resume := func(_ context.Context, d Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
		if d.Host != "slow.example" || ip != "192.0.2.2" {
			t.Errorf("repeated completed work: %s %s", d.Host, ip)
		}
		return true, "HTTP 200"
	}
	if err := b.continueManual(context.Background(), cfg, p, resume); err != nil {
		t.Fatal(err)
	}
	if len(b.state.ManualQueue) != 0 || b.state.Mappings["slow.example"] != "192.0.2.2" {
		t.Fatal("continuation failed")
	}
}

func TestManualExhaustionRefreshesOnceAndStops(t *testing.T) {
	a, cfg := newRegressionApp(t)
	cfg.Verify.HTTPRetries = 1
	cfg.Domains = []Domain{{Host: "offline.example", Class: "latency", Mode: "http", Enabled: true}}
	a.config = cfg
	fakeLimitedCFST(t, a)
	a.state.ManualQueue = []manualRequest{{Kind: "maintain", Host: "offline.example"}}
	probe := func(context.Context, Domain, string, Config, map[string]TrackerSample) (bool, string) {
		return false, "connection failed"
	}
	p := shortAutomaticPolicy()
	if err := a.continueManual(context.Background(), cfg, p, probe); err != nil {
		t.Fatal(err)
	}
	if len(a.state.ManualQueue[0].RefreshTargets) != 1 || a.state.DomainHealth["offline.example"].FailureStreak != 0 {
		t.Fatal("empty cache counted as domain failure")
	}
	err := a.continueManual(context.Background(), cfg, p, probe)
	if err == nil || !strings.Contains(err.Error(), "unresolved") {
		t.Fatalf("exhausted result %v", err)
	}
	data, _ := os.ReadFile(filepath.Join(a.dataDir, "calls"))
	if string(data) != "call\n" || len(a.state.ManualQueue) != 0 || a.state.DomainHealth["offline.example"].FailureStreak != 1 {
		t.Fatal("scan or failure repeated")
	}
}

func TestManualRepairRechecksRecoveredCurrent(t *testing.T) {
	for _, afterRefresh := range []bool{false, true} {
		t.Run(fmt.Sprintf("afterRefresh=%t", afterRefresh), func(t *testing.T) {
			a, cfg := newRegressionApp(t)
			const host, current, first, next = "retry.example", "104.16.0.1", "104.16.0.2", "104.16.0.3"
			cfg.Domains = []Domain{{Host: host, Class: "latency", Mode: "http", Enabled: true}}
			cfg.Verify.CandidateLimit = 1
			a.config = cfg
			a.state.Mappings[host] = current
			a.state.ManualQueue = []manualRequest{{Kind: "repair"}}
			stamp := time.Now().Format(time.RFC3339Nano)
			a.state.Candidates = []Candidate{{IP: first, ObservedAt: stamp, DelayMS: 1}}
			if afterRefresh {
				fakeLimitedCFSTWithIP(t, a, next)
			} else {
				a.state.Candidates = append(a.state.Candidates, Candidate{IP: next, ObservedAt: stamp, DelayMS: 2})
			}
			var tried []string
			var recovered bool
			probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
				tried = append(tried, ip)
				if ip != current {
					return false, "HTTP 403 · Cloudflare 1034"
				}
				if recovered {
					return true, "HTTP 200"
				}
				return false, "TLS handshake timed out"
			}
			policy := automaticRepairPolicy{Slice: time.Second, Domain: time.Second, Workers: 1}
			if err := a.continueManual(t.Context(), cfg, policy, probe); err != nil {
				t.Fatal(err)
			}
			if len(a.state.ManualQueue) != 1 || (len(a.state.ManualQueue[0].RefreshTargets) > 0) != afterRefresh {
				t.Fatalf("wrong manual continuation: %+v", a.state.ManualQueue)
			}
			b := &App{config: cfg, dataDir: a.dataDir, cfstBin: a.cfstBin}
			b.loadState()
			recovered = true
			if err := b.continueManual(t.Context(), cfg, policy, probe); err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(tried, []string{current, first, current}) || len(b.state.ManualQueue) != 0 ||
				b.state.Mappings[host] != current || b.state.DomainHealth[host].LastVerifiedIP != current {
				t.Fatalf("manual repair did not confirm the recovered mapping: tried=%v queue=%+v", tried, b.state.ManualQueue)
			}
		})
	}
}

func TestCFSTProgressVisibleBeforeProcessExits(t *testing.T) {
	a, cfg := newRegressionApp(t)
	a.state.Running = true
	a.cfstBin = filepath.Join(a.dataDir, "fake-cfst")
	if err := os.WriteFile(a.cfstBin, []byte(`#!/bin/sh
echo 'CFST_PROGRESS latency 5 10'
while [ ! -f release ]; do sleep 0.05; done
echo 'CFST_RATE_LIMIT status=429 retry_after="180"'
`), 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ch := make(chan *cfstRateLimitSignal, 1)
	go func() { _, signal, _ := a.runCFSTMode(ctx, cfg, false); ch <- signal }()
	for {
		a.mu.RLock()
		detail := a.state.Progress.Detail
		a.mu.RUnlock()
		if detail == "延迟筛选 5/10" {
			break
		}
		if ctx.Err() != nil {
			<-ch
			t.Fatal("no live progress")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := os.WriteFile(filepath.Join(a.dataDir, "release"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if signal := <-ch; signal == nil || signal.StatusCode != 429 {
		t.Fatal("stream lost rate-limit feedback")
	}
}

func TestManualAPIEndpointsScheduleBoundedVerification(t *testing.T) {
	for _, kind := range []string{"repair", "optimize", "domain-maintain"} {
		t.Run(kind, func(t *testing.T) {
			a, cfg := newRegressionApp(t)
			cfg.Verify.CandidateLimit = 1
			cfg.VerifyTimeoutSeconds = 1
			cfg.Domains = []Domain{{Host: "offline.example", Class: "latency", Mode: "http", Endpoint: "/", Enabled: true}}
			a.config = cfg
			for i := 1; i <= 3; i++ {
				a.state.Candidates = append(a.state.Candidates, Candidate{IP: fmt.Sprintf("127.42.0.%d", i), SpeedMB: 1, ObservedAt: time.Now().Format(time.RFC3339)})
			}
			fakeLimitedCFSTWithIP(t, a, "127.42.0.15")
			w := httptest.NewRecorder()
			a.routes().ServeHTTP(w, httptest.NewRequest("POST", "/api/"+kind, strings.NewReader(`{"host":"offline.example"}`)))
			if w.Code != 202 {
				t.Fatalf("status %d", w.Code)
			}
			deadline := time.Now().Add(5 * time.Second)
			for {
				a.mu.RLock()
				running := a.state.Running
				a.mu.RUnlock()
				if !running {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("job did not release slot")
				}
				time.Sleep(5 * time.Millisecond)
			}
			if len(a.state.ManualQueue) != 1 || len(a.state.ManualQueue[0].Pending) != 1 ||
				a.state.DomainHealth["offline.example"].FailureStreak != 0 || a.state.History[0].DeferredCount != 1 {
				t.Fatalf("entry did not produce a bounded continuation: queue=%+v history=%+v", a.state.ManualQueue, a.state.History)
			}
			data, _ := os.ReadFile(filepath.Join(a.dataDir, "calls"))
			if (string(data) == "call\n") != (kind == "optimize") {
				t.Fatal("wrong scan admission")
			}
		})
	}
}

func TestManualRetryFollowsUntriedCandidates(t *testing.T) {
	a, cfg := newRegressionApp(t)
	d := Domain{Host: "transient.example", Class: "latency", Mode: "http", Enabled: true}
	cfg.Domains = []Domain{d}
	cfg.Verify.CandidateLimit = 2
	a.config = cfg
	a.state.ManualQueue = []manualRequest{{Kind: "repair"}}
	for _, ip := range []string{"192.0.2.1", "192.0.2.2"} {
		a.state.Candidates = append(a.state.Candidates, Candidate{IP: ip, SpeedMB: 1, ObservedAt: time.Now().Format(time.RFC3339)})
	}
	var calls []string
	probe := func(_ context.Context, _ Domain, ip string, c Config, _ map[string]TrackerSample) (bool, string) {
		if c.Verify.HTTPRetries != 1 {
			t.Error("inline retries enabled")
		}
		calls = append(calls, ip)
		return len(calls) == 3, "timeout"
	}
	for i := 0; i < 2; i++ {
		if err := a.continueManual(context.Background(), cfg, shortAutomaticPolicy(), probe); err != nil {
			t.Fatal(err)
		}
	}
	if strings.Join(calls, ",") != "192.0.2.1,192.0.2.2,192.0.2.1" || a.state.Mappings[d.Host] != "192.0.2.1" || len(a.state.ManualQueue) > 0 {
		t.Fatalf("retry order %v", calls)
	}
}

func TestInterruptedScanNeverAppliesCachedOptimization(t *testing.T) {
	a, cfg := newRegressionApp(t)
	cfg.Domains = []Domain{{Host: "site.example", Class: "normal", Mode: "http", Enabled: true}}
	a.config = cfg
	a.state.Candidates = []Candidate{{IP: "192.0.2.1", SpeedMB: 1, ObservedAt: time.Now().Format(time.RFC3339)}}
	a.state.ManualQueue = []manualRequest{{Kind: "optimize", Initialized: true, Scanning: true, Pending: map[string]AutomaticDomainWork{"site.example": {}}}}
	if err := a.persistStateStrict(); err != nil {
		t.Fatal(err)
	}
	b := &App{dataDir: a.dataDir, config: cfg}
	b.loadState()
	err := b.continueManual(context.Background(), cfg, shortAutomaticPolicy(), b.verifyDomain)
	if err == nil || !strings.Contains(err.Error(), "interrupted") || len(b.state.Mappings) > 0 || len(b.state.ManualQueue) > 0 || b.state.LastOptimize != "" {
		t.Fatalf("interrupted scan was committed or retried: %v", err)
	}
}
