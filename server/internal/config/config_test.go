package config

import "testing"

func TestAnUnknownTimezoneFallsBackToUTC(t *testing.T) {
	for _, zone := range []string{"", "Mars/Olympus"} {
		t.Setenv("TZ", zone)
		if cfg := Load(); cfg.Timezone != "UTC" {
			t.Errorf("TZ=%q gives %q", zone, cfg.Timezone)
		}
	}
}
