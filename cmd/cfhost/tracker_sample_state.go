package main

import (
	"context"
	"strings"
	"time"
)

type TrackerSampleRuntime struct {
	Available bool   `json:"available"`
	Source    string `json:"source,omitempty"`
	Tested    bool   `json:"tested"`
	Reachable bool   `json:"reachable,omitempty"`
	Announce  string `json:"announce,omitempty"`
	Passed    bool   `json:"passed"`
	Detail    string `json:"detail,omitempty"`
	LastTest  string `json:"lastTest,omitempty"`
}

func (a *App) recordHTTPProbe(d Domain, ok bool, detail string) {
	if d.Mode != "http" {
		return
	}
	statusCode := httpStatusCodeFromDetail(detail)
	if ok && statusCode == 0 {
		// Normal-mode HTTP domains intentionally skip verification. Do not turn
		// that policy decision into a synthetic successful HTTP probe.
		return
	}
	now := time.Now().Format(time.RFC3339)
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.state.HTTPProbe == nil {
		a.state.HTTPProbe = map[string]HTTPProbeRuntime{}
	}
	st := a.state.HTTPProbe[d.Host]
	st.Available = true
	st.Reachable = ok
	st.StatusCode = statusCode
	st.Detail = strings.TrimSpace(detail)
	st.CheckedAt = now
	if ok {
		st.LastSuccessCode = statusCode
		st.LastSuccessAt = now
	} else {
		st.LastFailureCode = statusCode
		st.LastFailureAt = now
		st.LastFailureDetail = strings.TrimSpace(detail)
	}
	a.state.HTTPProbe[d.Host] = st
}

func (a *App) refreshTrackerSampleInventory(cfg Config) {
	manual, _ := loadTrackerSamples(cfg.Tracker.SamplesPath)
	auto, _ := loadTrackerSamples(cfg.Tracker.AutoSamplesPath)
	a.updateTrackerSampleInventory(cfg, manual, auto)

	keep := make(map[string]bool)
	for _, d := range cfg.Domains {
		if d.Mode == "tracker" && d.Class != "normal" {
			keep[d.Host] = true
		}
	}
	a.mu.Lock()
	for host := range a.state.TrackerSamples {
		if !keep[host] {
			delete(a.state.TrackerSamples, host)
		}
	}
	a.mu.Unlock()
}

func (a *App) updateTrackerSampleInventory(cfg Config, manual, auto map[string]TrackerSample) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.state.TrackerSamples == nil {
		a.state.TrackerSamples = map[string]TrackerSampleRuntime{}
	}
	for _, d := range cfg.Domains {
		if d.Mode != "tracker" || d.Class == "normal" || isFollowDomain(d) {
			delete(a.state.TrackerSamples, d.Host)
			if d.Class == "normal" || isFollowDomain(d) {
				delete(a.state.TrackerKeepalive, d.Host)
			}
			continue
		}
		st := a.state.TrackerSamples[d.Host]
		source := ""
		if _, ok := manual[d.Host]; ok {
			source = "manual"
		} else if _, ok := auto[d.Host]; ok {
			source = "auto"
		}
		st.Available = source != ""
		st.Source = source
		if !st.Available {
			st.Tested = false
			st.Reachable = false
			st.Announce = ""
			st.Passed = false
			st.Detail = ""
			st.LastTest = ""
		}
		a.state.TrackerSamples[d.Host] = st
	}
}

func (a *App) markTrackerSamplesPending(domains []string) {
	if len(domains) == 0 {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.state.TrackerSamples == nil {
		a.state.TrackerSamples = map[string]TrackerSampleRuntime{}
	}
	for _, host := range domains {
		st := a.state.TrackerSamples[host]
		if !st.Available || st.Source == "manual" {
			continue
		}
		st.Tested = false
		st.Reachable = false
		st.Announce = ""
		st.Passed = false
		st.Detail = "已获取，等待维护验证"
		st.LastTest = ""
		a.state.TrackerSamples[host] = st
	}
}

func (a *App) recordTrackerSampleTest(cfg Config, d Domain, ok bool, detail string) {
	a.recordTrackerVerdict(cfg, d, trackerProbeVerdict{Reachable: ok, Accepted: ok && strings.HasPrefix(detail, "announce accepted"), Detail: detail})
}

func (a *App) recordTrackerVerdict(cfg Config, d Domain, v trackerProbeVerdict) {
	if d.Mode != "tracker" || d.Class == "normal" || isFollowDomain(d) || !cfg.Tracker.RealAnnounce {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.state.TrackerSamples == nil {
		a.state.TrackerSamples = map[string]TrackerSampleRuntime{}
	}
	st := a.state.TrackerSamples[d.Host]
	st.Available = true
	st.Tested = true
	st.Reachable = v.Reachable
	st.Passed = v.Accepted
	st.Announce = ""
	switch {
	case v.Accepted:
		st.Announce = "accepted"
	case v.Reachable && strings.HasPrefix(v.Detail, trackerMultiIPDetail):
		st.Announce = trackerMultiIPAnnounce
	case v.Reason != "":
		st.Announce = "rejected"
	case v.Reachable:
		st.Announce = "unconfirmed"
	}
	st.Detail = strings.TrimSpace(v.Detail)
	st.LastTest = time.Now().Format(time.RFC3339)
	a.state.TrackerSamples[d.Host] = st
}

func (a *App) verifyDomain(ctx context.Context, d Domain, ip string, cfg Config, samples map[string]TrackerSample) (bool, string) {
	if d.Mode == "tracker" && !normalModeSkipsVerification(d) && !isFollowDomain(d) && cfg.Tracker.RealAnnounce {
		sample, ok := samples[d.Host]
		if !ok {
			a.mu.Lock()
			if a.state.TrackerSamples == nil {
				a.state.TrackerSamples = map[string]TrackerSampleRuntime{}
			}
			a.state.TrackerSamples[d.Host] = TrackerSampleRuntime{Detail: "tracker sample missing"}
			a.mu.Unlock()
			return false, "tracker sample missing"
		}
		v := verifyTrackerAnnounce(ctx, d, ip, sample, cfg)
		if ctx.Err() == nil {
			a.recordTrackerVerdict(cfg, d, v)
		}
		return v.Reachable, v.Detail
	}
	ok, detail := verifyConfiguredDomain(ctx, d, ip, cfg, samples)
	if ctx.Err() == nil {
		a.recordHTTPProbe(d, ok, detail)
	}
	return ok, detail
}
