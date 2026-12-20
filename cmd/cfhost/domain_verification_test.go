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
		for _, ip := range []string{current, former, "127.0.0.1", "10.0.0.5", "100.64.0.1", "fc00::1", firstDNS, firstDNS, secondDNS, "104.16.0.6"} {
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

func TestTrackerMappingProtectedByFreshTransmissionSuccess(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		age                   time.Duration
		failure, priorMapping bool
		manual                bool
		wantRetained          bool
	}{
		{name: "automatic conflict", age: time.Second, wantRetained: true},
		{name: "manual conflict", age: time.Second, manual: true, wantRetained: true},
		{name: "stale success", age: 31 * time.Minute},
		{name: "success predates last mapping change", age: 10 * time.Second, priorMapping: true},
		{name: "real downloader rejects mapping", age: time.Second, failure: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, cfg := prepareAutomaticApp(t)
			const host, current, next = "tracker.example", "104.16.0.1", "104.16.0.2"
			d := Domain{Host: host, Class: "latency", Mode: "tracker", Enabled: true}
			cfg.Domains = []Domain{d}
			now := time.Now()
			acceptedAt := now.Add(-tc.age).Unix()
			var reannounces int32
			rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					Method string `json:"method"`
				}
				_ = json.NewDecoder(r.Body).Decode(&request)
				if strings.Contains(request.Method, "reannounce") {
					atomic.AddInt32(&reannounces, 1)
				}
				result := "Success"
				if tc.failure {
					result = "Tracker HTTP 403"
				}
				fmt.Fprintf(w, `{"result":"success","arguments":{"torrents":[{"id":1,"hashString":%q,"status":6,"leftUntilDone":0,"isFinished":true,"trackerStats":[{"announce":"https://tracker.example/announce","hasAnnounced":true,"lastAnnounceResult":%q,"lastAnnounceTime":%d,"lastAnnounceSucceeded":%t}]}]}}`, testHashA, result, acceptedAt, !tc.failure)
			}))
			defer rpc.Close()
			cfg.Tracker.RealAnnounce = true
			cfg.Tracker.Transmission = DownloaderClientConfig{Enabled: true, URL: rpc.URL}
			if err := os.WriteFile(cfg.Tracker.SamplesPath, []byte(host+"\t/announce\t"+testHashA+"\thttps://tracker.example/announce\n"), 0600); err != nil {
				t.Fatal(err)
			}
			a.config = cfg
			a.state.Mappings[host] = current
			a.state.Candidates = []Candidate{{IP: next, ObservedAt: now.Format(time.RFC3339Nano)}}
			oldSuccess := now.Add(-time.Hour).Format(time.RFC3339Nano)
			a.state.DomainHealth[host] = DomainHealth{LastSuccess: oldSuccess, FailureStreak: 1}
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
				if a.state.Mappings[host] != current || !reflect.DeepEqual(tried, []string{current}) || h.LastSuccess != oldSuccess || h.FailureStreak != 1 || h.FailureClass != "restricted-edge" || h.NextCheck != "" || !strings.Contains(status, "Transmission announce accepted · direct probe failed") || a.state.CandidateRefresh.Requested || atomic.LoadInt32(&reannounces) != 0 {
					t.Fatalf("healthy mapping not safely retained: status=%q tried=%v health=%+v", status, tried, h)
				}
			} else if a.state.Mappings[host] != next || !strings.Contains(status, "verified") {
				t.Fatalf("stale or adverse evidence blocked repair: status=%q tried=%v", status, tried)
			}
		})
	}
}
