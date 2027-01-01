package oauth

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

func testDB(t *testing.T) *db.DB {
	t.Helper()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	return database
}

func TestPKCEChallengeS256(t *testing.T) {
	verifier, challenge, err := GeneratePKCE()
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(verifier))
	want := base64.RawURLEncoding.EncodeToString(sum[:])
	if challenge != want {
		t.Fatalf("challenge = %s, want %s", challenge, want)
	}
}

func TestSanitizeUsername(t *testing.T) {
	got := SanitizeUsername("Alex Rivera!")
	if got != "Alex_Rivera" {
		t.Fatalf("got %q", got)
	}
	if SanitizeUsername("ab") != "ab_" {
		t.Fatalf("short username: %q", SanitizeUsername("ab"))
	}
}

func TestConsumeStateOnce(t *testing.T) {
	database := testDB(t)
	if err := CreateState(database, "s1", "ver", "nonce", "http://localhost/cb", "authentik", "", ""); err != nil {
		t.Fatal(err)
	}
	first, err := ConsumeState(database, "s1")
	if err != nil || first == nil {
		t.Fatalf("first consume: %v %#v", err, first)
	}
	if first.CodeVerifier != "ver" || first.Nonce != "nonce" || first.ProviderName != "authentik" {
		t.Fatalf("stored %+v", first)
	}
	second, err := ConsumeState(database, "s1")
	if err != nil {
		t.Fatal(err)
	}
	if second != nil {
		t.Fatal("state should be single-use")
	}
}

func TestResolveLinkedOAuthID(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	id := uuid.New().String()
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash, oauth_provider, oauth_issuer, oauth_provider_id)
		VALUES (?, 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hash', 'authentik', 'https://id.example.com', 'sub-1')`, id, familyID)

	member, created, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-1"}, NormalizedUser{ID: "sub-1", Username: "alex"}, false, everything)
	if err != nil || created || member == nil || member.ID != id {
		t.Fatalf("got member=%v created=%v err=%v", member, created, err)
	}
}

func TestResolveUsernameWithPasswordRequiresLink(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	id := uuid.New().String()
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash)
		VALUES (?, 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hashed')`, id, familyID)

	_, _, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-9"}, NormalizedUser{ID: "sub-9", Username: "Alex"}, true, everything)
	var linkErr *LinkRequiredError
	if !errors.As(err, &linkErr) || linkErr.MemberID != id {
		t.Fatalf("want link required, got %v", err)
	}
}

func TestResolveUsernameNeverLinksWithoutPassword(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	id := uuid.New().String()
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash)
		VALUES (?, 'Alex', 'parent', '#89b4fa', ?, 'alex', '')`, id, familyID)

	member, created, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-2"}, NormalizedUser{ID: "sub-2", Username: "alex"}, false, everything)
	if !errors.Is(err, ErrPasswordFirst) || created || member != nil {
		t.Fatalf("got %+v created=%v err=%v", member, created, err)
	}
	// Not even when anyone may join.
	if _, created, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-2"}, NormalizedUser{ID: "sub-2", Username: "ALEX"}, true, everything); !errors.Is(err, ErrPasswordFirst) || created {
		t.Fatalf("with automatic accounts: created=%v err=%v", created, err)
	}
	var linked string
	if err := database.QueryRow(`SELECT COALESCE(oauth_provider, '') || COALESCE(oauth_provider_id, '') FROM family_members WHERE id = ?`, id).Scan(&linked); err != nil || linked != "" {
		t.Fatalf("linked to %q (%v)", linked, err)
	}
}

func TestResolveSkipsKioskUsername(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username)
		VALUES (?, 'Kitchen', 'kiosk', '#89b4fa', ?, 'alex')`, uuid.New().String(), familyID)

	_, _, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-3"}, NormalizedUser{ID: "sub-3", Username: "alex"}, false, everything)
	if !errors.Is(err, ErrNoAccount) {
		t.Fatalf("want no account (kiosk ignored), got %v", err)
	}
}

func TestResolveAutoRegister(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)

	member, created, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-4"}, NormalizedUser{ID: "sub-4", Username: "alex", DisplayName: "Alex"}, true, everything)
	if err != nil || !created || member == nil {
		t.Fatalf("got %+v created=%v err=%v", member, created, err)
	}
	if member.Role != "parent" || member.FamilyID != familyID || member.Username != "alex" {
		t.Fatalf("created %+v", member)
	}
}

func TestResolveAutoRegisterDisabled(t *testing.T) {
	database := testDB(t)
	seedFamily(t, database)
	_, _, err := ResolveUser(database, Identity{"authentik", "https://id.example.com", "sub-5"}, NormalizedUser{ID: "sub-5", Username: "alex"}, false, everything)
	if !errors.Is(err, ErrNoAccount) {
		t.Fatalf("got %v", err)
	}
}

func TestNeedsSetupUnchangedByOAuthTables(t *testing.T) {
	database := testDB(t)
	if !auth.NeedsSetup(database) {
		t.Fatal("empty household should need setup")
	}
	seedFamily(t, database)
	if !auth.NeedsSetup(database) {
		t.Fatal("family row without people should still need setup")
	}
}

func TestNormalizeAuthentikFallback(t *testing.T) {
	user, err := NormalizeUser("authentik", map[string]any{"sub": "abc123456"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if user.Username != "authentik_abc12345" {
		t.Fatalf("username %q", user.Username)
	}
}

func seedFamily(t *testing.T, database *db.DB) string {
	t.Helper()
	id := uuid.New().String()
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES (?, 'Test')`, id); err != nil {
		t.Fatal(err)
	}
	return id
}

func everything(string) bool { return true }

func TestOnlyAConnectionThatStillWorksIsInTheWay(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash, oauth_provider, oauth_issuer, oauth_provider_id)
		VALUES ('alex', 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hash', 'home', 'https://old.example.com', '1')`, familyID)
	registry := NewRegistry(database, nil)
	elsewhere := Identity{"home", "https://new.example.com", "1"}
	if member, _, err := ResolveUser(database, elsewhere, NormalizedUser{ID: "1", Username: "robin"}, false, registry.Configured); !errors.Is(err, ErrNoAccount) {
		t.Fatalf("number 1 of another issuer got in as %+v (%v)", member, err)
	}
	// Alex moves along with the password, now that the old one is gone.
	var link *LinkRequiredError
	if _, _, err := ResolveUser(database, elsewhere, NormalizedUser{ID: "1", Username: "alex"}, false, registry.Configured); !errors.As(err, &link) {
		t.Fatalf("want link required, got %v", err)
	}
	token, err := CreatePending(database, link, elsewhere)
	if err != nil {
		t.Fatal(err)
	}
	if err := FinishPending(database, token); err != nil {
		t.Fatal(err)
	}
	if member, _, err := ResolveUser(database, elsewhere, NormalizedUser{ID: "1", Username: "alex"}, false, registry.Configured); err != nil || member.ID != "alex" {
		t.Fatalf("after connecting again: %+v, %v", member, err)
	}
	// Not while it exists, even turned off, and neither at the same provider nor at another.
	database.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, enabled, created_at, updated_at)
		VALUES ('p', 'home', 'Home', 'generic_oidc', 'c', 's', 'https://new.example.com/', '', 0, '', '')`)
	for _, other := range []Identity{{"work", "https://work.example.com", "9"}, {"home", "https://new.example.com", "2"}} {
		if _, _, err := ResolveUser(database, other, NormalizedUser{ID: other.Subject, Username: "alex"}, false, registry.Configured); !errors.Is(err, ErrOtherIdentity) {
			t.Fatalf("%+v: want another identity, got %v", other, err)
		}
	}
}
