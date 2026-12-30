package db

import (
	"path/filepath"
	"testing"
)

func TestCameraVariablesMoveToSettingsOnce(t *testing.T) {
	names := []string{"FRIGATE_URL", "MQTT_BROKER", "MQTT_HOST", "MQTT_PORT", "MQTT_USERNAME", "MQTT_PASSWORD", "MQTT_BASE_TOPIC", "MQTT_CLIENT_ID"}
	for _, test := range []struct {
		name             string
		env, saved, want map[string]string
	}{
		{name: "nothing set", want: map[string]string{"frigate_url": "", "mqtt_host": "", "mqtt_port": ""}},
		{
			name: "only variables",
			env:  map[string]string{"FRIGATE_URL": "http://cam:5000", "MQTT_BROKER": "tcp://broker:1884", "MQTT_USERNAME": "me", "MQTT_PASSWORD": "pass"},
			want: map[string]string{"frigate_url": "http://cam:5000", "mqtt_host": "broker", "mqtt_port": "1884", "mqtt_username": "me", "mqtt_password": "pass"},
		},
		{
			name:  "Settings win and blanks are filled",
			env:   map[string]string{"FRIGATE_URL": "http://old:5000", "MQTT_HOST": "old", "MQTT_PORT": "1999", "MQTT_USERNAME": "me"},
			saved: map[string]string{"frigate_url": `"http://mine:5000"`, "mqtt_host": `"mine"`, "mqtt_username": `""`},
			want:  map[string]string{"frigate_url": "http://mine:5000", "mqtt_host": "mine", "mqtt_port": "1999", "mqtt_username": "me"},
		},
		{
			name:  "the old broker setting beats variables",
			env:   map[string]string{"MQTT_HOST": "old", "MQTT_PORT": "1999"},
			saved: map[string]string{"mqtt_broker": `"tcp://mine:1885"`},
			want:  map[string]string{"mqtt_host": "mine", "mqtt_port": "1885"},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			for _, name := range names {
				t.Setenv(name, "")
			}
			d, err := New(filepath.Join(t.TempDir(), "home.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer d.Close()
			run := func() {
				t.Helper()
				if err := d.Migrate(); err != nil {
					t.Fatal(err)
				}
			}
			run()
			// The household as the version before this one left it.
			if _, err := d.Exec(`PRAGMA user_version = 6`); err != nil {
				t.Fatal(err)
			}
			for key, value := range test.saved {
				if _, err := d.Exec(`INSERT INTO app_settings (key, value) VALUES (?, ?)`, key, value); err != nil {
					t.Fatal(err)
				}
			}
			for key, value := range test.env {
				t.Setenv(key, value)
			}
			run()
			for key, want := range test.want {
				if got := d.setting(key); got != want {
					t.Errorf("%s is %q, want %q", key, got, want)
				}
			}
			// Clearing the address afterwards must last through a restart.
			d.Exec(`UPDATE app_settings SET value = '""' WHERE key = 'frigate_url'`)
			run()
			if got := d.setting("frigate_url"); got != "" {
				t.Errorf("a cleared address came back as %q", got)
			}
		})
	}
}
