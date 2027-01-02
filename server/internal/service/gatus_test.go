package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// gatusWithSignIn is a Gatus whose status feed is behind a sign-in.
func gatusWithSignIn(t *testing.T, metrics http.HandlerFunc) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/endpoints/statuses", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnauthorized) })
	if metrics != nil {
		mux.HandleFunc("/metrics", metrics)
	}
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func service(name string, up, passed, failed int) string {
	labels := fmt.Sprintf(`group="3️⃣ home-server",key="3️⃣-home-server_%s",name="%s"`, name, name)
	return fmt.Sprintf("gatus_results_endpoint_success{%s,type=\"HTTP\"} %d\n"+
		"gatus_results_total{%s,success=\"false\",type=\"HTTP\"} %d\n"+
		"gatus_results_total{%s,success=\"true\",type=\"HTTP\"} %d\n", labels, up, labels, failed, labels, passed)
}

func TestGatusWithASignInIsReadFromItsMetrics(t *testing.T) {
	page := ""
	server := gatusWithSignIn(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		fmt.Fprint(w, "# TYPE go_goroutines gauge\ngo_goroutines 12\ngo_info{version=\"go1\"} 1\n"+page)
	})
	s := NewGatusService(nil)
	recent := &gatusHistory{}

	for _, step := range []struct{ name, page, want string }{
		{"nothing checked yet", "", ""},
		{"old failures are not recent", service("a", 1, 900, 5) + service("b", 0, 1, 1), "a=healthy b=failing"},
		{"failed between reads, and back up", service("a", 1, 901, 6) + service("b", 1, 2, 1), "a=unstable b=unstable"},
		{"19 good checks later", service("a", 1, 920, 6), "a=unstable"},
		{"20 good checks later", service("a", 1, 921, 6), "a=healthy"},
		{"Gatus restarted", service("a", 1, 3, 0), "a=healthy"},
		{"Gatus restarted and a check failed", service("a", 1, 1, 1), "a=unstable"},
	} {
		page = step.page
		status, err := s.fetch(context.Background(), server.URL, recent)
		if err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		var got []string
		for _, one := range status.Services {
			if one.Group != "3️⃣ home-server" {
				t.Errorf("%s: group %q", step.name, one.Group)
			}
			got = append(got, one.Name+"="+one.Status)
		}
		if strings.Join(got, " ") != step.want {
			t.Errorf("%s: got %v, want %s", step.name, got, step.want)
		}
		if status.Total != len(got) || status.Healthy+status.Unstable+status.Failing != len(got) {
			t.Errorf("%s: counts %+v", step.name, status)
		}
	}
}

func TestGatusWithASignInAndNoMetricsSaysWhatToDo(t *testing.T) {
	loginPage := func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, "<html>Sign in</html>")
	}
	for name, metrics := range map[string]http.HandlerFunc{"off": nil, "login page": loginPage} {
		if err := NewGatusService(nil).Check(context.Background(), gatusWithSignIn(t, metrics).URL); !errors.Is(err, errGatusSignIn) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestGatusWithoutASignInIsReadFromItsStatusFeed(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/endpoints/statuses" {
			t.Errorf("asked for %s", r.URL.Path)
		}
		fmt.Fprint(w, `[{"name":"a","results":[{"success":false},{"success":true}]},{"name":"b","results":[{"success":false}]}]`)
	}))
	defer server.Close()
	status, err := NewGatusService(nil).fetch(context.Background(), server.URL, &gatusHistory{})
	if err != nil {
		t.Fatal(err)
	}
	if status.Total != 2 || status.Unstable != 1 || status.Failing != 1 {
		t.Errorf("got %+v", status)
	}
}

func TestReadSample(t *testing.T) {
	labels, value, err := readSample(`name="a \"b\", {c}=\\n",group=""} 1.5e+03 1700000000`)
	if err != nil || value != 1500 || labels["name"] != `a "b", {c}=\n` || labels["group"] != "" {
		t.Errorf("got %q %v %v", labels, value, err)
	}
	for _, bad := range []string{``, `a="b`, `a="b\`, `a="b"}`, `a="b"} up`} {
		if _, _, err := readSample(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}
