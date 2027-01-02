package ai

import (
	"strings"
	"testing"
)

func TestTheWeatherSummaryIsNeverJSON(t *testing.T) {
	for name, test := range map[string]struct{ answer, want string }{
		"whole":       {`{"summary":"Mild and dry.","alerts":"","suggestion":"Take a light coat."}`, "Mild and dry."},
		"in a fence":  {"```json\n{\"summary\": \"Mild and dry.\"}\n```", "Mild and dry."},
		"cut off":     {`{"summary":"Mild and dry.","alerts":"High pol`, "Mild and dry."},
		"cut early":   {`{"summary":"Mild and dr`, ""},
		"alerts list": {`{"summary":"Mild and dry.","alerts":["Pollen"]}`, "Mild and dry."},
		"plain words": {"Mild and dry.", "Mild and dry."},
		"long":        {`{"summary":"Mild and dry. ` + strings.Repeat("It stays that way for the rest of the day and night ", 9) + `"}`, "Mild and dry."},
	} {
		if got := parseWeatherInsight(test.answer); got.Summary != test.want {
			t.Errorf("%s: %q", name, got.Summary)
		}
	}
	if got := shortened(strings.Repeat("windy ", 60), 160); len([]rune(got)) > 160 || !strings.HasSuffix(got, "windy…") {
		t.Errorf("one long sentence: %q", got)
	}
}
