package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDomainPriorityResumesWithoutGrowingSharedPool(t *testing.T) {
	a, cfg := prepareAutomaticApp(t)
	d := Domain{Host: "priority.example", Class: "latency", Mode: "http", Enabled: true}
	cfg.Domains = []Domain{d}
	cfg.Verify.CandidateLimit = 1
	a.config = cfg
	const current, former, firstDNS, secondDNS, cfst = "104.16.0.1", "104.16.0.2", "104.16.0.3", "104.16.0.4", "104.16.0.5"
	stamp := time.Now().Format(time.RFC3339Nano)
	a.state.Mappings[d.Host] = current
	a.state.DomainHealth[d.Host] = DomainHealth{LastSuccess: stamp, LastVerifiedIP: former}
	a.state.Candidates = []Candidate{{IP: cfst, DelayMS: 1, SpeedMB: 20, ObservedAt: stamp}}
	lookupCalls := 0
	a.lookupDomainIPs = func(ctx context.Context, network, host string) ([]netip.Addr, error) {
		lookupCalls++
		if network != "ip4" || host != d.Host+"." {
			t.Errorf("lookup %s %s", network, host)
		}
		if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > domainDNSBudget {
			t.Error("DNS was not bounded")
		}
		var ips []netip.Addr
		for _, ip := range []string{current, former, "127.0.0.1", "10.0.0.5", "100.64.0.1", "fc00::1", "198.18.0.0", "::ffff:198.19.255.255", firstDNS, firstDNS, secondDNS, "104.16.0.6"} {
			ips = append(ips, netip.MustParseAddr(ip))
		}
		return ips, nil
	}
	var tried []string
	probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
		tried = append(tried, ip)
		if ip == secondDNS {
			return true, "HTTP 200 · custom probe passed"
		}
		return false, "HTTP 403 · Cloudflare 1034"
	}
	run := func(app *App) {
		t.Helper()
		if err := app.runAutomaticRepairWithPolicy(context.Background(), cfg, shortAutomaticPolicy(), probe); err != nil {
			t.Fatal(err)
		}
	}
	run(a)
	if !reflect.DeepEqual(tried, []string{current, former}) || a.state.Mappings[d.Host] != current {
		t.Fatalf("first slice exceeded its candidate limit: %v, mapping=%v", tried, a.state.Mappings)
	}
	b := &App{config: cfg, dataDir: a.dataDir, lookupDomainIPs: a.lookupDomainIPs}
	b.loadState()
	run(b)
	run(b)
	if !reflect.DeepEqual(tried, []string{current, former, firstDNS, secondDNS}) || lookupCalls != 1 {
		t.Fatalf("restart repeated work or used shared candidates too soon: %v, lookups=%d", tried, lookupCalls)
	}
	if b.state.Mappings[d.Host] != secondDNS || b.state.DomainHealth[d.Host].LastVerifiedIP != secondDNS || len(b.state.AutomaticRepair.Pending) != 0 {
		t.Fatalf("DNS answer was not verified and committed: %v, %+v", b.state.Mappings, b.state.DomainHealth[d.Host])
	}
	if !reflect.DeepEqual(b.state.Candidates, a.state.Candidates) {
		t.Fatalf("domain evidence modified shared pool: %v", b.state.Candidates)
	}
}

func TestDomainHintsExpireAndNeverChangeUnmeasuredStrategies(t *testing.T) {
	now := time.Now()
	cfg := defaultConfig()
	work := AutomaticDomainWork{DNSIPs: []string{"104.16.0.1"}, DNSCheckedAt: now.Add(-domainHintMaxAge - time.Second).Format(time.RFC3339Nano)}
	health := DomainHealth{LastVerifiedIP: "104.16.0.2", LastSuccess: now.Add(-48 * time.Hour).Format(time.RFC3339Nano)}
	lookup := func(context.Context, string, string) ([]netip.Addr, error) {
		t.Fatal("unexpected DNS lookup")
		return nil, nil
	}
	if got := domainCandidateHints(context.Background(), cfg, Domain{Class: "latency"}, &work, health, lookup, now); len(got) != 0 {
		t.Fatalf("expired domain hints reused: %v", got)
	}
	for _, class := range []string{"normal", "bandwidth", "follow"} {
		work := AutomaticDomainWork{}
		if got := domainCandidateHints(context.Background(), cfg, Domain{Class: class}, &work, health, lookup, now); len(got) != 0 {
			t.Fatalf("%s received unmeasured hints: %v", class, got)
		}
	}
}

func TestDomainHintInSharedPoolKeepsExistingFailureEvidence(t *testing.T) {
	a, cfg := prepareAutomaticApp(t)
	d := Domain{Host: "dedup.example", Class: "latency"}
	shared := Candidate{IP: "104.16.0.1", ObservedAt: "shared", SpeedMB: 20}
	hint := Candidate{IP: shared.IP, ObservedAt: "dns", Source: "domain-dns", LatencyOnly: true}
	batch := a.selectDomainCandidateBatch([]Candidate{shared}, []Candidate{hint}, d, "", cfg, false)
	if !reflect.DeepEqual(batch, []Candidate{shared}) {
		t.Fatalf("expected one shared observation, got %v", batch)
	}
	a.recordCandidateAttempt(d.Host, batch[0], false)
	if got := a.selectDomainCandidateBatch([]Candidate{shared}, nil, d, "", cfg, false); len(got) != 0 {
		t.Fatalf("shared candidate retried after DNS hint expired: %v", got)
	}
	if got := a.selectDomainCandidateBatch([]Candidate{shared}, []Candidate{hint}, Domain{Host: "other.example", Class: "latency"}, "", cfg, false); len(got) != 1 {
		t.Fatal("the first domain poisoned evidence for a different domain")
	}
}

func TestDNSFailureStillUsesSharedCandidate(t *testing.T) {
	a, cfg := prepareAutomaticApp(t)
	d := Domain{Host: "dns-outage.example", Class: "latency", Mode: "http", Enabled: true}
	cfg.Domains = []Domain{d}
	a.config = cfg
	const ip = "104.16.0.3"
	a.state.Candidates = []Candidate{{IP: ip, ObservedAt: time.Now().Format(time.RFC3339Nano)}}
	a.lookupDomainIPs = func(context.Context, string, string) ([]netip.Addr, error) {
		return nil, context.DeadlineExceeded
	}
	probe := func(_ context.Context, _ Domain, got string, _ Config, _ map[string]TrackerSample) (bool, string) {
		return got == ip, "HTTP 200"
	}
	if err := a.runAutomaticRepairWithPolicy(context.Background(), cfg, shortAutomaticPolicy(), probe); err != nil {
		t.Fatal(err)
	}
	if a.state.Mappings[d.Host] != ip {
		t.Fatalf("optional DNS lookup failure blocked shared candidate: %v", a.state.DomainStatus)
	}
}

func TestTrackerReachabilityAloneCannotAdoptNewMapping(t *testing.T) {
	for _, detail := range []string{"announce rejected · candidate reachable · invalid passkey", "tracker replied · candidate reachable"} {
		a, cfg := prepareAutomaticApp(t)
		cfg.Tracker.RealAnnounce = true
		d := Domain{Host: "tracker.example", Class: "latency", Mode: "tracker", Enabled: true}
		candidate := Candidate{IP: "104.16.0.3"}
		gate := &automaticProbeGate{tracker: make(chan struct{}, 1), connectFailures: map[string]time.Time{}}
		probe := func(context.Context, Domain, string, Config, map[string]TrackerSample) (bool, string) {
			return true, detail
		}
		r := a.verifyAutomaticDomain(context.Background(), cfg, map[string]TrackerSample{d.Host: {}}, []Candidate{candidate}, d, AutomaticDomainWork{}, nil, DomainHealth{}, gate, probe)
		if r.Passed || r.NeedsRefresh || !r.Done || a.state.CandidateSweeps[d.Host].Failed[candidateEvidenceKey(candidate)] {
			t.Fatalf("unconfirmed announce accepted or counted against a candidate: %+v", r)
		}
	}
}

func TestTrackerMultiIPReportPassesAutomaticRepair(t *testing.T) {
	for _, tc := range []struct {
		name    string
		current string
	}{
		{name: "retain a current mapping", current: "104.16.0.1"},
		{name: "verify a candidate for an unmapped domain"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, cfg := prepareAutomaticApp(t)
			d := Domain{Host: "tracker.example", Class: "latency", Mode: "tracker", Enabled: true}
			const candidate = "104.16.0.2"
			cfg.Domains = []Domain{d}
			cfg.Tracker.RealAnnounce = true
			if err := os.WriteFile(cfg.Tracker.SamplesPath, []byte(d.Host+"\t/announce\t"+testHashA+"\thttps://"+d.Host+"/announce\n"), 0600); err != nil {
				t.Fatal(err)
			}
			a.config = cfg
			a.lookupDomainIPs = nil
			if tc.current != "" {
				a.state.Mappings[d.Host] = tc.current
			}
			a.state.Candidates = []Candidate{{IP: candidate, ObservedAt: time.Now().Format(time.RFC3339Nano)}}
			a.state.DomainHealth[d.Host] = DomainHealth{FailureStreak: 2, FailureClass: "application-response"}
			reason := "PTT:多 IP 汇报同一资源，等缓存过期"
			var tried []string
			probe := func(_ context.Context, domain Domain, ip string, cfg Config, _ map[string]TrackerSample) (bool, string) {
				tried = append(tried, ip)
				verdict := evaluateTrackerResponse([]byte(fmt.Sprintf("d14:failure reason%d:%se", len(reason), reason)))
				a.recordTrackerVerdict(cfg, domain, verdict)
				return verdict.Reachable, verdict.Detail
			}
			if err := a.runAutomaticRepairWithPolicy(context.Background(), cfg, shortAutomaticPolicy(), probe); err != nil {
				t.Fatal(err)
			}
			wantIP := tc.current
			if wantIP == "" {
				wantIP = candidate
			}
			health := a.state.DomainHealth[d.Host]
			status := a.state.DomainStatus[d.Host]
			sample := a.state.TrackerSamples[d.Host]
			if a.state.Mappings[d.Host] != wantIP || !reflect.DeepEqual(tried, []string{wantIP}) || health.FailureStreak != 0 || health.FailureClass != "" || health.LastVerifiedIP != wantIP || strings.Contains(status, "unresolved") || a.state.CandidateRefresh.Requested {
				t.Fatalf("unexpected repair result: status=%q tried=%v health=%+v", status, tried, health)
			}
			if !sample.Reachable || sample.Passed || sample.Announce != trackerMultiIPAnnounce || !strings.Contains(sample.Detail, reason) {
				t.Fatalf("expected a connectivity confirmation with original announce detail: %+v", sample)
			}
		})
	}
}

func trackerVerificationApp(t *testing.T, acceptedAt time.Time, failure bool) (*App, Config, *atomic.Int32) {
	t.Helper()
	a, cfg := prepareAutomaticApp(t)
	const host = "tracker.example"
	cfg.Domains = []Domain{{Host: host, Class: "latency", Mode: "tracker", Enabled: true}}
	var reannounces atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Method string `json:"method"`
		}
		_ = json.NewDecoder(r.Body).Decode(&request)
		if strings.Contains(request.Method, "reannounce") {
			reannounces.Add(1)
		}
		result := "Success"
		if failure {
			result = "Tracker HTTP 403"
		}
		fmt.Fprintf(w, `{"result":"success","arguments":{"torrents":[{"id":1,"hashString":%q,"status":6,"leftUntilDone":0,"isFinished":true,"trackerStats":[{"announce":"https://tracker.example/announce","hasAnnounced":true,"lastAnnounceResult":%q,"lastAnnounceTime":%d,"lastAnnounceSucceeded":%t}]}]}}`, testHashA, result, acceptedAt.Unix(), !failure)
	}))
	t.Cleanup(rpc.Close)
	cfg.Tracker.RealAnnounce = true
	cfg.Tracker.Transmission = DownloaderClientConfig{Enabled: true, URL: rpc.URL}
	if err := os.WriteFile(cfg.Tracker.SamplesPath, []byte(host+"\t/announce\t"+testHashA+"\thttps://tracker.example/announce\n"), 0600); err != nil {
		t.Fatal(err)
	}
	a.config = cfg
	return a, cfg, &reannounces
}

func TestTrackerMappingProtectedByFreshTransmissionSuccess(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		age                   time.Duration
		failure, priorMapping bool
		manual, resumed       bool
		wantRetained          bool
	}{
		{name: "automatic conflict", age: time.Second, wantRetained: true},
		{name: "manual conflict", age: time.Second, manual: true, wantRetained: true},
		{name: "healthy report during repair continuation", age: time.Second, resumed: true, wantRetained: true},
		{name: "stale success", age: 31 * time.Minute},
		{name: "success predates last mapping change", age: 10 * time.Second, priorMapping: true},
		{name: "real downloader rejects mapping", age: time.Second, failure: true},
		{name: "new downloader rejection during recovery continuation", age: time.Second, failure: true, resumed: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			a, cfg, reannounces := trackerVerificationApp(t, now.Add(-tc.age), tc.failure)
			host := cfg.Domains[0].Host
			const current, next = "104.16.0.1", "104.16.0.2"
			a.state.Mappings[host] = current
			a.state.Candidates = []Candidate{{IP: next, ObservedAt: now.Format(time.RFC3339Nano)}}
			oldSuccess := now.Add(-time.Hour).Format(time.RFC3339Nano)
			a.state.DomainHealth[host] = DomainHealth{LastSuccess: oldSuccess, FailureStreak: 1}
			if tc.resumed {
				d := cfg.Domains[0]
				a.state.AutomaticRepair.Pending = map[string]AutomaticDomainWork{
					host: {Key: automaticWorkKey(cfg, d, current), CurrentIP: current, SkipIP: current, Candidates: true, CurrentTransportFailed: true},
				}
			}
			if tc.priorMapping {
				a.state.TrackerKeepalive = map[string]TrackerKeepaliveRuntime{host: {MappingIP: current, MappingChangedAt: now.Add(-time.Second).Format(time.RFC3339Nano)}}
			}
			var tried []string
			probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
				tried = append(tried, ip)
				if ip == next {
					return true, "announce accepted · attempt 1"
				}
				return false, "tracker HTTP 403 · Cloudflare 1034"
			}
			policy := automaticRepairPolicy{Slice: 4 * time.Second, Domain: time.Second, ContinueAfter: time.Second, Workers: 1}
			if tc.manual {
				a.state.ManualQueue = []manualRequest{{Kind: "maintain", Host: host}}
				if err := a.continueManual(context.Background(), cfg, policy, probe); err != nil {
					t.Fatal(err)
				}
			} else if err := a.runAutomaticRepairWithPolicy(context.Background(), cfg, policy, probe); err != nil {
				t.Fatal(err)
			}
			status := a.state.DomainStatus[host]
			if tc.wantRetained {
				h := a.state.DomainHealth[host]
				if a.state.Mappings[host] != current || !reflect.DeepEqual(tried, []string{current}) || h.LastSuccess != oldSuccess || h.FailureStreak != 1 || h.FailureClass != "restricted-edge" || h.NextCheck != "" || !strings.Contains(status, "Transmission connection verified · direct unconfirmed") || a.state.CandidateRefresh.Requested || reannounces.Load() != 0 {
					t.Fatalf("healthy mapping not safely retained: status=%q tried=%v health=%+v", status, tried, h)
				}
			} else if a.state.Mappings[host] != next || !strings.Contains(status, "verified") {
				t.Fatalf("stale or adverse evidence blocked repair: status=%q tried=%v", status, tried)
			}
		})
	}
}

func TestTrackerCandidateJobsVerifyAlternativesBeforeRetainingMapping(t *testing.T) {
	for _, tc := range []struct {
		name                   string
		optimize, manual       bool
		currentPass, exhausted bool
		staleTransmission      bool
	}{
		{name: "manual optimize with healthy current IP", optimize: true, manual: true, currentPass: true},
		{name: "scheduled optimize with failing current IP", optimize: true},
		{name: "scheduled optimize with stale Transmission evidence", optimize: true, currentPass: true, staleTransmission: true},
		{name: "refresh woken with healthier candidate", currentPass: true},
		{name: "refresh exhausted after restart", exhausted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			age := time.Second
			if tc.staleTransmission {
				age = 31 * time.Minute
			}
			a, cfg, reannounces := trackerVerificationApp(t, now.Add(-age), false)
			host := cfg.Domains[0].Host
			const current, next, second = "104.16.0.1", "104.16.0.2", "104.16.0.3"
			cfg.Optimize.ScheduledFull = tc.optimize && !tc.manual
			cfg.Verify.CandidateLimit = 1
			cfg.Repair.FailureThreshold = 1
			a.config = cfg
			stamp := now.Format(time.RFC3339Nano)
			oldSuccess := now.Add(-10 * time.Second).Format(time.RFC3339Nano)
			a.state.Mappings[host] = current
			health := DomainHealth{LastSuccess: oldSuccess, LastVerifiedIP: current}
			if tc.optimize {
				health.RepairRecheckKey = automaticWorkKey(cfg, cfg.Domains[0], current)
			}
			a.state.DomainHealth[host] = health
			a.state.Candidates = []Candidate{
				{IP: current, DelayMS: 300, ObservedAt: stamp},
				{IP: next, DelayMS: 35, ObservedAt: stamp},
				{IP: second, DelayMS: 60, ObservedAt: stamp},
			}
			if tc.manual {
				fakeLimitedCFSTWithIP(t, a, next)
				a.state.ManualQueue = []manualRequest{{Kind: "optimize"}}
			} else {
				a.state.CandidateRefresh = CandidateRefreshRuntime{ReadyTargets: []string{host}, ReadyOptimize: tc.optimize, FinishedAt: stamp}
			}
			dnsLookups := 0
			a.lookupDomainIPs = func(context.Context, string, string) ([]netip.Addr, error) {
				dnsLookups++
				return nil, nil
			}
			var tried []string
			probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
				tried = append(tried, ip)
				if (ip == current && tc.currentPass) || (ip == next && !tc.exhausted) {
					return true, "announce accepted · attempt 1"
				}
				return false, "tracker HTTP 403 · Cloudflare 1034"
			}
			policy := automaticRepairPolicy{Slice: 4 * time.Second, Domain: time.Second, ContinueAfter: time.Second, Workers: 1}
			var err error
			if tc.manual {
				err = a.continueManual(t.Context(), cfg, policy, probe)
			} else {
				err = a.runAutomaticRepairWithPolicy(t.Context(), cfg, policy, probe)
			}
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(tried, []string{next}) || (tc.optimize && dnsLookups != 0) {
				t.Fatalf("first batch ignored candidate ordering or quota: tried=%v DNS lookups=%d", tried, dnsLookups)
			}
			if !tc.exhausted {
				if a.state.Mappings[host] != next || a.state.DomainHealth[host].LastVerifiedIP != next ||
					(tc.optimize && a.state.LastOptimize == "") {
					t.Fatalf("directly verified candidate was not applied: %q %+v", a.state.DomainStatus[host], a.state.DomainHealth[host])
				}
				return
			}
			if len(a.state.AutomaticRepair.Pending) != 1 || a.state.Mappings[host] != current {
				t.Fatalf("unfinished candidate batch was not checkpointed: %+v", a.state.AutomaticRepair)
			}
			b := &App{config: cfg, dataDir: a.dataDir, lookupDomainIPs: a.lookupDomainIPs}
			b.loadState()
			if err := b.runAutomaticRepairWithPolicy(t.Context(), cfg, policy, probe); err != nil {
				t.Fatal(err)
			}
			h := b.state.DomainHealth[host]
			if !reflect.DeepEqual(tried, []string{next, second}) || dnsLookups != 1 ||
				b.state.Mappings[host] != current || h.LastSuccess != oldSuccess || h.FailureStreak != 0 ||
				len(b.state.AutomaticRepair.Pending) != 0 || b.state.CandidateRefresh.Requested || reannounces.Load() != 0 ||
				!strings.Contains(b.state.DomainStatus[host], "direct unconfirmed") {
				t.Fatalf("healthy mapping not retained safely after candidate exhaustion: tried=%v health=%+v status=%q", tried, h, b.state.DomainStatus[host])
			}
		})
	}
}

func TestHealthyTrackerTerminalFailuresRespectBackoff(t *testing.T) {
	for _, tc := range []struct{ detail, class string }{
		{detail: "tracker HTTP 429", class: "rate-limit"},
		{detail: "tracker HTTP 401", class: "configuration-or-authentication"},
		{detail: "announce rejected · candidate reachable · invalid passkey", class: "application-response"},
	} {
		for _, candidateOnly := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/candidate-only=%t", tc.class, candidateOnly), func(t *testing.T) {
				now := time.Now()
				a, cfg, reannounces := trackerVerificationApp(t, now.Add(-time.Second), false)
				host := cfg.Domains[0].Host
				const current, next = "104.16.0.1", "104.16.0.2"
				oldSuccess := now.Add(-time.Hour).Format(time.RFC3339Nano)
				a.state.Mappings[host] = current
				a.state.DomainHealth[host] = DomainHealth{LastSuccess: oldSuccess, LastVerifiedIP: current, FailureStreak: 1}
				stamp := now.Format(time.RFC3339Nano)
				a.state.Candidates = []Candidate{{IP: next, DelayMS: 1, ObservedAt: stamp}, {IP: "104.16.0.3", DelayMS: 2, ObservedAt: stamp}}
				wantIP := current
				if candidateOnly {
					a.state.CandidateRefresh = CandidateRefreshRuntime{ReadyTargets: []string{host}, FinishedAt: stamp}
					wantIP = next
				}
				var tried []string
				probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
					tried = append(tried, ip)
					return tc.class == "application-response", tc.detail // Reachability alone is a failed announce.
				}
				policy := automaticRepairPolicy{Slice: 4 * time.Second, Domain: time.Second, ContinueAfter: time.Second, Workers: 1}
				run := func() {
					t.Helper()
					if err := a.runAutomaticRepairWithPolicy(t.Context(), cfg, policy, probe); err != nil {
						t.Fatal(err)
					}
				}
				run()
				h := a.state.DomainHealth[host]
				status := a.state.DomainStatus[host]
				if !reflect.DeepEqual(tried, []string{wantIP}) || a.state.Mappings[host] != current || h.LastSuccess != oldSuccess ||
					h.FailureStreak != 2 || h.FailureClass != tc.class || domainCheckDue(h, now) ||
					!strings.HasPrefix(status, "unresolved · "+tc.detail) || a.state.CandidateRefresh.Requested ||
					len(a.state.CandidateSweeps[host].Failed) != 0 || reannounces.Load() != 0 {
					t.Fatalf("terminal response did not stop the round and back off: tried=%v status=%q health=%+v", tried, status, h)
				}
				for _, scheduledOptimize := range []bool{false, true} {
					cfg.Optimize.ScheduledFull = scheduledOptimize
					a.config = cfg
					a.state.CandidateRefresh = CandidateRefreshRuntime{ReadyTargets: []string{host}, ReadyOptimize: scheduledOptimize, FinishedAt: stamp}
					run()
					if !reflect.DeepEqual(tried, []string{wantIP}) || a.state.DomainHealth[host] != h {
						t.Fatalf("candidate handoff bypassed terminal backoff: tried=%v health=%+v", tried, a.state.DomainHealth[host])
					}
				}
			})
		}
	}
}

func TestManualRankedFallbackStopsOnTerminalFailure(t *testing.T) {
	a, cfg := prepareAutomaticApp(t)
	d := Domain{Host: "fallback.example", Class: "latency", Mode: "http", Enabled: true}
	const current = "104.16.0.1"
	work := AutomaticDomainWork{CurrentIP: current, Ranked: true, Candidates: true}
	gate := &automaticProbeGate{connectFailures: map[string]time.Time{}}
	calls := 0
	probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
		calls++
		if ip != current {
			t.Errorf("fallback probe used %s, want %s", ip, current)
		}
		return false, "HTTP 429"
	}
	r := a.verifyAutomaticDomain(withManualOperation(t.Context()), cfg, nil, nil, d, work, nil, DomainHealth{}, gate, probe)
	if calls != 1 || !r.Done || r.Passed || r.Preserved || r.NeedsRefresh || r.Detail != "HTTP 429" {
		t.Fatalf("terminal fallback failure did not stop verification: calls=%d result=%+v", calls, r)
	}
}
