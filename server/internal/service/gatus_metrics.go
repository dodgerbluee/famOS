package service

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// gatusRecentChecks is how many checks the status feed looks back over, so a
// service counts as unstable for as long either way.
const gatusRecentChecks = 20

// errGatusSignIn tells whoever presses Test how to let FamOS in.
var errGatusSignIn = errors.New(`Gatus asks for a sign-in. Add "metrics: true" to its config and restart it, so FamOS can read its metrics page`)

// gatusHistory remembers when each service last failed. The metrics page only
// counts checks since Gatus started, so this is learned from one read to the next.
type gatusHistory struct {
	mu       sync.Mutex
	address  string
	services map[string]gatusCounts
}

type gatusCounts struct {
	total, failed float64
	// failedAt is the total when a failure was last seen, or 0 for never.
	failedAt float64
}

type gatusReading struct {
	key, name, group string
	up               bool
	total, failed    float64
}

func (s *GatusService) fetchMetrics(ctx context.Context, baseURL string, recent *gatusHistory) (*GatusStatus, error) {
	resp, err := s.get(ctx, baseURL+"/metrics")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	// Without the setting there is no such page. A proxy may answer with a login page.
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/plain") {
		return nil, errGatusSignIn
	}
	readings, err := readGatusMetrics(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read gatus metrics: %w", err)
	}
	return countServices(recent.classify(baseURL, readings)), nil
}

func (h *gatusHistory) classify(address string, readings []*gatusReading) []GatusServiceSummary {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.address != address {
		h.address, h.services = address, nil
	}

	next := make(map[string]gatusCounts, len(readings))
	services := make([]GatusServiceSummary, 0, len(readings))
	for _, r := range readings {
		now := gatusCounts{total: r.total, failed: r.failed}
		before, known := h.services[r.key]
		if r.total < before.total { // Gatus restarted and counts from zero.
			before, known = gatusCounts{}, false
		}
		// At the first read, old failures could be from any time. They are
		// certainly recent only while there have been few checks.
		if !r.up || (known && r.failed > before.failed) || (!known && r.failed > 0 && r.total <= gatusRecentChecks) {
			now.failedAt = r.total
		} else {
			now.failedAt = before.failedAt
		}
		next[r.key] = now

		status := "healthy"
		if !r.up {
			status = "failing"
		} else if now.failedAt > 0 && r.total-now.failedAt < gatusRecentChecks {
			status = "unstable"
		}
		services = append(services, GatusServiceSummary{Name: r.name, Group: r.group, Status: status})
	}
	h.services = next
	return services
}

// readGatusMetrics picks each service's state and check counts out of
// Prometheus text. Services that were not checked yet are not in it.
func readGatusMetrics(body io.Reader) ([]*gatusReading, error) {
	byKey := map[string]*gatusReading{}
	var found []*gatusReading

	lines := bufio.NewScanner(body)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		metric, rest, ok := strings.Cut(lines.Text(), "{")
		if !ok || (metric != "gatus_results_endpoint_success" && metric != "gatus_results_total") {
			continue
		}
		labels, value, err := readSample(rest)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", metric, err)
		}
		r := byKey[labels["key"]]
		if r == nil {
			r = &gatusReading{key: labels["key"], name: labels["name"], group: labels["group"]}
			byKey[r.key] = r
			found = append(found, r)
		}
		if metric == "gatus_results_endpoint_success" {
			r.up = value == 1
			continue
		}
		r.total += value
		if labels["success"] == "false" {
			r.failed += value
		}
	}
	return found, lines.Err()
}

var unescapeLabel = strings.NewReplacer(`\\`, `\`, `\"`, `"`, `\n`, "\n")

// readSample reads what follows the "{" of a line: a="b",c="d"} 1
func readSample(text string) (map[string]string, float64, error) {
	bad := errors.New("unexpected line")
	labels := map[string]string{}
	for !strings.HasPrefix(text, "}") {
		name, rest, ok := strings.Cut(text, `="`)
		if !ok {
			return nil, 0, bad
		}
		end := 0
		for end < len(rest) && rest[end] != '"' {
			if rest[end] == '\\' {
				end++
			}
			end++
		}
		if end >= len(rest) {
			return nil, 0, bad
		}
		labels[name] = unescapeLabel.Replace(rest[:end])
		text = strings.TrimPrefix(rest[end+1:], ",")
	}
	fields := strings.Fields(text[1:])
	if len(fields) == 0 {
		return nil, 0, bad
	}
	value, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return nil, 0, bad
	}
	return labels, value, nil
}
