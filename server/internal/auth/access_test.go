package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/sandershome/server/internal/db"
)

const secret = "test-secret"

func home(t *testing.T) *db.DB {
	t.Helper()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES
			('mom', 'Mom', 'admin', '#fff', 'fam', 'Mom'), ('sam', 'Sam', 'kid', '#fff', 'fam', 'sam'), ('wall', 'Wall', 'kiosk', '#fff', 'fam', '');
		INSERT INTO permission_overrides (member_id, permission, allowed) VALUES ('sam', 'cameras.view', 1), ('sam', 'notes.edit', 0)`); err != nil {
		t.Fatal(err)
	}
	return database
}

func session(t *testing.T, database *db.DB, member, kind string) string {
	t.Helper()
	token, err := CreateSession(database, secret, member, kind)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func TestOnlyAValidSessionGetsIn(t *testing.T) {
	database := home(t)
	var seen *UserInfo
	page := AuthMiddleware(database, secret)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen = UserFromContext(r.Context()) }))
	visit := func(token string) int {
		seen = nil
		r := httptest.NewRequest("GET", "/", nil)
		if token != "" {
			r.AddCookie(&http.Cookie{Name: "session", Value: token})
		}
		w := httptest.NewRecorder()
		page.ServeHTTP(w, r)
		return w.Code
	}
	token := session(t, database, "sam", "user")
	if visit(token) != 200 || seen == nil || seen.Name != "Sam" || seen.FamilyID != "fam" {
		t.Fatalf("own session: %+v", seen)
	}
	parts := strings.Split(token, ":")
	for what, bad := range map[string]string{
		"no cookie":          "",
		"nonsense":           "a:b",
		"someone else":       "mom:" + parts[1] + ":" + parts[2],
		"signed elsewhere":   GenerateToken("other", "sam"),
		"signed, not stored": GenerateToken(secret, "sam"),
	} {
		if code := visit(bad); code != 401 || seen != nil {
			t.Errorf("%s: %d", what, code)
		}
	}
	database.Exec(`UPDATE sessions SET expires_at = ?`, time.Now().Add(-time.Minute))
	if visit(token) != 401 {
		t.Error("an expired session got in")
	}
	var left int
	if database.QueryRow(`SELECT COUNT(*) FROM sessions`).Scan(&left); left != 0 {
		t.Error("the expired session was kept")
	}
}

func TestASessionIsRenewedWhileItIsUsed(t *testing.T) {
	database := home(t)
	token := session(t, database, "sam", "user")
	page := AuthMiddleware(database, secret)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	visit := func() []*http.Cookie {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("X-Forwarded-Proto", "https")
		r.AddCookie(&http.Cookie{Name: "session", Value: token})
		w := httptest.NewRecorder()
		page.ServeHTTP(w, r)
		return w.Result().Cookies()
	}
	if len(visit()) != 0 {
		t.Fatal("a new session was renewed at once")
	}
	database.Exec(`UPDATE sessions SET expires_at = ?`, time.Now().Add(3*24*time.Hour))
	cookies := visit()
	if len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].SameSite != http.SameSiteLaxMode {
		t.Fatalf("cookies: %+v", cookies)
	}
	var expires time.Time
	database.QueryRow(`SELECT expires_at FROM sessions`).Scan(&expires)
	if time.Until(expires) < 29*24*time.Hour {
		t.Fatalf("expires %s", expires)
	}
}

func TestPermissionsFollowTheRoleAndItsExceptions(t *testing.T) {
	database := home(t)
	may := func(member, permission string) int {
		user, err := ValidateSession(database, secret, session(t, database, member, "user"))
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		RequirePermission(permission)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})).
			ServeHTTP(w, httptest.NewRequest("GET", "/", nil).WithContext(WithUser(t.Context(), user)))
		return w.Code
	}
	for _, c := range []struct {
		member, permission string
		want               int
	}{
		{"mom", "settings.edit", 200}, {"sam", "settings.edit", 403}, {"sam", "chores.complete", 200},
		{"sam", "cameras.view", 200}, {"sam", "notes.edit", 403}, {"mom", "no.such", 403}, {"wall", "settings.edit", 403},
	} {
		if got := may(c.member, c.permission); got != c.want {
			t.Errorf("%s %s: %d, want %d", c.member, c.permission, got, c.want)
		}
	}
	all := ResolvePermissions("kid", map[string]bool{"cameras.view": true})
	if !all["cameras.view"] || !all["chores.view"] || all["settings.edit"] || HasPermission(nil, "chores.view") || HasPermission(&UserInfo{Role: "ghost"}, "chores.view") {
		t.Errorf("resolved: %v", all)
	}
	if !MemberMay(database, "sam", "kid", "cameras.view") || MemberMay(database, "sam", "kid", "notes.edit") {
		t.Error("exceptions were not read")
	}
}

func TestOnlyAdminsPassTheAdminCheck(t *testing.T) {
	for role, want := range map[string]int{"admin": 200, "parent": 403, "kid": 403, "kiosk": 403, "": 403} {
		w := httptest.NewRecorder()
		ctx := t.Context()
		if role != "" {
			ctx = WithUser(ctx, &UserInfo{Role: role, Overrides: map[string]bool{"settings.edit": true}})
		}
		RequireAdmin(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})).ServeHTTP(w, httptest.NewRequest("GET", "/", nil).WithContext(ctx))
		if w.Code != want {
			t.Errorf("%q: %d", role, w.Code)
		}
	}
}

func TestSigningOut(t *testing.T) {
	database := home(t)
	phone, tablet := session(t, database, "sam", "user"), session(t, database, "sam", "user")
	mom := session(t, database, "mom", "user")
	open := func(token string) bool { _, err := ValidateSession(database, secret, token); return err == nil }
	kept, _ := ValidateSession(database, secret, phone)
	tx, err := database.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteOtherMemberSessions(tx, "sam", kept.SessionID); err != nil {
		t.Fatal(err)
	}
	tx.Commit()
	if !open(phone) || open(tablet) || !open(mom) || !SessionActive(database, kept.SessionID) {
		t.Fatal("only the other device should be signed out")
	}
	DeleteSession(database, TokenHash(phone))
	if open(phone) || SessionActive(database, kept.SessionID) {
		t.Fatal("still signed in")
	}
	DeleteSessionsForMember(database, "mom")
	if open(mom) {
		t.Fatal("mom is still signed in")
	}
}

func TestPasswordsAndSecrets(t *testing.T) {
	hash, err := HashPassword("correct horse")
	right := func(hash, password string) bool {
		ok, err := CheckPassword(hash, password)
		return ok && err == nil
	}
	if err != nil || !right(hash, "correct horse") || right(hash, "Correct horse") || right("", "") {
		t.Fatal("password check", err)
	}
	a, _ := RandomToken(16)
	b, _ := RandomToken(16)
	if len(a) != 32 || a == b || !CheckSecret(HashSecret(a), a) || CheckSecret(HashSecret(a), b) || CheckSecret("", "") {
		t.Fatal("secret check")
	}
	if CheckNewPassword("short", "parent") == nil || CheckNewPassword("long enough", "parent") != nil || CheckNewPassword("1234", "kid") != nil {
		t.Fatal("password length")
	}
	database := home(t)
	if id, _, role, err := FindMemberByUsername(database, "MOM"); err != nil || id != "mom" || role != "admin" {
		t.Fatal(id, role, err)
	}
	if _, _, _, err := FindMemberByUsername(database, ""); err == nil {
		t.Fatal("an empty name found the wall screen")
	}
}

func TestLinkingTokens(t *testing.T) {
	token, err := SignOAuthLink(secret, OAuthLinkClaims{ProviderName: "home", TargetMemberID: "sam"})
	if err != nil {
		t.Fatal(err)
	}
	if claims, err := VerifyOAuthLink(secret, token); err != nil || claims.TargetMemberID != "sam" {
		t.Fatal(claims, err)
	}
	expired, _ := SignOAuthLink(secret, OAuthLinkClaims{TargetMemberID: "sam", Exp: time.Now().Add(-time.Minute).Unix()})
	payload, signature, _ := strings.Cut(token, ".")
	for what, bad := range map[string]string{"expired": expired, "changed": "x" + payload + "." + signature, "half": payload, "unsigned": payload + ".", "junk": "%.%"} {
		if _, err := VerifyOAuthLink(secret, bad); err == nil {
			t.Errorf("%s token was accepted", what)
		}
	}
	if _, err := VerifyOAuthLink("other", token); err == nil {
		t.Error("a token signed elsewhere was accepted")
	}
}
