package main

import (
	"context"
	"net/netip"
	"time"
)

const (
	domainDNSLimit   = 2
	domainDNSBudget  = time.Second
	domainHintMaxAge = 5 * time.Minute
)

type domainIPLookup func(context.Context, string, string) ([]netip.Addr, error)

var (
	carrierGradeNAT = netip.MustParsePrefix("100.64.0.0/10")
	dnsFakeIPRange  = netip.MustParsePrefix("198.18.0.0/15")
)

func eligibleDomainIP(ip netip.Addr, ipv6 bool) bool {
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && ip.Zone() == "" && ip.Is6() == ipv6 &&
		!carrierGradeNAT.Contains(ip) && !dnsFakeIPRange.Contains(ip)
}

// DNS results are bounded hints for one traversal of one domain. Keep them out
// of CFST's measurements, reserve counts and the persistent shared pool.
func domainCandidateHints(ctx context.Context, cfg Config, d Domain, work *AutomaticDomainWork, health DomainHealth, lookup domainIPLookup, now time.Time) []Candidate {
	if d.Class != "latency" {
		return nil
	}
	var hints []Candidate
	seen := map[string]bool{work.SkipIP: true}
	add := func(address, observed, source string) {
		ip, err := netip.ParseAddr(address)
		if err != nil {
			return
		}
		ip = ip.Unmap()
		if eligibleDomainIP(ip, cfg.CFST.IPv6) && !seen[ip.String()] {
			seen[ip.String()] = true
			hints = append(hints, Candidate{IP: ip.String(), ObservedAt: observed, Source: source, LatencyOnly: true})
		}
	}
	if at, err := time.Parse(time.RFC3339Nano, health.LastSuccess); err == nil && !now.Before(at) && now.Sub(at) <= time.Duration(cfg.Repair.CandidateTTLMinutes)*time.Minute {
		add(health.LastVerifiedIP, health.LastSuccess, "domain-last-verified")
	}
	if work.DNSCheckedAt == "" && lookup != nil && ctx.Err() == nil {
		network := "ip4"
		if cfg.CFST.IPv6 {
			network = "ip6"
		}
		lookupCtx, cancel := context.WithTimeout(ctx, domainDNSBudget)
		ips, err := lookup(lookupCtx, network, d.Host+".")
		cancel()
		if ctx.Err() != nil {
			return hints
		}
		work.DNSCheckedAt = now.Format(time.RFC3339Nano)
		work.DNSFailed = err != nil
		if err == nil {
			resolved := make(map[string]bool, domainDNSLimit)
			for _, ip := range ips {
				ip = ip.Unmap()
				if !eligibleDomainIP(ip, cfg.CFST.IPv6) || seen[ip.String()] || resolved[ip.String()] {
					continue
				}
				resolved[ip.String()] = true
				work.DNSIPs = append(work.DNSIPs, ip.String())
				if len(work.DNSIPs) == domainDNSLimit {
					break
				}
			}
		}
	}
	if at, err := time.Parse(time.RFC3339Nano, work.DNSCheckedAt); err == nil && !now.Before(at) && now.Sub(at) <= domainHintMaxAge {
		for i, ip := range work.DNSIPs {
			if i == domainDNSLimit {
				break
			}
			add(ip, work.DNSCheckedAt, "domain-dns")
		}
	}
	return hints
}
