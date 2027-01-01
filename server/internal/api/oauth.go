package api

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

type OAuthHandler struct {
	db       *db.DB
	cfg      *config.Config
	vikunja  *service.VikunjaService
	registry *oauth.Registry
	logins   *signInLimiter
}

func NewOAuthHandler(database *db.DB, cfg *config.Config, vikunja *service.VikunjaService, registry *oauth.Registry) *OAuthHandler {
	return &OAuthHandler{db: database, cfg: cfg, vikunja: vikunja, registry: registry, logins: newSignInLimiter(cfg, database)}
}

func publicOrigin(r *http.Request) string {
	proto := r.Header.Get("X-Forwarded-Proto")
	if proto == "" {
		if r.TLS != nil {
			proto = "https"
		} else {
			proto = "http"
		}
	}
	host := r.Header.Get("X-Forwarded-Host")
	if host == "" {
		host = r.Host
	}
	return proto + "://" + host
}

func (h *OAuthHandler) Providers(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"providers":       h.registry.PublicList(),
		"allowLocalLogin": h.registry.AllowLocalLogin(),
	})
}

func (h *OAuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	if address, ok := h.begin(w, r, r.URL.Query().Get("provider"), "", ""); ok {
		http.Redirect(w, r, address, http.StatusFound)
	}
}

// Connect adds this way to sign in to the account that is open, and answers with the
// address to go to. The callback finishes it only in the same session.
func (h *OAuthHandler) Connect(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Provider        string `json:"provider"`
		CurrentPassword string `json:"currentPassword"`
	}
	if readJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	user := auth.UserFromContext(r.Context())
	if !confirmsThemselves(w, r, h.db, h.logins, req.CurrentPassword) {
		return
	}
	if address, ok := h.begin(w, r, req.Provider, user.MemberID, user.SessionID); ok {
		writeJSON(w, http.StatusOK, map[string]string{"url": address})
	}
}

// begin returns the address of the provider, or answers the request itself.
func (h *OAuthHandler) begin(w http.ResponseWriter, r *http.Request, providerName, memberID, sessionID string) (string, bool) {
	if !h.registry.Enabled() {
		writeError(w, http.StatusBadRequest, "No OAuth providers are configured")
		return "", false
	}
	if providerName == "" {
		writeError(w, http.StatusBadRequest, "Provider parameter is required")
		return "", false
	}
	provider := h.registry.Get(providerName)
	if provider == nil {
		writeError(w, http.StatusBadRequest, "OAuth provider '"+providerName+"' is not configured")
		return "", false
	}

	verifier, challenge, err := oauth.GeneratePKCE()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sign-in")
		return "", false
	}
	state, err := oauth.RandomHex(32)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sign-in")
		return "", false
	}
	nonce, err := oauth.RandomHex(32)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sign-in")
		return "", false
	}

	callbackURL := publicOrigin(r) + "/api/auth/oauth/callback"
	oauth.CleanExpiredStates(h.db)
	if err := oauth.CreateState(h.db, state, verifier, nonce, callbackURL, provider.Identity(""), memberID, sessionID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sign-in")
		return "", false
	}

	authURL, err := provider.AuthorizationURL(r.Context(), state, challenge, nonce, callbackURL)
	if err != nil {
		logs.Warnf("OAuth authorization URL: %v", err)
		writeError(w, http.StatusBadGateway, "Sign-in service is currently unavailable. Please try again later.")
		return "", false
	}
	setStateCookie(w, r, state, 600)
	return authURL, true
}

const stateCookie = "oauth_state"

// setStateCookie ties a sign-in to the browser that began it, so nobody can be
// sent a link that signs them in to someone else's account.
func setStateCookie(w http.ResponseWriter, r *http.Request, state string, seconds int) {
	http.SetCookie(w, &http.Cookie{
		Name: stateCookie, Value: state, Path: "/api/auth/oauth", MaxAge: seconds,
		HttpOnly: true, Secure: auth.IsHTTPS(r), SameSite: http.SameSiteLaxMode,
	})
}

func (h *OAuthHandler) Callback(w http.ResponseWriter, r *http.Request) {
	origin := publicOrigin(r)
	completeURL := origin + "/auth/oauth/complete"
	redirectError := func(msg string) {
		http.Redirect(w, r, completeURL+"?error="+url.QueryEscape(msg), http.StatusFound)
	}

	oauthError := r.URL.Query().Get("error")
	if oauthError != "" {
		msg := r.URL.Query().Get("error_description")
		if msg == "" {
			msg = oauthError
		}
		switch oauthError {
		case "access_denied":
			msg = "Sign-in was cancelled."
		case "unauthorized_client":
			msg = "Sign-in service configuration error. Please contact your administrator."
		case "server_error", "temporarily_unavailable":
			msg = "Sign-in service is temporarily unavailable. Please try again later."
		}
		logs.Warnf("OAuth callback error: %s - %s", oauthError, msg)
		redirectError(msg)
		return
	}

	code := r.URL.Query().Get("code")
	state := r.URL.Query().Get("state")
	if code == "" || state == "" {
		redirectError("Missing authorization code or state parameter")
		return
	}

	if began, err := r.Cookie(stateCookie); err != nil || subtle.ConstantTimeCompare([]byte(began.Value), []byte(state)) != 1 {
		redirectError("This sign-in was started in another browser. Please try again.")
		return
	}
	setStateCookie(w, r, "", -1)
	stored, err := oauth.ConsumeState(h.db, state)
	if err != nil || stored == nil {
		redirectError("Invalid or expired login session. Please try again.")
		return
	}

	// Only the provider where it was begun can finish it, and only at the same address.
	provider := h.registry.ByID(stored.ProviderID)
	if provider == nil || provider.Identity("").Issuer != stored.Issuer {
		redirectError("This way to sign in was changed or removed. Please try again.")
		return
	}
	if issuer := r.URL.Query().Get("iss"); issuer != "" && oauth.SameIssuer(issuer) != stored.Issuer {
		redirectError("The answer came from another sign-in service. Please try again.")
		return
	}

	redirectURI := stored.RedirectURI
	if redirectURI == "" {
		redirectURI = origin + "/api/auth/oauth/callback"
	}

	// Read before asking the provider, which takes a while.
	var accessChanges int64
	if stored.MemberID != "" {
		accessChanges, _ = auth.AccessChanges(h.db, stored.MemberID)
	}
	normalized, err := provider.Exchange(r.Context(), code, stored.CodeVerifier, stored.Nonce, redirectURI)
	if err != nil {
		raw := err.Error()
		logs.Warnf("OAuth callback failed: %s", raw)
		userMessage := "Authentication failed. Please try again or contact your administrator."
		switch {
		case strings.Contains(raw, "Token exchange failed"):
			userMessage = "Unable to complete sign-in. The sign-in service may be experiencing issues. Please try again."
		case strings.Contains(raw, "ID token validation failed"):
			userMessage = "Sign-in verification failed. Please try again or contact your administrator."
		case strings.Contains(raw, "SSO provider unavailable"):
			userMessage = "Sign-in service is currently unavailable. Please try again later."
		}
		redirectError(userMessage)
		return
	}

	identity := provider.Identity(normalized.ID)
	if auth.NeedsSetup(h.db) {
		redirectError("Complete household setup before using SSO.")
		return
	}

	if stored.MemberID != "" {
		done := func(query url.Values) {
			http.Redirect(w, r, origin+"/settings/account?"+query.Encode(), http.StatusFound)
		}
		user := h.signedIn(r)
		if user == nil || user.MemberID != stored.MemberID || user.SessionID != stored.SessionID {
			done(url.Values{"error": {"You were signed out in the meantime. Sign in and connect it again."}})
			return
		}
		switch err := oauth.Connect(h.db, stored.MemberID, identity, accessChanges); {
		case errors.Is(err, oauth.ErrSomeoneElses):
			done(url.Values{"error": {"That sign-in already belongs to someone else in Horizon."}})
		case err != nil:
			logs.Warnf("connect single sign-on: %v", err)
			done(url.Values{"error": {"Could not connect it. Try again."}})
		default:
			logs.Infof("%s connected %s to their account", user.Name, provider.DisplayName())
			done(url.Values{"connected": {provider.DisplayName()}})
		}
		return
	}

	member, created, err := oauth.ResolveUser(h.db, identity, normalized, provider.AutoRegister())
	if err != nil {
		var linkErr *oauth.LinkRequiredError
		if errors.As(err, &linkErr) {
			token, err := oauth.CreatePending(h.db, linkErr, identity)
			if err != nil {
				logs.Errorf("keep a single sign-on connection: %v", err)
				redirectError("Authentication failed. Please try again or contact your administrator.")
				return
			}
			// The address says nothing about it: only this browser can go on.
			setPendingCookie(w, r, token, 600)
			http.Redirect(w, r, origin+"/auth/oauth/connect", http.StatusFound)
			return
		}
		raw := err.Error()
		logs.Warnf("OAuth resolve failed: %s", raw)
		switch {
		case errors.Is(err, oauth.ErrNoAccount):
			redirectError("No account found for this identity. Please contact your administrator to create an account.")
		case errors.Is(err, oauth.ErrNeedsSetup):
			redirectError("Complete household setup before using SSO.")
		case errors.Is(err, oauth.ErrDisabled), errors.Is(err, oauth.ErrPasswordFirst), errors.Is(err, oauth.ErrUsernameTaken), errors.Is(err, oauth.ErrOtherIdentity):
			redirectError(raw)
		default:
			redirectError("Authentication failed. Please try again or contact your administrator.")
		}
		return
	}

	if created {
		ensureTaskList(r.Context(), h.db, h.vikunja, member.ID, member.Name, member.Role)
	}

	if err := h.issueSession(w, r, member.ID, member.Username, provider.DisplayName()); err != nil {
		redirectError("Authentication failed. Please try again or contact your administrator.")
		return
	}
	http.Redirect(w, r, completeURL, http.StatusFound)
}

const pendingCookie = "oauth_connect"

// setPendingCookie holds what finishes a connection. No page can read it, and no other
// site can make the browser send it.
func setPendingCookie(w http.ResponseWriter, r *http.Request, token string, seconds int) {
	http.SetCookie(w, &http.Cookie{
		Name: pendingCookie, Value: token, Path: "/api/auth/oauth", MaxAge: seconds,
		HttpOnly: true, Secure: auth.IsHTTPS(r), SameSite: http.SameSiteStrictMode,
	})
}

// pending finds the connection that this browser can finish, or answers the request itself.
func (h *OAuthHandler) pending(w http.ResponseWriter, r *http.Request) (link *oauth.PendingLink, provider *oauth.Provider, token string) {
	w.Header().Set("Cache-Control", "no-store")
	if cookie, err := r.Cookie(pendingCookie); err == nil {
		token = cookie.Value
	}
	link, err := oauth.FindPending(h.db, token)
	if err == nil {
		if provider = h.registry.ByID(link.Identity.ProviderID); provider == nil || provider.Identity("").Issuer != link.Identity.Issuer {
			err = oauth.ErrPendingGone // An admin turned it off or changed where it leads.
		}
	}
	if err != nil {
		h.pendingFailed(w, r, err)
		return nil, nil, ""
	}
	return link, provider, token
}

func (h *OAuthHandler) pendingFailed(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, oauth.ErrPendingGone) {
		setPendingCookie(w, r, "", -1)
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	logs.Errorf("connect single sign-on: %v", err)
	writeError(w, http.StatusInternalServerError, "could not connect it. Try again")
}

// Pending says which account this browser is about to connect.
func (h *OAuthHandler) Pending(w http.ResponseWriter, r *http.Request) {
	if link, provider, _ := h.pending(w, r); link != nil {
		writeJSON(w, http.StatusOK, map[string]string{"username": link.Username, "provider": provider.DisplayName()})
	}
}

// CancelLink forgets the connection of this browser.
func (h *OAuthHandler) CancelLink(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(pendingCookie); err == nil {
		if err := oauth.CancelPending(h.db, cookie.Value); err != nil {
			h.pendingFailed(w, r, err)
			return
		}
	}
	setPendingCookie(w, r, "", -1)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// Link connects the account of this browser's sign-in, once its password is right. A
// wrong one counts as at the sign-in page, so this is no second way to guess.
func (h *OAuthHandler) Link(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Password string `json:"password"`
	}
	if err := readSmallJSON(r, &req); err != nil || req.Password == "" {
		writeError(w, http.StatusBadRequest, "a password is required")
		return
	}
	member, provider, token := h.pending(w, r)
	if member == nil {
		return
	}
	if tooBusy(w) {
		return
	}
	account := strings.ToLower(member.Username)
	if !h.logins.take(r, account) {
		writeTooManyTries(w)
		return
	}
	right, err := auth.CheckPassword(member.PasswordHash, req.Password)
	if err != nil {
		writeBusy(w)
		return
	}
	if !right {
		logs.Warnf("connecting single sign-on failed from %s: wrong password", clientIP(r, h.cfg.TrustedProxies))
		writeError(w, http.StatusUnauthorized, "Incorrect password")
		return
	}
	h.logins.reset(r, account)

	if err := oauth.FinishPending(h.db, token); err != nil {
		h.pendingFailed(w, r, err)
		return
	}
	setPendingCookie(w, r, "", -1)
	logs.Infof("%s connected %s", member.Username, provider.DisplayName())
	if err := h.issueSession(w, r, member.MemberID, member.Username, provider.DisplayName()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// signedIn is who the browser is signed in as, on addresses that also work without.
func (h *OAuthHandler) signedIn(r *http.Request) *auth.UserInfo {
	cookie, err := r.Cookie("session")
	if err != nil {
		return nil
	}
	user, err := auth.ValidateSession(h.db, h.cfg.SessionSecret, cookie.Value)
	if err != nil {
		return nil
	}
	return user
}

func (h *OAuthHandler) issueSession(w http.ResponseWriter, r *http.Request, memberID, username, provider string) error {
	token, err := auth.CreateSession(h.db, h.cfg.SessionSecret, memberID, "user")
	if err != nil {
		return err
	}
	auth.SetSessionCookie(w, r, token, "")
	logs.Infof("%s signed in with %s from %s", username, provider, clientIP(r, h.cfg.TrustedProxies))
	return nil
}
