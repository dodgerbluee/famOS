package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOtherSitesCannotChangeThings(t *testing.T) {
	handler := refuseOtherSites("https://home.example.com")(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for _, c := range []struct {
		name, method string
		headers      map[string]string
		want         int
	}{
		{"own page", "POST", map[string]string{"Origin": "http://pi:8080"}, 200},
		{"no browser", "POST", nil, 200},
		{"another app on this machine", "POST", map[string]string{"Origin": "http://pi:3000"}, 403},
		{"another site", "DELETE", map[string]string{"Origin": "http://evil.example"}, 403},
		{"another site that hides its address", "POST", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"a sandboxed page", "POST", map[string]string{"Origin": "null"}, 403},
		{"only looking", "GET", map[string]string{"Origin": "http://evil.example"}, 200},
		{"the configured address", "PUT", map[string]string{"Origin": "https://home.example.com"}, 200},
		{"behind a proxy", "PUT", map[string]string{"Origin": "https://door.example.com", "X-Forwarded-Host": "door.example.com"}, 200},
		{"the browser vouches for it", "PUT", map[string]string{"Origin": "https://door.example.com", "Sec-Fetch-Site": "same-origin"}, 200},
	} {
		r := httptest.NewRequest(c.method, "http://pi:8080/api/x", nil)
		for key, value := range c.headers {
			r.Header.Set(key, value)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d", c.name, w.Code, c.want)
		}
	}
}

func TestSavedKeysStayWithTheirServers(t *testing.T) {
	_, as := household(t)
	put := func(body string, want int, what string) {
		t.Helper()
		expect(t, as("dad", "PUT", "/api/settings", body), want, what)
	}
	put(`{"seerr_url":"http://nas:5055","seerr_api_key":"secret","mqtt_host":"nas","mqtt_password":"secret"}`, 200, "set up")
	put(`{"seerr_url":"http://elsewhere:5055"}`, 400, "move without the key")
	put(`{"seerr_url":"http://elsewhere:5055","seerr_api_key":"********"}`, 400, "move with a masked key")
	put(`{"mqtt_host":"elsewhere","mqtt_password":"********"}`, 400, "move the broker")
	put(`{"seerr_url":""}`, 200, "remove the address")
	put(`{"seerr_url":"http://elsewhere:5055"}`, 400, "move in two steps")
	put(`{"seerr_url":"http://elsewhere:5055","seerr_api_key":"new"}`, 200, "move with a new key")
	put(`{"frigate_url":"http://cam:8971","frigate_password":"secret","frigate_proxy_secret":"secret"}`, 200, "set up cameras")
	put(`{"frigate_url":"http://elsewhere:8971","frigate_password":"new"}`, 400, "move the cameras without their proxy secret")
	put(`{"frigate_url":"http://elsewhere:8971","frigate_password":"new","frigate_proxy_secret":""}`, 200, "move the cameras and drop it")
	put(`{"frigate_open_url":"javascript:alert(1)"}`, 400, "a link that is no web address")
	put(`{"frigate_open_url":"https://cam.example.com"}`, 200, "where people open Frigate")
	if to := as("dad", "GET", "/api/cameras/frigate/open", "").Header().Get("Location"); to != "https://cam.example.com" {
		t.Errorf("Open Frigate goes to %q", to)
	}
	expect(t, as("dad", "POST", "/api/settings/mqtt/test", `{"host":"127.0.0.1","port":"1","username":"x","password":"********"}`), 400, "test another broker")
	expect(t, as("mom", "PUT", "/api/family/sam", `{"birthday":"0001-01-01"}`), 400, "a birthday in year 1")
}
