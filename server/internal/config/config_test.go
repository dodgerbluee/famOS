package config

import "testing"

func TestNothingIsConnectedByDefault(t *testing.T) {
	for _, key := range []string{"FRIGATE_URL", "MQTT_BROKER", "MQTT_HOST", "TZ"} {
		t.Setenv(key, "")
	}
	cfg := Load()
	if cfg.FrigateURL != "" || cfg.MQTTHost != "" || cfg.Timezone != "UTC" {
		t.Fatalf("frigate %q, mqtt %q, timezone %q", cfg.FrigateURL, cfg.MQTTHost, cfg.Timezone)
	}
	t.Setenv("MQTT_BROKER", "tcp://broker.example:1884")
	t.Setenv("TZ", "Mars/Olympus")
	if cfg = Load(); cfg.MQTTHost != "broker.example" || cfg.MQTTPort != 1884 || cfg.Timezone != "UTC" {
		t.Fatalf("mqtt %s:%d, timezone %q", cfg.MQTTHost, cfg.MQTTPort, cfg.Timezone)
	}
}
