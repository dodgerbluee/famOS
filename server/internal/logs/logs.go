// Package logs writes structured messages to stdout and keeps the newest ones in
// memory for Admin > Logs.
package logs

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Entry struct {
	Time    time.Time `json:"time"`
	Level   string    `json:"level"`
	Message string    `json:"message"`
	Detail  string    `json:"detail"`
	level   slog.Level
}

const limit = 500

// Warnings are kept apart as well, so that a busy day does not push them out.
var kept struct {
	sync.Mutex
	entries, problems []Entry
}

// Start makes this the log of the whole program. Messages below Info, such as one
// per page that is looked at, go to stdout only: a wall screen asks for something all day.
func Start() {
	slog.SetDefault(slog.New(&handler{Handler: slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelDebug})}))
}

// Recent lists the messages at or above level, newest first.
func Recent(level slog.Level) []Entry {
	kept.Lock()
	defer kept.Unlock()
	entries := kept.entries
	if level >= slog.LevelWarn {
		entries = kept.problems
	}
	found := make([]Entry, 0, len(entries))
	for i := len(entries) - 1; i >= 0; i-- {
		if entries[i].level >= level {
			found = append(found, entries[i])
		}
	}
	return found
}

func Infof(format string, args ...any)  { slog.Info(fmt.Sprintf(format, args...)) }
func Debugf(format string, args ...any) { slog.Debug(fmt.Sprintf(format, args...)) }
func Warnf(format string, args ...any)  { slog.Warn(fmt.Sprintf(format, args...)) }
func Errorf(format string, args ...any) { slog.Error(fmt.Sprintf(format, args...)) }

type handler struct {
	slog.Handler
	attrs []slog.Attr
}

// address finds web addresses. The part after the host can be a secret, such as
// that of a private calendar, and errors repeat the whole address.
var address = regexp.MustCompile(`(\b[a-z]+://)(?:[^/\s"@]*@)?([^/\s"?#]+)[^\s"]*`)

func redact(text string) string { return address.ReplaceAllString(text, "$1$2") }

func (h *handler) Handle(ctx context.Context, original slog.Record) error {
	record := slog.NewRecord(original.Time, original.Level, redact(original.Message), original.PC)
	original.Attrs(func(attr slog.Attr) bool {
		if kind := attr.Value.Kind(); kind == slog.KindString || kind == slog.KindAny {
			attr.Value = slog.StringValue(redact(attr.Value.String()))
		}
		record.AddAttrs(attr)
		return true
	})
	if record.Level >= slog.LevelInfo {
		var detail []string
		add := func(attr slog.Attr) bool {
			detail = append(detail, attr.Key+": "+attr.Value.String())
			return true
		}
		for _, attr := range h.attrs {
			add(attr)
		}
		record.Attrs(add)
		keep(Entry{Time: record.Time.UTC(), Level: record.Level.String(), Message: record.Message, Detail: strings.Join(detail, "\n"), level: record.Level})
	}
	return h.Handler.Handle(ctx, record)
}

func (h *handler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &handler{h.Handler.WithAttrs(attrs), append(append([]slog.Attr(nil), h.attrs...), attrs...)}
}

func keep(entry Entry) {
	kept.Lock()
	defer kept.Unlock()
	kept.entries = newest(append(kept.entries, entry))
	if entry.level >= slog.LevelWarn {
		kept.problems = newest(append(kept.problems, entry))
	}
}

func newest(entries []Entry) []Entry {
	if len(entries) <= limit {
		return entries
	}
	return append([]Entry(nil), entries[len(entries)-limit:]...)
}
