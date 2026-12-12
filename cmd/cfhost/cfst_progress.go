package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
)

// CLI progress bars use carriage returns. Drain both streams continuously and
// only publish structured counters, including when CFST is running in the background.
func (a *App) readCFST(ctx context.Context, cmd *exec.Cmd, cfg Config) (*cfstRateLimitSignal, error) {
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = cmd.Stdout
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	defer func() { a.mu.Lock(); a.state.CFSTSchedule.Progress = ""; a.mu.Unlock() }()
	scanner := bufio.NewScanner(out)
	scanner.Split(func(data []byte, eof bool) (int, []byte, error) {
		if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
			return i + 1, data[:i], nil
		}
		if eof && len(data) > 0 {
			return len(data), data, nil
		}
		return 0, nil, nil
	})
	var signal *cfstRateLimitSignal
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "CFST_PROGRESS ") {
			var stage string
			var current, total int
			if _, err := fmt.Sscanf(line, "CFST_PROGRESS %s %d %d", &stage, &current, &total); err == nil && current >= 0 && current <= total {
				label := map[string]string{"latency": "延迟筛选", "download": "下载测速"}[stage]
				if label != "" {
					detail := fmt.Sprintf("%s %d/%d", label, current, total)
					a.mu.Lock()
					a.state.CFSTSchedule.Progress = detail
					if _, background := ctx.Value(cfstTriggerKey{}).(string); !background && a.state.Running {
						p := a.state.Progress
						a.state.Progress = newJobProgress("CFST 测速", detail, p.Step, p.Steps, current, total)
					}
					a.mu.Unlock()
				}
			}
			continue
		}
		if strings.HasPrefix(line, "CFST_SOURCE ") {
			a.noteSourceOrigin(cfg.CFST.DownloadURL, markerField(line, "origin"))
		}
		if detected, ok := parseCFSTRateLimitSignal(line); ok && signal == nil {
			signal = &detected
			if detected.Origin != "" {
				a.noteSourceOrigin(cfg.CFST.DownloadURL, detected.Origin)
			}
		}
		a.appendLog("cfst | %s", line)
	}
	if err := scanner.Err(); err != nil {
		out.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return signal, err
	}
	return signal, cmd.Wait()
}
