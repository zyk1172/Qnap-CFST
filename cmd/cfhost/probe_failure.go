package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"regexp"
	"strings"
	"sync/atomic"
)

const edgeErrorReadLimit = 4096

var errProbeRedirect = errors.New("redirect rejected by probe policy")
var cloudflareRestrictedEdge = regexp.MustCompile(`(?i)\berror\s+code\s*:\s*1034\b`)

// Keep transport details useful without publishing request URLs, raw errors or
// response bodies. Tracker URLs may include the user's passkey.
func doProbeRequest(client *http.Client, req *http.Request) (*http.Response, string) {
	var phase uint32
	const (
		connecting = iota
		handshaking
		waitingForHTTP
	)
	trace := &httptrace.ClientTrace{
		GetConn:           func(string) { atomic.StoreUint32(&phase, connecting) },
		TLSHandshakeStart: func() { atomic.StoreUint32(&phase, handshaking) },
		GotConn:           func(httptrace.GotConnInfo) { atomic.StoreUint32(&phase, waitingForHTTP) },
	}
	resp, err := client.Do(req.WithContext(httptrace.WithClientTrace(req.Context(), trace)))
	if err == nil {
		return resp, ""
	}
	var dnsErr *net.DNSError
	var netErr net.Error
	suffix := "failed"
	if errors.Is(err, context.Canceled) {
		suffix = "cancelled"
	} else if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
		suffix = "timed out"
	}
	requestPhase := atomic.LoadUint32(&phase)
	switch {
	case errors.Is(err, errProbeRedirect):
		return nil, errProbeRedirect.Error()
	case errors.As(err, &dnsErr):
		return nil, "DNS lookup " + suffix
	case requestPhase == handshaking:
		return nil, "TLS handshake " + suffix
	case requestPhase == waitingForHTTP:
		return nil, "HTTP request " + suffix
	default:
		return nil, "TCP connection " + suffix
	}
}

func edgeFailureDetail(resp *http.Response, body []byte) string {
	if resp.StatusCode != http.StatusForbidden || !strings.EqualFold(strings.TrimSpace(resp.Header.Get("Server")), "cloudflare") {
		return ""
	}
	if len(body) > edgeErrorReadLimit {
		body = body[:edgeErrorReadLimit]
	}
	if !cloudflareRestrictedEdge.Match(body) {
		return ""
	}
	return " · Cloudflare 1034"
}

func probeResponseStatus(resp *http.Response) string {
	detail := fmt.Sprintf("HTTP %d", resp.StatusCode)
	if resp.StatusCode == http.StatusForbidden {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, edgeErrorReadLimit))
		detail += edgeFailureDetail(resp, body)
	}
	return detail
}
