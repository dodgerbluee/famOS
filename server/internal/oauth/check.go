package oauth

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// CheckResult says whether people could sign in with these settings. Works is nil
// when the address answers but the client ID and secret could not be checked.
type CheckResult struct {
	Works  *bool  `json:"works"`
	Reason string `json:"reason,omitempty"`
}

func checked(works bool, reason string) CheckResult {
	return CheckResult{Works: &works, Reason: reason}
}

// Check tries the settings without anyone signing in. A provider looks at the client
// before the code, so one that only complains about a made-up code knows the client.
func (p *Provider) Check(ctx context.Context, redirectURI string) CheckResult {
	oidcProv, err := p.getOIDC(ctx)
	if err != nil {
		return checked(false, "The address does not work: "+discoveryProblem(err))
	}
	endpoint := oidcProv.Endpoint()
	if token, err := url.Parse(endpoint.TokenURL); err != nil || token.Host == "" || (token.Scheme != "http" && token.Scheme != "https") {
		return checked(false, "The address does not work: its OpenID Connect settings have no valid token_endpoint")
	}
	if p.cfg.ClientID == "" || p.cfg.ClientSecret == "" {
		return CheckResult{Reason: "The address works. Enter the client ID and secret to check those too."}
	}

	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// A sign-in finds out which of these two ways the provider takes, so either will do.
	for _, endpoint.AuthStyle = range []oauth2.AuthStyle{oauth2.AuthStyleInHeader, oauth2.AuthStyleInParams} {
		cfg := p.oauth2Config(oidcProv, redirectURI)
		cfg.Endpoint = endpoint
		_, err = cfg.Exchange(withoutRedirects(ctx), "horizon-test", oauth2.VerifierOption(oauth2.GenerateVerifier()))
		if err == nil {
			return checked(false, "The sign-in address accepted a code that does not exist, so something is wrong with it")
		}
		var refusal *oauth2.RetrieveError
		if errors.As(err, &refusal) && refusal.ErrorCode == "invalid_grant" {
			return checked(true, "")
		}
	}
	return tokenProblem(err)
}

func tokenProblem(err error) CheckResult {
	var refusal *oauth2.RetrieveError
	var unreached *url.Error
	switch {
	case errors.As(err, &unreached):
		return checked(false, "The sign-in address did not answer: "+networkProblem(err))
	case !errors.As(err, &refusal):
		return checked(false, "The sign-in address gave an answer that makes no sense")
	case refusal.ErrorCode == "invalid_client", refusal.ErrorCode == "unauthorized_client", refusal.Response.StatusCode == http.StatusUnauthorized:
		detail := refusal.ErrorDescription
		if detail == "" {
			detail = refusal.ErrorCode
		}
		if detail == "" {
			detail = fmt.Sprintf("status %d", refusal.Response.StatusCode)
		}
		return checked(false, fmt.Sprintf("The provider does not accept this client ID and secret (%s)", firstPart(detail, 200)))
	case refusal.ErrorCode != "":
		return CheckResult{Reason: fmt.Sprintf("The address works, but the client ID and secret could not be checked. The provider answered “%s”.", firstPart(refusal.ErrorCode, 60))}
	}
	return checked(false, fmt.Sprintf("The sign-in address gave an answer that makes no sense, with status %d", refusal.Response.StatusCode))
}

var answeredStatus = regexp.MustCompile(`^(\d{3}) `)

// discoveryProblem leaves out what the address sent, which may be a page of another server.
func discoveryProblem(err error) string {
	var unreached *url.Error
	var mismatch *oidc.IssuerMismatchError
	if errors.As(err, &mismatch) {
		if mismatch.Discovered == "" {
			return "there are no OpenID Connect settings at this address"
		}
		return fmt.Sprintf("the provider calls itself %s, and that must be the same", firstPart(mismatch.Discovered, 200))
	}
	if errors.As(err, &unreached) || errors.Is(err, context.DeadlineExceeded) {
		return networkProblem(err)
	}
	for inner := err; inner != nil; inner = errors.Unwrap(inner) {
		if status := answeredStatus.FindStringSubmatch(inner.Error()); status != nil {
			return "it answered with status " + status[1]
		}
	}
	return "there are no OpenID Connect settings at this address"
}

func networkProblem(err error) string {
	var timeout net.Error
	var lookup *net.DNSError
	var dial *net.OpError
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &timeout) && timeout.Timeout():
		return "it did not answer in time"
	case errors.As(err, &lookup):
		return "there is no server with this name"
	case errors.As(err, &dial) && dial.Op == "dial":
		return "nothing answers there"
	}
	return "it could not be reached"
}

func firstPart(text string, most int) string {
	if letters := []rune(text); len(letters) > most {
		return string(letters[:most])
	}
	return text
}
