package main

import (
	"net"
	"sort"
	"strings"
	"time"
)

func domainCheckDue(h DomainHealth, now time.Time) bool {
	at, err := time.Parse(time.RFC3339, h.NextCheck)
	return err != nil || !now.Before(at)
}

func failureNeedsCandidates(detail string) bool {
	return failureClassNeedsCandidates(domainFailureClass(detail))
}

func failureClassNeedsCandidates(class string) bool {
	switch class {
	case "rate-limit", "configuration-or-authentication", "application-response":
		return false
	default:
		return true
	}
}

func domainOutcome(h DomainHealth, passed bool, detail string, now time.Time, cfg Config, host string) DomainHealth {
	if passed {
		h.FailureStreak = 0
		h.LastSuccess = now.Format(time.RFC3339)
		h.NextCheck = ""
		h.FailureClass = ""
		return h
	}
	h.FailureStreak++
	h.LastFailure = now.Format(time.RFC3339)
	h.FailureClass = domainFailureClass(detail)
	base := time.Duration(cfg.RepairIntervalMinutes) * time.Minute
	if base <= 0 {
		base = 15 * time.Minute
	}
	capDelay := time.Duration(cfg.Repair.RefreshMaxBackoffMinutes) * time.Minute
	if capDelay < base {
		capDelay = base
	}
	for i := 1; i < h.FailureStreak && base < capDelay; i++ {
		base *= 2
	}
	if base > capDelay {
		base = capDelay
	}
	h.NextCheck = now.Add(base + scheduleJitter(host+h.LastFailure, base)).Format(time.RFC3339)
	return h
}

func (a *App) retryDueConfig(cfg Config, now time.Time) Config {
	a.mu.RLock()
	defer a.mu.RUnlock()
	cfg.Domains = append([]Domain(nil), cfg.Domains...)
	active := cfg.Domains[:0]
	for _, d := range cfg.Domains {
		if domainCheckDue(a.state.DomainHealth[d.Host], now) {
			active = append(active, d)
		}
	}
	cfg.Domains = active
	return cfg
}

// Existing mappings are additional verification inputs, never fresh bandwidth
// measurements. They do not bypass validation, TTL, normal or bandwidth rules.
func repairCandidates(cached []Candidate, mappings map[string]string, cfg Config, now time.Time) []Candidate {
	out := freshCandidates(cached, time.Duration(cfg.Repair.CandidateTTLMinutes)*time.Minute, now)
	seen := map[string]bool{}
	for _, c := range out {
		seen[c.IP] = true
	}
	ips := []string{}
	for _, ip := range mappings {
		parsed := net.ParseIP(ip)
		if !seen[ip] && parsed != nil && parsed.IsGlobalUnicast() && !parsed.IsPrivate() {
			seen[ip] = true
			ips = append(ips, ip)
		}
	}
	sort.Strings(ips)
	_, fallbackLimit := candidatePoolLimits(cfg)
	if len(ips) > fallbackLimit {
		ips = ips[:fallbackLimit]
	}
	for _, ip := range ips {
		out = append(out, Candidate{IP: ip, LatencyOnly: true, mappingFallback: true})
	}
	return out
}

func domainFailureClass(detail string) string {
	s := strings.ToLower(detail)
	// Text beyond final= is diagnostic context and must not take part in policy.
	s, _, _ = strings.Cut(s, " final=")
	status := httpStatusCodeFromDetail(s)
	switch {
	case status == 429:
		return "rate-limit"
	case status == 401 || status == 407 || strings.Contains(s, "reference unavailable") || strings.Contains(s, "reference invalid") || strings.Contains(s, "invalid custom http") || strings.Contains(s, "sample missing") || strings.Contains(s, "request invalid") || strings.Contains(s, "request error"):
		return "configuration-or-authentication"
	case strings.Contains(s, "response did not match configured pattern") || strings.Contains(s, "response exceeds probe limit") || strings.HasPrefix(s, "announce rejected ·") || strings.HasPrefix(s, "tracker replied · candidate reachable"):
		return "application-response"
	case status == 403 && strings.Contains(s, " · cloudflare 1034"):
		return "restricted-edge"
	case strings.HasPrefix(s, "dns lookup "):
		return "dns"
	case strings.HasPrefix(s, "tls handshake "):
		return "tls"
	case strings.HasPrefix(s, "tcp connection ") || strings.Contains(s, "shared ip tcp failure"):
		return "tcp"
	case strings.HasPrefix(s, "redirect rejected"):
		return "redirect"
	case status >= 500:
		return "upstream-http"
	case strings.HasPrefix(s, "http request ") || strings.HasPrefix(s, "http response body "):
		return "http-transport"
	case status != 0 || strings.Contains(s, "http"):
		return "http"
	case strings.Contains(s, "timeout") || strings.Contains(s, "deadline") || strings.Contains(s, "connection"):
		return "network"
	default:
		return "unresolved"
	}
}

// Keep still-fresh evidence from earlier scans. Replacing a duplicate never
// transfers a previous bandwidth measurement onto a newer latency-only result.
func (a *App) storeCandidates(candidates []Candidate, cfg Config) {
	a.mu.Lock()
	defer a.mu.Unlock()
	merged := append([]Candidate(nil), candidates...)
	merged = append(merged, freshCandidates(a.state.Candidates, time.Duration(cfg.Repair.CandidateTTLMinutes)*time.Minute, time.Now())...)
	a.state.Candidates = compactCandidates(merged, cfg)
}

// Keep measured addresses and a small independent reserve for verified latency
// domains. Sorting within each tier retains the strategy's preferred evidence.
func compactCandidates(all []Candidate, cfg Config) []Candidate {
	measuredLimit, spares := candidatePoolLimits(cfg)
	var measured, latency []Candidate
	// CFST's bandwidth file precedes the latency file for the same scan.
	// A newer scan likewise precedes retained evidence from older scans.
	seen := make(map[string]bool, len(all))
	for _, c := range all {
		if seen[c.IP] {
			continue
		}
		seen[c.IP] = true
		if c.LatencyOnly || c.SpeedMB <= 0 {
			c.LatencyOnly = true
			latency = append(latency, c)
		} else {
			measured = append(measured, c)
		}
	}
	selectFresh := func(pool []Candidate, class string, limit int) []Candidate {
		pool = rankCandidatesForClass(pool, class)
		sort.SliceStable(pool, func(i, j int) bool {
			if pool[i].ObservedAt == pool[j].ObservedAt {
				return false
			}
			left, _ := time.Parse(time.RFC3339Nano, pool[i].ObservedAt)
			right, _ := time.Parse(time.RFC3339Nano, pool[j].ObservedAt)
			return left.After(right)
		})
		if len(pool) > limit {
			pool = pool[:limit]
		}
		return pool
	}
	measured = selectFresh(measured, "bandwidth", measuredLimit)
	if spares > 200-len(measured) {
		spares = 200 - len(measured)
	}
	return rankCandidates(append(measured, selectFresh(latency, "latency", spares)...))
}

func candidatePoolLimits(cfg Config) (int, int) {
	measuredLimit := cfg.CFST.DownloadCount
	if measuredLimit < cfg.Repair.CandidateMinCount {
		measuredLimit = cfg.Repair.CandidateMinCount
	}
	if measuredLimit < 1 {
		measuredLimit = 20
	}
	if measuredLimit > 200 {
		measuredLimit = 200
	}
	spares := cfg.Repair.CandidateMinCount
	if spares < 8 {
		spares = 8
	}
	if spares > 200 {
		spares = 200
	}
	return measuredLimit, spares
}
