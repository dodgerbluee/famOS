package db

import (
	"cmp"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/logs"
)

// migrations each run once, in order. The database remembers how many it has had
// in user_version, so append new ones and never change or reorder these.
var migrations = []func(*DB) error{
	adoptUnnumbered,
	func(d *DB) error {
		return addColumns(d, []column{{"chore_templates", "weekdays", "TEXT NOT NULL DEFAULT ''"}})
	},
	func(d *DB) error {
		return addColumns(d, []column{{"family_notes", "shared", "BOOLEAN NOT NULL DEFAULT FALSE"}})
	},
	func(d *DB) error {
		return addColumns(d, []column{{"redemptions", "requested_by", "TEXT NOT NULL DEFAULT ''"}})
	},
	func(d *DB) error {
		return addColumns(d, []column{
			{"calendar_events", "split_from", "TEXT NOT NULL DEFAULT ''"},
			{"calendar_events", "split_at", "TEXT NOT NULL DEFAULT ''"},
		})
	},
	func(d *DB) error {
		return addColumns(d, []column{{"calendar_sources", "last_error", "TEXT NOT NULL DEFAULT ''"}})
	},
	moveCameraVariablesToSettings,
	dropImmichPhotoExclusions,
	func(d *DB) error {
		return addColumns(d, []column{
			{"family_members", "email", "TEXT NOT NULL DEFAULT ''"},
			{"family_members", "disabled", "BOOLEAN NOT NULL DEFAULT FALSE"},
			{"family_members", "last_sign_in_at", "DATETIME"},
			// Goes up with every new password or role, and when someone is turned off or on.
			{"family_members", "access_changes", "INTEGER NOT NULL DEFAULT 0"},
			{"oauth_states", "member_id", "TEXT NOT NULL DEFAULT ''"},
			{"oauth_states", "session_id", "TEXT NOT NULL DEFAULT ''"},
		})
	},
	sealSecrets,
	// The same person ID at another server is someone else, whatever the provider is called here.
	// Accounts from before this get theirs in the next one.
	func(d *DB) error {
		if err := addColumns(d, []column{
			// From the first one, and gone again after the last.
			{"family_members", "oauth_provider", "TEXT DEFAULT ''"},
			{"family_members", "oauth_provider_id", "TEXT DEFAULT ''"},
			{"family_members", "oauth_issuer", "TEXT NOT NULL DEFAULT ''"},
		}); err != nil {
			return err
		}
		_, err := d.Exec(`DROP INDEX IF EXISTS idx_family_members_oauth;
			CREATE UNIQUE INDEX IF NOT EXISTS idx_family_members_oauth_identity
				ON family_members (oauth_provider, oauth_issuer, oauth_provider_id)
				WHERE oauth_provider != '' AND oauth_provider_id != ''`)
		return err
	},
	connectSeveralProviders,
	func(d *DB) error {
		_, err := d.Exec(`CREATE TABLE IF NOT EXISTS recent_flights (
			family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
			flight_id TEXT NOT NULL,
			seen_at INTEGER NOT NULL,
			closest_km REAL NOT NULL,
			data TEXT NOT NULL,
			PRIMARY KEY (family_id, flight_id)
		)`)
		return err
	},
}

// connectSeveralProviders moves single sign-on from the accounts to a table of its own,
// where one person can have several. Until now an account belonged to an address, so
// every provider with that address let its person in, and still does. A connection to a
// provider that is gone is deleted.
func connectSeveralProviders(d *DB) error {
	// They are missing when this runs again.
	if err := addColumns(d, []column{
		{"family_members", "oauth_provider", "TEXT DEFAULT ''"},
		{"family_members", "oauth_provider_id", "TEXT DEFAULT ''"},
		{"family_members", "oauth_issuer", "TEXT NOT NULL DEFAULT ''"},
		{"oauth_states", "provider_name", "TEXT DEFAULT ''"},
		{"oauth_states", "provider_id", "TEXT NOT NULL DEFAULT ''"},
		{"oauth_states", "issuer", "TEXT NOT NULL DEFAULT ''"},
	}); err != nil {
		return err
	}
	tx, err := d.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	address := func(typed string) string { return strings.TrimRight(strings.TrimSpace(typed), "/") }
	type provider struct {
		id           any // nil for the one from the environment
		name, issuer string
	}
	var on, off []provider
	rows, err := tx.Query(`SELECT id, name, issuer_url, enabled FROM oauth_providers ORDER BY created_at, rowid`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, name, issuer string
		var enabled bool
		if err := rows.Scan(&id, &name, &issuer, &enabled); err != nil {
			rows.Close()
			return err
		}
		if found := (provider{id, name, address(issuer)}); enabled {
			on = append(on, found)
		} else {
			off = append(off, found)
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	// Of two with one name, the one that lets people in comes first.
	providers := on
	if name := strings.ToLower(strings.TrimSpace(os.Getenv("OAUTH_PROVIDER"))); name != "" {
		providers = append(providers, provider{nil, name, address(os.Getenv("OAUTH_ISSUER_URL"))})
	}
	providers = append(providers, off...)

	type link struct{ member, name, issuer, subject string }
	var links []link
	rows, err = tx.Query(`SELECT id, COALESCE(oauth_provider, ''), oauth_issuer, oauth_provider_id FROM family_members
		WHERE COALESCE(oauth_provider_id, '') != '' AND role != 'kiosk' ORDER BY created_at, rowid`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var l link
		if err := rows.Scan(&l.member, &l.name, &l.issuer, &l.subject); err != nil {
			rows.Close()
			return err
		}
		links = append(links, l)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}

	connect := func(l link, p provider) error {
		// Two accounts could say that they are the same person. The first one signed in.
		_, err := tx.Exec(`INSERT OR IGNORE INTO oauth_connections (id, member_id, provider_id, issuer, subject) VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?)`,
			l.member, p.id, l.issuer, l.subject)
		return err
	}
	// Those that were connected by the name of a provider come before those that share its address.
	var later []func() error
	dropped := 0
	for _, l := range links {
		named := slices.IndexFunc(providers, func(p provider) bool { return p.name == l.name })
		if l.issuer == "" && named >= 0 {
			l.issuer = providers[named].issuer
		}
		known := false
		for _, p := range providers {
			if l.issuer == "" || p.issuer != l.issuer {
				continue
			}
			known = true
			if p.name != l.name {
				later = append(later, func() error { return connect(l, p) })
			} else if err := connect(l, p); err != nil {
				return err
			}
		}
		switch {
		case known:
		case named >= 0 && l.issuer != "":
			// Its address changed, and may change back.
			if err := connect(l, providers[named]); err != nil {
				return err
			}
		default:
			dropped++
		}
	}
	for _, connect := range later {
		if err := connect(); err != nil {
			return err
		}
	}
	if dropped > 0 {
		logs.Infof("deleted %d single sign-on connections of providers that were removed", dropped)
	}

	// A sign-in that is under way has to begin again. What waits for a password had
	// another shape for a while, and lasts ten minutes at most.
	if _, err := tx.Exec(`DELETE FROM oauth_states;
		DROP TABLE IF EXISTS oauth_pending_links;
		` + pendingLinks + `
		DROP INDEX IF EXISTS idx_family_members_oauth;
		DROP INDEX IF EXISTS idx_family_members_oauth_identity;
		ALTER TABLE family_members DROP COLUMN oauth_provider;
		ALTER TABLE family_members DROP COLUMN oauth_provider_id;
		ALTER TABLE family_members DROP COLUMN oauth_issuer;
		ALTER TABLE oauth_states DROP COLUMN provider_name`); err != nil {
		return err
	}
	return tx.Commit()
}

// dropImmichPhotoExclusions removes the local hidden-photo list: removals now go
// through the Immich API, so the app no longer hides photos on its own. Reports
// that were marked removed while a photo sat on that list reopen as pending, so
// they can be removed from the album through Immich. A pair that already has a
// pending report keeps it, because only one pending report may exist per source
// and photo. Fresh databases never had the list, so this is a no-op there.
func dropImmichPhotoExclusions(d *DB) error {
	var present int
	if err := d.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'immich_photo_exclusions'`).Scan(&present); err != nil {
		return err
	}
	if present == 0 {
		return nil
	}
	// Only the newest removed report per source and photo reopens, and never
	// when the pair already has a pending report: the partial unique index
	// allows one pending report per source and photo.
	if _, err := d.Exec(`
		WITH newest AS (
			SELECT MAX(id) AS id FROM immich_photo_reports
			WHERE status = 'removed'
			GROUP BY source_id, asset_id
		)
		UPDATE immich_photo_reports SET status = 'pending', resolved_at = NULL
		WHERE id IN (SELECT id FROM newest)
		AND NOT EXISTS (
			SELECT 1 FROM immich_photo_reports AS p
			WHERE p.source_id = immich_photo_reports.source_id
			  AND p.asset_id = immich_photo_reports.asset_id
			  AND p.status = 'pending'
		)`); err != nil {
		return fmt.Errorf("reopen excluded photo reports: %w", err)
	}
	if _, err := d.Exec(`DROP TABLE immich_photo_exclusions`); err != nil {
		return fmt.Errorf("drop immich_photo_exclusions: %w", err)
	}
	return nil
}

// Migrate brings the database to the current schema. An existing database is
// copied first, next to the original, in case the update has to be undone.
func (d *DB) Migrate() error {
	var version, tables int
	if err := d.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return err
	}
	if err := d.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'`).Scan(&tables); err != nil {
		return err
	}
	if version < len(migrations) && tables > 0 && d.path != ":memory:" {
		if err := d.keepCopy(version, time.Now()); err != nil {
			return fmt.Errorf("the database was not updated, because it could not be copied first. Nothing has changed. "+
				"Make room for a second copy of it in %s, check that Horizon may write there, and start again: %w", filepath.Dir(d.path), err)
		}
	}

	if _, err := d.Exec(schema); err != nil {
		return err
	}
	for ; version < len(migrations); version++ {
		if err := migrations[version](d); err != nil {
			return fmt.Errorf("database update %d: %w", version+1, err)
		}
		if _, err := d.Exec(fmt.Sprintf(`PRAGMA user_version = %d`, version+1)); err != nil {
			return err
		}
	}

	// Before the clean-up, so that the readable ones go with it.
	if err := hashAdminInvites(d); err != nil {
		return fmt.Errorf("protect open admin invites: %w", err)
	}

	if err := d.clearOldKeys(); err != nil {
		logs.Warnf("old keys may still be readable inside the database file. Horizon tries to clear them again at the next start, which needs room for a second copy of it: %v", err)
	}
	if err := d.Ping(); err != nil {
		return err
	}

	ensureFamiliesForMembers(d)
	// This can only succeed once shared names are gone, so it is not numbered.
	if _, err := d.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_family_members_username
		ON family_members (LOWER(username)) WHERE username != ''`); err != nil {
		logs.Warnf("two people share a username; rename one in Settings: %v", err)
	}
	return nil
}

// keepCopy saves the database next to itself before an update that cannot be undone.
// An earlier copy is never replaced: after going back to it and updating again, the
// new one gets a name of its own, since people used the app in between.
func (d *DB) keepCopy(version int, now time.Time) error {
	first := fmt.Sprintf("%s.before-v%d", d.path, len(migrations))
	unfinished := first + ".unfinished"
	if err := removeCopy(unfinished); err != nil {
		return err
	}
	defer removeCopy(unfinished)
	if err := d.copyTo(unfinished); err != nil {
		return err
	}
	// An update that fails is tried again at every start, which must not fill the disk.
	earlier, err := filepath.Glob(globQuote.Replace(first) + "*")
	if err != nil {
		return err
	}
	for _, path := range earlier {
		if path != unfinished && sameFile(path, unfinished) {
			logs.Infof("%s already holds this database (version %d)", path, version)
			return nil
		}
	}
	name := first
	if hasContent(first) {
		name = fmt.Sprintf("%s-from-v%d-%s", first, version, now.Format("20060102-150405"))
		if hasContent(name) {
			return fmt.Errorf("%s already exists", name)
		}
	}
	if err := moveInto(unfinished, name); err != nil {
		return err
	}
	logs.Infof("saved a copy of the database (version %d) to %s before updating it", version, name)
	return nil
}

var globQuote = strings.NewReplacer(`\`, `\\`, `*`, `\*`, `?`, `\?`, `[`, `\[`)

func sameFile(a, b string) bool {
	sum := func(path string) (sum [sha256.Size]byte, ok bool) {
		file, err := os.Open(path)
		if err != nil {
			return sum, false
		}
		defer file.Close()
		hash := sha256.New()
		if _, err := io.Copy(hash, file); err != nil {
			return sum, false
		}
		return [sha256.Size]byte(hash.Sum(nil)), true
	}
	first, ok := sum(a)
	second, alsoOK := sum(b)
	return ok && alsoOK && first == second
}

// adoptUnnumbered covers every change made before updates were numbered. It
// suits a database of any age, including a new one.
func adoptUnnumbered(d *DB) error {
	// Databases from an even earlier version called the username an email.
	renameColumnIfExists(d, "family_members", "email", "username")
	if err := addColumns(d, []column{
		{"smart_home", "kiosk_mode", "TEXT NOT NULL DEFAULT 'control'"},
		{"music_servers", "library_revision", "INTEGER NOT NULL DEFAULT 0"},
		{"chore_occurrence_completions", "completed_at", "TEXT NOT NULL DEFAULT ''"},
		{"sanders_cash_transactions", "photo_url", "TEXT DEFAULT ''"},
		{"redemptions", "photo_url", "TEXT DEFAULT ''"},
		// The price a kid agreed to; 0 means the request predates this column.
		{"redemptions", "cost", "INTEGER NOT NULL DEFAULT 0"},
		{"calendar_sources", "calendar_name", "TEXT DEFAULT ''"},
		{"calendar_events", "calendar_name", "TEXT DEFAULT ''"},
		{"calendar_events", "calendar_color", "TEXT DEFAULT ''"},
		{"calendar_events", "recurrence_id", "TEXT DEFAULT ''"},
		{"calendar_events", "exception_dates", "TEXT DEFAULT ''"},
		{"calendar_events", "recurrence_dates", "TEXT DEFAULT ''"},
		{"calendar_events", "status", "TEXT DEFAULT ''"},
		{"calendar_events", "recurrence_range", "TEXT DEFAULT ''"},
		{"family_members", "family_id", "TEXT DEFAULT ''"},
		{"family_members", "password_hash", "TEXT DEFAULT ''"},
		{"family_members", "username", "TEXT DEFAULT ''"},
		{"family_members", "birthday", "TEXT DEFAULT ''"},
		{"family_members", "vikunja_project_id", "INTEGER DEFAULT 0"},
		{"sessions", "last_seen_at", "DATETIME"},
		{"sessions", "user_agent", "TEXT DEFAULT ''"},
		{"ai_providers", "kind", "TEXT NOT NULL DEFAULT 'ollama'"},
	}); err != nil {
		return err
	}
	// An abandoned first try at a built-in calendar left empty sources behind.
	if _, err := d.Exec(`DELETE FROM calendar_sources WHERE type = 'local'`); err != nil {
		return err
	}
	seedImmichSourcesIfNeeded(d)

	if err := allowCustomChoreSchedules(d); err != nil {
		return err
	}
	if err := rebuildFamilyMembersIfNeeded(d); err != nil {
		return err
	}
	// Someone must be able to manage a household from before there were admins.
	if _, err := d.Exec(`UPDATE family_members SET role = 'admin'
		WHERE id = (SELECT id FROM family_members WHERE role = 'parent' ORDER BY created_at LIMIT 1)
		AND NOT EXISTS (SELECT 1 FROM family_members WHERE role = 'admin')`); err != nil {
		return err
	}
	if err := addColumns(d, []column{
		{"family_members", "cash_enabled", "BOOLEAN NOT NULL DEFAULT TRUE"},
		{"family_members", "chores_enabled", "BOOLEAN NOT NULL DEFAULT TRUE"},
		{"family_members", "oauth_provider", "TEXT DEFAULT ''"},
		{"family_members", "oauth_provider_id", "TEXT DEFAULT ''"},
	}); err != nil {
		return err
	}
	_, err := d.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_family_members_oauth
			ON family_members (oauth_provider, oauth_provider_id)
			WHERE oauth_provider != '' AND oauth_provider_id != '';
		CREATE INDEX IF NOT EXISTS idx_oauth_states_created_at ON oauth_states(created_at);
		CREATE INDEX IF NOT EXISTS idx_oauth_providers_enabled ON oauth_providers(enabled)`)
	return err
}

// seedImmichSourcesIfNeeded migrates the legacy single Immich config
// (immich_url / immich_api_key / screensaver_album_id in app_settings) into a
// row in the new immich_sources table. Runs only when no sources exist yet, so
// it is safe to re-run and never clobbers sources the user has already added.
func seedImmichSourcesIfNeeded(d *DB) {
	var count int
	if err := d.QueryRow(`SELECT COUNT(*) FROM immich_sources`).Scan(&count); err != nil || count > 0 {
		return
	}

	readSetting := func(key string) string {
		var raw string
		if err := d.QueryRow(`SELECT value FROM app_settings WHERE key = ?`, key).Scan(&raw); err != nil {
			return ""
		}
		var s string
		if err := json.Unmarshal([]byte(raw), &s); err != nil {
			s = raw
		}
		return strings.Trim(strings.TrimSpace(s), `"`)
	}

	url := readSetting("immich_url")
	if url == "" {
		return
	}
	d.Exec(
		`INSERT INTO immich_sources (id, name, url, api_key, album_id) VALUES (?, ?, ?, ?, ?)`,
		"legacy", "Immich", url, readSetting("immich_api_key"), readSetting("screensaver_album_id"),
	)
}

// ensureFamiliesForMembers creates families rows for household members that
// predate the families table, or whose family_id points at a missing row.
// Without this, NeedsSetup used to treat an existing instance as first-run.
func ensureFamiliesForMembers(d *DB) {
	var emptyCount int
	d.QueryRow(`SELECT COUNT(*) FROM family_members WHERE family_id = '' OR family_id IS NULL`).Scan(&emptyCount)
	if emptyCount > 0 {
		d.Exec(`INSERT OR IGNORE INTO families (id, name) VALUES ('default', 'Family')`)
		d.Exec(`UPDATE family_members SET family_id = 'default' WHERE family_id = '' OR family_id IS NULL`)
	}

	rows, err := d.Query(`
		SELECT DISTINCT family_id FROM family_members
		WHERE family_id != '' AND family_id NOT IN (SELECT id FROM families)`)
	if err != nil {
		return
	}
	defer rows.Close()

	var orphans []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil && id != "" {
			orphans = append(orphans, id)
		}
	}
	for _, id := range orphans {
		d.Exec(`INSERT OR IGNORE INTO families (id, name) VALUES (?, 'Family')`, id)
	}
}

func rebuildFamilyMembersIfNeeded(d *DB) error {
	var definition string
	if err := d.QueryRow(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'family_members'`).Scan(&definition); err != nil {
		return err
	}
	if strings.Contains(definition, "'admin'") && strings.Contains(definition, "'kiosk'") {
		return nil
	}
	logs.Infof("rebuilding family_members table for expanded role CHECK constraint")
	return rebuildTable(d,
		`CREATE TABLE family_members_new (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			role TEXT NOT NULL CHECK(role IN ('admin', 'parent', 'kid', 'kiosk')),
			avatar_url TEXT DEFAULT '',
			pin_hash TEXT DEFAULT '',
			color TEXT NOT NULL,
			sort_order INTEGER DEFAULT 0,
			family_id TEXT DEFAULT '' REFERENCES families(id),
			username TEXT DEFAULT '',
			password_hash TEXT DEFAULT '',
			birthday TEXT DEFAULT '',
			vikunja_project_id INTEGER DEFAULT 0,
			created_at DATETIME DEFAULT CURRENT_TIMESTAMP
		)`,
		`INSERT INTO family_members_new (id, name, role, avatar_url, pin_hash, color, sort_order, family_id, username, password_hash, birthday, vikunja_project_id, created_at)
			SELECT id, name, role, avatar_url, pin_hash, color, sort_order, COALESCE(family_id, ''), COALESCE(username, ''),
				COALESCE(password_hash, ''), COALESCE(birthday, ''), COALESCE(vikunja_project_id, 0), created_at FROM family_members`,
		`DROP TABLE family_members`,
		`ALTER TABLE family_members_new RENAME TO family_members`,
	)
}

// rebuildTable replaces a table in one transaction: either every step works or
// the old table stays. SQLite can only change a CHECK this way.
func rebuildTable(d *DB, statements ...string) error {
	if _, err := d.Exec(`PRAGMA foreign_keys = OFF`); err != nil {
		return err
	}
	defer d.Exec(`PRAGMA foreign_keys = ON`)
	tx, err := d.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, statement := range statements {
		if _, err := tx.Exec(statement); err != nil {
			return fmt.Errorf("rebuild table: %w", err)
		}
	}
	return tx.Commit()
}

// allowCustomChoreSchedules lets older databases keep chores that repeat monthly
// or every few days. SQLite can only change a CHECK by rebuilding the table.
func allowCustomChoreSchedules(d *DB) error {
	var definition string
	if err := d.QueryRow(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chore_templates'`).Scan(&definition); err != nil {
		return err
	}
	if strings.Contains(definition, "'custom'") {
		return nil
	}
	return rebuildTable(d,
		`CREATE TABLE chore_templates_new (
			id TEXT PRIMARY KEY,
			title TEXT NOT NULL,
			icon TEXT DEFAULT '',
			recurrence TEXT NOT NULL DEFAULT 'daily' CHECK(recurrence IN ('daily', 'weekly', 'once', 'custom')),
			reward_amount INTEGER NOT NULL DEFAULT 0,
			is_shared BOOLEAN DEFAULT FALSE,
			assigned_members TEXT NOT NULL DEFAULT '[]',
			vikunja_label TEXT NOT NULL DEFAULT '',
			active BOOLEAN DEFAULT TRUE,
			created_at DATETIME DEFAULT CURRENT_TIMESTAMP
		)`,
		`INSERT INTO chore_templates_new (id, title, icon, recurrence, reward_amount, is_shared, assigned_members, vikunja_label, active, created_at)
			SELECT id, title, icon, recurrence, reward_amount, is_shared, assigned_members, vikunja_label, active, created_at FROM chore_templates`,
		`DROP TABLE chore_templates`,
		`ALTER TABLE chore_templates_new RENAME TO chore_templates`,
	)
}

// moveCameraVariablesToSettings keeps Frigate and MQTT working for a household
// that set them with environment variables, which are not read after this. What
// is already saved in Settings wins.
func moveCameraVariablesToSettings(d *DB) error {
	broker := func(address string) (host, port string) {
		if address == "" {
			return "", ""
		}
		if !strings.Contains(address, "://") {
			address = "tcp://" + address
		}
		parsed, err := url.Parse(address)
		if err != nil {
			return "", ""
		}
		return parsed.Hostname(), parsed.Port()
	}
	env := func(key string) string { return strings.TrimSpace(os.Getenv(key)) }
	// An early version saved the broker as one address.
	savedHost, savedPort := broker(d.setting("mqtt_broker"))
	envHost, envPort := broker(env("MQTT_BROKER"))

	for key, value := range map[string]string{
		"frigate_url":     env("FRIGATE_URL"),
		"mqtt_host":       cmp.Or(savedHost, env("MQTT_HOST"), envHost),
		"mqtt_port":       cmp.Or(savedPort, env("MQTT_PORT"), envPort),
		"mqtt_username":   env("MQTT_USERNAME"),
		"mqtt_password":   os.Getenv("MQTT_PASSWORD"),
		"mqtt_base_topic": env("MQTT_BASE_TOPIC"),
		"mqtt_client_id":  env("MQTT_CLIENT_ID"),
	} {
		if value == "" || d.setting(key) != "" {
			continue
		}
		encoded, err := json.Marshal(value)
		if err != nil {
			return err
		}
		if _, err := d.Exec(`INSERT INTO app_settings (key, value) VALUES (?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, string(encoded)); err != nil {
			return err
		}
		logs.Infof("copied %s from the environment or an older setting to Settings", key)
	}
	return nil
}

func (d *DB) setting(key string) string {
	var raw, value string
	if err := d.QueryRow(`SELECT value FROM app_settings WHERE key = ?`, key).Scan(d.Secret(&raw)); err != nil {
		return ""
	}
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return raw
	}
	return value
}

type column struct{ table, name, definition string }

func addColumns(d *DB, columns []column) error {
	for _, c := range columns {
		_, err := d.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", c.table, c.name, c.definition))
		if err != nil && !strings.Contains(err.Error(), "duplicate column name") {
			return fmt.Errorf("add %s.%s: %w", c.table, c.name, err)
		}
	}
	return nil
}

func renameColumnIfExists(d *DB, table, oldCol, newCol string) {
	rows, err := d.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return
	}
	defer rows.Close()
	hasOld, hasNew := false, false
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull int
		var dflt sql.NullString
		var pk int
		if rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk) == nil {
			if name == oldCol {
				hasOld = true
			}
			if name == newCol {
				hasNew = true
			}
		}
	}
	if hasOld && !hasNew {
		d.Exec(fmt.Sprintf("ALTER TABLE %s RENAME COLUMN %s TO %s", table, oldCol, newCol))
	} else if hasOld && hasNew {
		// Both exist from a broken migration — copy data from old to new where new is empty
		d.Exec(fmt.Sprintf("UPDATE %s SET %s = %s WHERE (%s = '' OR %s IS NULL) AND %s != ''",
			table, newCol, oldCol, newCol, newCol, oldCol))
	}
}

const hashedInvite = "sha256:"

// HashInvite is how the token of an invite that makes an admin is kept.
func HashInvite(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hashedInvite + hex.EncodeToString(sum[:])
}

// hashAdminInvites keeps invites working that were sent before their tokens were hashed.
// It does nothing to one that is hashed already.
func hashAdminInvites(d *DB) error {
	rows, err := d.Query(`SELECT id, token FROM invite_links WHERE role = 'admin' AND token NOT LIKE ? || '%'`, hashedInvite)
	if err != nil {
		return err
	}
	readable := map[string]string{}
	for rows.Next() {
		var id, token string
		if err := rows.Scan(&id, &token); err != nil {
			rows.Close()
			return err
		}
		readable[id] = token
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for id, token := range readable {
		if _, err := d.Exec(`UPDATE invite_links SET token = ? WHERE id = ?`, HashInvite(token), id); err != nil {
			return err
		}
	}
	return nil
}
