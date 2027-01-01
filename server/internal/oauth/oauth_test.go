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
	if err := CreateState(database, "s1", "ver", "nonce", "http://localhost/cb", Identity{ProviderID: "p", Issuer: "https://id.example.com"}, "", ""); err != nil {
		t.Fatal(err)
	}
	first, err := ConsumeState(database, "s1")
	if err != nil || first == nil {
		t.Fatalf("first consume: %v %#v", err, first)
	}
	if first.CodeVerifier != "ver" || first.Nonce != "nonce" || first.ProviderID != "p" || first.Issuer != "https://id.example.com" {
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
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash)
		VALUES (?, 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hash')`, id, familyID)
	if err := Connect(database, id, Identity{EnvironmentID, "https://id.example.com", "sub-1"}, 0); err != nil {
		t.Fatal(err)
	}

	member, created, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-1"}, NormalizedUser{ID: "sub-1", Username: "alex"}, false)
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

	_, _, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-9"}, NormalizedUser{ID: "sub-9", Username: "Alex"}, true)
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

	member, created, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-2"}, NormalizedUser{ID: "sub-2", Username: "alex"}, false)
	if !errors.Is(err, ErrPasswordFirst) || created || member != nil {
		t.Fatalf("got %+v created=%v err=%v", member, created, err)
	}
	// Not even when anyone may join.
	if _, created, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-2"}, NormalizedUser{ID: "sub-2", Username: "ALEX"}, true); !errors.Is(err, ErrPasswordFirst) || created {
		t.Fatalf("with automatic accounts: created=%v err=%v", created, err)
	}
	var linked int
	if err := database.QueryRow(`SELECT COUNT(*) FROM oauth_connections`).Scan(&linked); err != nil || linked != 0 {
		t.Fatalf("%d connections (%v)", linked, err)
	}
}

func TestResolveSkipsKioskUsername(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username)
		VALUES (?, 'Kitchen', 'kiosk', '#89b4fa', ?, 'alex')`, uuid.New().String(), familyID)

	_, _, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-3"}, NormalizedUser{ID: "sub-3", Username: "alex"}, false)
	if !errors.Is(err, ErrNoAccount) {
		t.Fatalf("want no account (kiosk ignored), got %v", err)
	}
}

func TestResolveAutoRegister(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)

	member, created, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-4"}, NormalizedUser{ID: "sub-4", Username: "alex", DisplayName: "Alex"}, true)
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
	_, _, err := ResolveUser(database, Identity{EnvironmentID, "https://id.example.com", "sub-5"}, NormalizedUser{ID: "sub-5", Username: "alex"}, false)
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

func TestOnlyAConnectionThatStillWorksIsInTheWay(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	if _, err := database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES ('alex', 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hash');
		INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url) VALUES
			('home', 'home', 'Home', 'generic_oidc', 'c', 's', 'https://new.example.com/'), ('work', 'work', 'Work', 'generic_oidc', 'c', 's', 'https://work.example.com');
		INSERT INTO oauth_connections (id, member_id, provider_id, issuer, subject) VALUES ('c', 'alex', 'home', 'https://old.example.com', '1')`, familyID); err != nil {
		t.Fatal(err)
	}
	elsewhere := Identity{"home", "https://new.example.com", "1"}
	if member, _, err := ResolveUser(database, elsewhere, NormalizedUser{ID: "1", Username: "robin"}, false); !errors.Is(err, ErrNoAccount) {
		t.Fatalf("number 1 of another issuer got in as %+v (%v)", member, err)
	}
	// Alex moves along with the password, now that the old one is gone, and adds another
	// provider in the same way.
	begin := func(identity Identity) string {
		t.Helper()
		var link *LinkRequiredError
		if _, _, err := ResolveUser(database, identity, NormalizedUser{ID: identity.Subject, Username: "alex"}, false); !errors.As(err, &link) {
			t.Fatalf("want link required, got %v", err)
		}
		token, err := CreatePending(database, link, identity)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	for _, identity := range []Identity{elsewhere, {"work", "https://work.example.com", "9"}} {
		if err := FinishPending(database, begin(identity)); err != nil {
			t.Fatal(err)
		}
		if member, _, err := ResolveUser(database, identity, NormalizedUser{ID: identity.Subject, Username: "alex"}, false); err != nil || member.ID != "alex" {
			t.Fatalf("after connecting: %+v, %v", member, err)
		}
	}
	// Someone else at the same provider is refused.
	if _, _, err := ResolveUser(database, Identity{"home", "https://new.example.com", "2"}, NormalizedUser{ID: "2", Username: "alex"}, false); !errors.Is(err, ErrOtherIdentity) {
		t.Fatalf("want another identity, got %v", err)
	}
}

func TestAPendingConnectionEndsWithItsProvider(t *testing.T) {
	for what, change := range map[string]string{
		"removed":                 `DELETE FROM oauth_providers WHERE id = 'home'`,
		"turned off":              `UPDATE oauth_providers SET enabled = 0 WHERE id = 'home'`,
		"moved":                   `UPDATE oauth_providers SET issuer_url = 'https://new.example.com' WHERE id = 'home'`,
		"connected meanwhile":     `INSERT INTO oauth_connections (id, member_id, provider_id, issuer, subject) VALUES ('c', 'alex', 'home', 'https://home.example.com', '2')`,
		"another is connected":    `INSERT INTO oauth_connections (id, member_id, provider_id, issuer, subject) VALUES ('c', 'alex', 'work', 'https://work.example.com', '1')`,
		"another name or a slash": `UPDATE oauth_providers SET display_name = 'X', issuer_url = ' https://home.example.com/' WHERE id = 'home'`,
	} {
		database := testDB(t)
		if _, err := database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES ('alex', 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hash');
			INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url) VALUES
				('home', 'home', 'Home', 'generic_oidc', 'c', 's', 'https://home.example.com'), ('work', 'work', 'Work', 'generic_oidc', 'c', 's', 'https://work.example.com')`, seedFamily(t, database)); err != nil {
			t.Fatal(err)
		}
		token, err := CreatePending(database, &LinkRequiredError{MemberID: "alex"}, Identity{"home", "https://home.example.com", "1"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(change); err != nil {
			t.Fatal(err)
		}
		var want error
		if what != "another is connected" && what != "another name or a slash" {
			want = ErrPendingGone
		}
		if _, err := FindPending(database, token); !errors.Is(err, want) {
			t.Errorf("%s: found with %v", what, err)
		}
		if err := FinishPending(database, token); !errors.Is(err, want) {
			t.Errorf("%s: finished with %v", what, err)
		}
	}
}
