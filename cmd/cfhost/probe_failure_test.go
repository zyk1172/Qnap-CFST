package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
)

func TestAuthenticatedProbeClassifiesFailuresWithoutLoggingResponse(t *testing.T) {
	const secret = "secret-test-value"
	t.Setenv("CFHOST_PROBE_MEMBERSHIP", secret)
	t.Setenv("CFHOST_PROBE_MEMBERSHIP_HOST", "api.example")
	d := Domain{Host: "api.example", Mode: "http", Class: "latency", Endpoint: "/api/member/profile", HTTPProbe: &HTTPProbeConfig{
		Method: "POST", Headers: []HTTPProbeHeader{{Name: "x-api-key", ValueRef: "env:CFHOST_PROBE_MEMBERSHIP"}},
		BodyRegex: `"code":"0","data":\{"id":`,
	}}
	for _, tc := range []struct {
		name, body, class string
		status            int
		passed, tryMore   bool
	}{
		{"restricted edge", "error code: 1034\n" + secret, "restricted-edge", 403, false, true},
		{"other forbidden", "Forbidden", "http", 403, false, true},
		{"invalid key", secret, "configuration-or-authentication", 401, false, false},
		{"rate limited", secret, "rate-limit", 429, false, false},
		{"upstream error", secret, "upstream-http", 503, false, true},
		{"business rejected", `{"code":"9","data":null}`, "application-response", 200, false, false},
		{"member accepted", `{"code":"0","data":{"id":1}}`, "", 200, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.Path != d.Endpoint || r.Header.Get("x-api-key") != secret {
					t.Error("probe did not send configured membership request")
				}
				w.Header().Set("Server", "cloudflare")
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer s.Close()
			passed, detail := customProbeAttempt(context.Background(), d, s.Client(), s.URL, "")
			if passed != tc.passed || strings.Contains(detail, secret) {
				t.Fatalf("passed=%t or private diagnostics leak", passed)
			}
			if !passed && (domainFailureClass(detail) != tc.class || failureNeedsCandidates(detail) != tc.tryMore) {
				t.Errorf("class=%s detail=%q try more=%t", domainFailureClass(detail), detail, failureNeedsCandidates(detail))
			}
		})
	}
}

func TestProbeTLSFailureDoesNotPublishRequestURL(t *testing.T) {
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer s.Close()
	// The default root store must reject the disposable server certificate.
	req, err := http.NewRequest(http.MethodGet, s.URL+"/?passkey=test-passkey", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, detail := doProbeRequest(&http.Client{Transport: &http.Transport{}}, req)
	if resp != nil || domainFailureClass(detail) != "tls" || strings.Contains(detail, "test-passkey") {
		t.Fatalf("unexpected TLS failure detail %q", detail)
	}
}

func TestCustomProbeNeverUsesEnvironmentProxy(t *testing.T) {
	var hits int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.WriteHeader(http.StatusOK)
	}))
	defer proxy.Close()
	t.Setenv("HTTPS_PROXY", proxy.URL)
	t.Setenv("NO_PROXY", "")
	d := Domain{Host: "api.example", Mode: "http", Class: "latency", Endpoint: "/", HTTPProbe: &HTTPProbeConfig{}}
	passed, _ := verifyCustomHTTPProbe(context.Background(), d, "invalid:address", defaultConfig())
	if passed || atomic.LoadInt32(&hits) != 0 {
		t.Fatal("environment proxy was used as candidate verification")
	}
}

func TestRateLimitOrBusinessRejectionStopsBeforeDNS(t *testing.T) {
	for _, detail := range []string{"HTTP 429", "HTTP 401", "HTTP 200 · response did not match configured pattern"} {
		t.Run(detail, func(t *testing.T) {
			a, cfg := prepareAutomaticApp(t)
			d := Domain{Host: "policy.example", Mode: "http", Class: "latency", Enabled: true}
			cfg.Domains = []Domain{d}
			a.config = cfg
			a.state.Mappings[d.Host] = "104.16.0.1"
			a.lookupDomainIPs = func(context.Context, string, string) ([]netip.Addr, error) {
				t.Error("DNS looked up after terminal probe failure")
				return nil, nil
			}
			var calls int
			probe := func(_ context.Context, _ Domain, _ string, _ Config, _ map[string]TrackerSample) (bool, string) {
				calls++
				return false, detail
			}
			if err := a.runAutomaticRepairWithPolicy(context.Background(), cfg, shortAutomaticPolicy(), probe); err != nil {
				t.Fatal(err)
			}
			if calls != 1 || a.state.CandidateRefresh.Requested || a.state.DomainHealth[d.Host].NextCheck == "" {
				t.Fatalf("terminal response led to more probes: calls=%d, refresh=%t", calls, a.state.CandidateRefresh.Requested)
			}
		})
	}
}
