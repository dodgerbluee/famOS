package db

import (
	"path/filepath"
	"testing"
)

// before12 is the database as the version before this one left it: single sign-on is in
// columns of the accounts.
func before12(t *testing.T, path string) *DB {
	t.Helper()
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`DROP TABLE oauth_connections;
		DROP TABLE oauth_pending_links;
		ALTER TABLE family_members ADD COLUMN oauth_provider TEXT DEFAULT '';
		ALTER TABLE family_members ADD COLUMN oauth_provider_id TEXT DEFAULT '';
		ALTER TABLE family_members ADD COLUMN oauth_issuer TEXT NOT NULL DEFAULT '';
		CREATE UNIQUE INDEX idx_family_members_oauth_identity ON family_members (oauth_provider, oauth_issuer, oauth_provider_id) WHERE oauth_provider != '' AND oauth_provider_id != '';
		ALTER TABLE oauth_states DROP COLUMN provider_id;
		ALTER TABLE oauth_states DROP COLUMN issuer;
		ALTER TABLE oauth_states ADD COLUMN provider_name TEXT DEFAULT '';
		INSERT INTO oauth_states (id, state, code_verifier, nonce, provider_name) VALUES ('s', 's', 'v', 'n', 'home');
		INSERT INTO families (id, name) VALUES ('f', 'F');
		PRAGMA user_version = 11`); err != nil {
		t.Fatal(err)
	}
	return d
}

func connected(t *testing.T, d *DB) map[string]string {
	t.Helper()
	rows, err := d.Query(`SELECT COALESCE(provider_id, 'environment') || ' ' || issuer || ' ' || subject, member_id FROM oauth_connections WHERE connected_at IS NULL AND last_used_at IS NULL`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := map[string]string{}
	for rows.Next() {
		var connection, member string
		if err := rows.Scan(&connection, &member); err != nil {
			t.Fatal(err)
		}
		found[connection] = member
	}
	return found
}

func TestConnectionsMoveToTheirProviders(t *testing.T) {
	t.Setenv("OAUTH_PROVIDER", " Authentik ")
	t.Setenv("OAUTH_ISSUER_URL", "https://env.test/app/")
	d := before12(t, filepath.Join(t.TempDir(), "home.db"))
	defer d.Close()
	if _, err := d.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, enabled, created_at) VALUES
			('1', 'home', 'Home', 'generic_oidc', 'c', 's', 'https://home.test/', 1, '2026-01-01'),
			('2', 'paused', 'Paused', 'generic_oidc', 'c', 's', 'https://paused.test', 0, '2026-01-02'),
			('3', 'moved', 'Moved', 'generic_oidc', 'c', 's', 'https://new.test', 1, '2026-01-03'),
			('4', 'again', 'Added again', 'generic_oidc', 'c', 's', 'https://again.test', 1, '2026-01-04'),
			('5', 'second', 'Second client', 'generic_oidc', 'c2', 's', 'https://home.test', 1, '2026-01-05');
		INSERT INTO family_members (id, name, role, color, family_id, oauth_provider, oauth_issuer, oauth_provider_id, created_at) VALUES
			('mom', 'Mom', 'admin', '#fff', 'f', 'home', 'https://home.test', '7', '2026-02-02'),
			('dad', 'Dad', 'parent', '#fff', 'f', 'paused', 'https://paused.test', '7', '2026-02-01'),
			('old', 'Old', 'parent', '#fff', 'f', 'home', '', '8', '2026-02-01'),
			('far', 'Far', 'parent', '#fff', 'f', 'moved', 'https://before.test', '7', '2026-02-01'),
			('back', 'Back', 'parent', '#fff', 'f', 'removed', 'https://again.test', '7', '2026-02-01'),
			('env', 'Env', 'parent', '#fff', 'f', 'authentik', 'https://env.test/app', '7', '2026-02-01'),
			('env-old', 'Env old', 'parent', '#fff', 'f', 'authentik', '', '8', '2026-02-01'),
			('double', 'Double', 'parent', '#fff', 'f', 'gone', 'https://home.test', '7', '2026-01-01'),
			('gone', 'Gone', 'parent', '#fff', 'f', 'gone', 'https://gone.test', '7', '2026-02-01'),
			('unknown', 'Unknown', 'parent', '#fff', 'f', 'gone', '', '9', '2026-02-01'),
			('none', 'None', 'kid', '#fff', 'f', '', '', '', '2026-02-01')`); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"1 https://home.test 7": "mom", "1 https://home.test 8": "old",
		"2 https://paused.test 7":            "dad",
		"3 https://before.test 7":            "far", // its address may change back
		"4 https://again.test 7":             "back",
		"environment https://env.test/app 7": "env",
		"environment https://env.test/app 8": "env-old",
		"5 https://home.test 8":              "old",
		// Two accounts were this person there, and the older one signed in.
		"5 https://home.test 7": "double",
	}
	check := func(when string) {
		t.Helper()
		got := connected(t, d)
		for connection, member := range want {
			if got[connection] != member {
				t.Errorf("%s: %s is %q, want %s", when, connection, got[connection], member)
			}
		}
		if len(got) != len(want) {
			t.Errorf("%s: %d connections, want %d: %v", when, len(got), len(want), got)
		}
		var left int
		if err := d.QueryRow(`SELECT (SELECT COUNT(*) FROM pragma_table_info('family_members') WHERE name LIKE 'oauth%') + (SELECT COUNT(*) FROM oauth_states) + (SELECT COUNT(*) FROM family_members) - 11`).Scan(&left); err != nil || left != 0 {
			t.Errorf("%s: old columns, a sign-in under way or another number of people: %d %v", when, left, err)
		}
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	check("after the update")
	for _, version := range []string{"12", "11", "0"} {
		if _, err := d.Exec(`PRAGMA user_version = ` + version); err != nil {
			t.Fatal(err)
		}
		if err := d.Migrate(); err != nil {
			t.Fatal(err)
		}
		check("again from " + version)
	}

	// They go with the provider or the person.
	if _, err := d.Exec(`DELETE FROM oauth_providers WHERE id = '1'; DELETE FROM family_members WHERE id = 'dad'`); err != nil {
		t.Fatal(err)
	}
	if got := connected(t, d); len(got) != len(want)-3 {
		t.Fatalf("after removing one of each: %v", got)
	}
}

// The table of sign-ins that wait for a password had another shape before, or was not there.
func TestWaitingSignInsGetTheirNewShape(t *testing.T) {
	for what, before := range map[string]string{
		"no table": `SELECT 1`,
		"the older one": `CREATE TABLE oauth_pending_links (token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE, username TEXT NOT NULL,
				access_changes INTEGER NOT NULL, provider_name TEXT NOT NULL, issuer TEXT NOT NULL, oauth_id TEXT NOT NULL, replaces TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
			INSERT INTO oauth_pending_links (token_hash, member_id, username, access_changes, provider_name, issuer, oauth_id, replaces) VALUES ('t', 'mom', 'mom', 0, 'home', 'https://home.test', '7', '')`,
	} {
		d := before12(t, ":memory:")
		defer d.Close()
		if _, err := d.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'f', 'mom'); ` + before); err != nil {
			t.Fatal(err)
		}
		if err := d.Migrate(); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		var waiting int
		if err := d.QueryRow(`SELECT COUNT(*) FROM oauth_pending_links`).Scan(&waiting); err != nil || waiting != 0 {
			t.Errorf("%s: %d still wait, %v", what, waiting, err)
		}
		if _, err := d.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url) VALUES ('1', 'home', 'Home', 'generic_oidc', 'c', 's', 'https://home.test');
			INSERT INTO oauth_pending_links (token_hash, member_id, username, access_changes, provider_id, issuer, subject) VALUES ('t', 'mom', 'mom', 0, '1', 'https://home.test', '7');
			DELETE FROM oauth_providers`); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		if d.QueryRow(`SELECT COUNT(*) FROM oauth_pending_links`).Scan(&waiting); waiting != 0 {
			t.Errorf("%s: it outlived its provider", what)
		}
	}
}

func TestConnectionsOfAProviderTheServerNoLongerHas(t *testing.T) {
	t.Setenv("OAUTH_PROVIDER", "")
	d := before12(t, ":memory:")
	defer d.Close()
	if _, err := d.Exec(`INSERT INTO family_members (id, name, role, color, family_id, oauth_provider, oauth_issuer, oauth_provider_id) VALUES ('mom', 'Mom', 'admin', '#fff', 'f', 'authentik', 'https://env.test', '7')`); err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if got := connected(t, d); len(got) != 0 {
		t.Fatalf("left: %v", got)
	}
}
