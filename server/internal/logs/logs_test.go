package logs

import (
	"fmt"
	"log/slog"
	"testing"
)

func TestRecentMessages(t *testing.T) {
	before := slog.Default()
	defer slog.SetDefault(before)
	Start()
	slog.Debug("a request")
	Infof("started %d", 1)
	slog.With("job", "backup").Warn("slow", "seconds", 9)
	Errorf("broke")

	all := Recent(slog.LevelInfo)
	if len(all) != 3 || all[0].Message != "broke" || all[2].Message != "started 1" {
		t.Fatalf("got %+v", all)
	}
	if all[1].Detail != "job: backup\nseconds: 9" {
		t.Errorf("detail %q", all[1].Detail)
	}
	if worst := Recent(slog.LevelError); len(worst) != 1 {
		t.Errorf("errors: %+v", worst)
	}
	Warnf(`sync: Get "https://me:pw@calendar.example.com/private-abc/basic.ics?key=1": refused`)
	if got := Recent(slog.LevelWarn)[0].Message; got != `sync: Get "https://calendar.example.com": refused` {
		t.Errorf("logged %s", got)
	}
	for i := range limit + 20 {
		Infof("%s", fmt.Sprint(i))
	}
	if all = Recent(slog.LevelInfo); len(all) != limit || all[0].Message != fmt.Sprint(limit+19) {
		t.Errorf("kept %d, newest %s", len(all), all[0].Message)
	}
	if worst := Recent(slog.LevelError); len(worst) != 1 || worst[0].Message != "broke" {
		t.Errorf("ordinary messages pushed out an error: %+v", worst)
	}
}
