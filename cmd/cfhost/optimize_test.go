package main

import (
	"context"
	"reflect"
	"testing"
)

func TestOptimizeTriesNextCandidateBeforeRetry(t *testing.T) {
	cfg := defaultConfig()
	cfg.Verify.HTTPRetries = 3
	domain := Domain{Host: "example.test", Mode: "http", Class: "latency"}
	order := []Candidate{{IP: "192.0.2.1"}, {IP: "192.0.2.2"}}
	var calls, reported []string
	probe := func(_ context.Context, _ Domain, ip string, got Config, _ map[string]TrackerSample) (bool, string) {
		calls = append(calls, ip)
		if got.Verify.HTTPRetries != 1 {
			t.Errorf("candidate probe received %d inline retries", got.Verify.HTTPRetries)
		}
		if ip == order[0].IP {
			return false, "context deadline exceeded"
		}
		return true, "HTTP 200"
	}
	progress := func(round, candidate, total int, ip string) {
		reported = append(reported, ip)
		if round != 1 || total != 2 || candidate != len(reported) {
			t.Errorf("unexpected progress: round=%d candidate=%d total=%d", round, candidate, total)
		}
	}
	got := probeOptimizeCandidates(context.Background(), cfg, domain, nil, order, "", probe, progress)
	want := []string{order[0].IP, order[1].IP}
	if got.IP != order[1].IP || got.Attempts != 2 || !reflect.DeepEqual(calls, want) || !reflect.DeepEqual(reported, want) {
		t.Fatalf("result=%+v calls=%v progress=%v", got, calls, reported)
	}
}

func TestOptimizeRetainsRetryBudgetForTransientFailure(t *testing.T) {
	cfg := defaultConfig()
	cfg.Verify.HTTPRetries = 3
	domain := Domain{Host: "example.test", Mode: "http", Class: "latency"}
	order := []Candidate{{IP: "192.0.2.1"}, {IP: "192.0.2.2"}}
	var calls []string
	probe := func(_ context.Context, _ Domain, ip string, _ Config, _ map[string]TrackerSample) (bool, string) {
		calls = append(calls, ip)
		if ip == order[0].IP {
			return false, "HTTP 403"
		}
		if len(calls) == 4 {
			return true, "HTTP 200"
		}
		return false, "context deadline exceeded"
	}
	got := probeOptimizeCandidates(context.Background(), cfg, domain, nil, order, order[0].IP, probe, func(int, int, int, string) {})
	want := []string{order[0].IP, order[1].IP, order[1].IP, order[1].IP}
	if got.IP != order[1].IP || !got.OldTried || !got.OldHardFailed || !reflect.DeepEqual(calls, want) {
		t.Fatalf("result=%+v calls=%v; want calls=%v", got, calls, want)
	}
}
