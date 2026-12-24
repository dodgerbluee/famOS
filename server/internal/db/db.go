package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"

	_ "modernc.org/sqlite"
)

type DB struct {
	*sql.DB
}

func New(path string) (*DB, error) {
	if path != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return nil, fmt.Errorf("create data dir: %w", err)
		}
	}

	sqlDB, err := sql.Open("sqlite", sqliteDSN(path))
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	if err := sqlDB.Ping(); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}

	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)
	// A Rows cursor holds that one connection until Close. Another Query/Exec
	// in the same goroutine before Close waits forever.

	return &DB{sqlDB}, nil
}

// sqliteDSN applies pragmas on every connection. modernc.org/sqlite ignores
// the mattn-style _busy_timeout query keys, so concurrent requests were
// hitting SQLITE_BUSY immediately (dashboard 500s, refresh treated as setup).
var memSeq atomic.Uint64

func sqliteDSN(path string) string {
	pragmas := "_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)"
	if path == ":memory:" {
		name := fmt.Sprintf("mem-%d-%d", os.Getpid(), memSeq.Add(1))
		return "file:" + name + "?mode=memory&cache=shared&" + pragmas
	}
	return "file:" + path + "?" + pragmas + "&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
}

func (d *DB) Migrate() error {
	if _, err := d.Exec(schema); err != nil {
		return err
	}
	addColumnIfNotExists(d, "smart_home", "kiosk_mode", "TEXT NOT NULL DEFAULT 'control'")
	addColumnIfNotExists(d, "music_servers", "library_revision", "INTEGER NOT NULL DEFAULT 0")

	addColumnIfNotExists(d, "chore_occurrence_completions", "completed_at", "TEXT NOT NULL DEFAULT ''")

	// Sanders Cash photo migrations
	addColumnIfNotExists(d, "sanders_cash_transactions", "photo_url", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "redemptions", "photo_url", "TEXT DEFAULT ''")

	// Calendar column migrations (existing)
	addColumnIfNotExists(d, "calendar_sources", "calendar_name", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "calendar_name", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "calendar_color", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "recurrence_id", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "exception_dates", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "recurrence_dates", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "status", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "calendar_events", "recurrence_range", "TEXT DEFAULT ''")
	d.Exec(`DELETE FROM calendar_sources WHERE type = 'local'`)

	// Auth system migrations
	addColumnIfNotExists(d, "family_members", "family_id", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "family_members", "password_hash", "TEXT DEFAULT ''")
	// Rename email→username for DBs from previous migration, then add if neither existed
	renameColumnIfExists(d, "family_members", "email", "username")
	addColumnIfNotExists(d, "family_members", "username", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "family_members", "birthday", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "family_members", "vikunja_project_id", "INTEGER DEFAULT 0")
	addColumnIfNotExists(d, "sessions", "last_seen_at", "DATETIME")
	addColumnIfNotExists(d, "sessions", "user_agent", "TEXT DEFAULT ''")

	// AI provider kind (ollama | openai) for multi-strategy support
	addColumnIfNotExists(d, "ai_providers", "kind", "TEXT NOT NULL DEFAULT 'ollama'")

	// Seed immich_sources from the legacy single-album config (once)
	seedImmichSourcesIfNeeded(d)

	ensureFamiliesForMembers(d)

	// Promote first parent to admin if no admin exists
	var adminCount int
	d.QueryRow(`SELECT COUNT(*) FROM family_members WHERE role = 'admin'`).Scan(&adminCount)
	if adminCount == 0 {
		d.Exec(`UPDATE family_members SET role = 'admin'
			WHERE id = (SELECT id FROM family_members WHERE role = 'parent' ORDER BY created_at LIMIT 1)`)
	}

	// Rebuild family_members if CHECK constraint needs expanding
	rebuildFamilyMembersIfNeeded(d)
	addColumnIfNotExists(d, "family_members", "cash_enabled", "BOOLEAN NOT NULL DEFAULT TRUE")
	addColumnIfNotExists(d, "family_members", "chores_enabled", "BOOLEAN NOT NULL DEFAULT TRUE")

	addColumnIfNotExists(d, "family_members", "oauth_provider", "TEXT DEFAULT ''")
	addColumnIfNotExists(d, "family_members", "oauth_provider_id", "TEXT DEFAULT ''")
	d.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_family_members_oauth
		ON family_members (oauth_provider, oauth_provider_id)
		WHERE oauth_provider != '' AND oauth_provider_id != ''`)
	d.Exec(`CREATE INDEX IF NOT EXISTS idx_oauth_states_created_at ON oauth_states(created_at)`)
	d.Exec(`CREATE INDEX IF NOT EXISTS idx_oauth_providers_enabled ON oauth_providers(enabled)`)

	return nil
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
		d.Exec(`INSERT OR IGNORE INTO families (id, name) VALUES ('default', 'Sanders Family')`)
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

func rebuildFamilyMembersIfNeeded(d *DB) {
	_, err := d.Exec(`INSERT INTO family_members (id, name, role, color, family_id) VALUES ('__check_test__', 'test', 'admin', '#000', '')`)
	if err == nil {
		d.Exec(`DELETE FROM family_members WHERE id = '__check_test__'`)
		return
	}
	if !strings.Contains(err.Error(), "CHECK") {
		return
	}

	log.Println("rebuilding family_members table for expanded role CHECK constraint")

	d.Exec(`PRAGMA foreign_keys = OFF`)
	tx, err := d.Begin()
	if err != nil {
		log.Printf("migration: failed to begin transaction: %v", err)
		d.Exec(`PRAGMA foreign_keys = ON`)
		return
	}

	tx.Exec(`CREATE TABLE family_members_new (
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
		created_at DATETIME DEFAULT CURRENT_TIMESTAMP
	)`)
	tx.Exec(`INSERT INTO family_members_new
		SELECT id, name, role, avatar_url, pin_hash, color, sort_order,
			COALESCE(family_id, ''), COALESCE(username, ''), COALESCE(password_hash, ''), created_at
		FROM family_members`)
	tx.Exec(`DROP TABLE family_members`)
	tx.Exec(`ALTER TABLE family_members_new RENAME TO family_members`)

	if err := tx.Commit(); err != nil {
		log.Printf("migration: failed to rebuild family_members: %v", err)
	}
	d.Exec(`PRAGMA foreign_keys = ON`)
}

func addColumnIfNotExists(d *DB, table, column, definition string) {
	_, err := d.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, column, definition))
	if err != nil && !strings.Contains(err.Error(), "duplicate column name") {
		log.Printf("migration warning: %v", err)
	}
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

var schema = `
CREATE TABLE IF NOT EXISTS families (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS christmas_art (
 family_id TEXT PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
 artwork TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS christmas_tasks (
 family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
 holiday TEXT NOT NULL,
 id TEXT NOT NULL,
 title TEXT NOT NULL,
 done INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY (family_id, holiday, id)
);

CREATE TABLE IF NOT EXISTS smart_home (
 family_id TEXT PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
 base_url TEXT NOT NULL DEFAULT '',
 token TEXT NOT NULL DEFAULT '',
 profile TEXT NOT NULL DEFAULT 'null',
 bindings TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS family_members (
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
	oauth_provider TEXT DEFAULT '',
	oauth_provider_id TEXT DEFAULT '',
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	session_type TEXT NOT NULL DEFAULT 'user' CHECK(session_type IN ('user', 'kiosk')),
	expires_at DATETIME NOT NULL,
	last_seen_at DATETIME,
	user_agent TEXT DEFAULT '',
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS oauth_states (
	id TEXT PRIMARY KEY,
	state TEXT NOT NULL UNIQUE,
	code_verifier TEXT NOT NULL,
	nonce TEXT NOT NULL,
	redirect_uri TEXT DEFAULT '',
	provider_name TEXT DEFAULT '',
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS oauth_providers (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	display_name TEXT NOT NULL,
	provider_type TEXT NOT NULL,
	client_id TEXT NOT NULL,
	client_secret TEXT NOT NULL,
	issuer_url TEXT NOT NULL,
	scopes TEXT NOT NULL DEFAULT 'openid,profile,email',
	auto_register INTEGER NOT NULL DEFAULT 1,
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS kiosk_pairing_tokens (
	id TEXT PRIMARY KEY,
	token TEXT NOT NULL UNIQUE,
	family_id TEXT NOT NULL REFERENCES families(id),
	kiosk_member_id TEXT REFERENCES family_members(id) ON DELETE CASCADE,
	created_by TEXT DEFAULT '',
	name TEXT DEFAULT '',
	status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'claimed', 'revoked')),
	poll_secret_hash TEXT DEFAULT '',
	claim_token TEXT DEFAULT '',
	claim_token_hash TEXT DEFAULT '',
	expires_at DATETIME NOT NULL,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invite_links (
	id TEXT PRIMARY KEY,
	token TEXT NOT NULL UNIQUE,
	family_id TEXT NOT NULL REFERENCES families(id),
	role TEXT NOT NULL CHECK(role IN ('admin', 'parent', 'kid')),
	created_by TEXT NOT NULL REFERENCES family_members(id),
	expires_at DATETIME NOT NULL,
	used_by TEXT REFERENCES family_members(id),
	used_at DATETIME,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS permission_overrides (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	permission TEXT NOT NULL,
	allowed BOOLEAN NOT NULL,
	UNIQUE(member_id, permission)
);

CREATE TABLE IF NOT EXISTS sanders_cash_accounts (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL UNIQUE REFERENCES family_members(id) ON DELETE CASCADE,
	balance INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sanders_cash_transactions (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES sanders_cash_accounts(id) ON DELETE CASCADE,
	amount INTEGER NOT NULL,
	type TEXT NOT NULL CHECK(type IN ('earn', 'spend', 'adjust')),
	reason TEXT NOT NULL,
	awarded_by TEXT REFERENCES family_members(id),
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS rewards (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT DEFAULT '',
	cost INTEGER NOT NULL,
	image_url TEXT DEFAULT '',
	category TEXT DEFAULT '',
	active BOOLEAN DEFAULT TRUE,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS redemptions (
	id TEXT PRIMARY KEY,
	reward_id TEXT NOT NULL REFERENCES rewards(id),
	member_id TEXT NOT NULL REFERENCES family_members(id),
	status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'denied')),
	requested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	resolved_at DATETIME,
	resolved_by TEXT REFERENCES family_members(id)
);

CREATE TABLE IF NOT EXISTS calendar_sources (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	type TEXT NOT NULL CHECK(type IN ('caldav', 'ics_url', 'local')),
	url TEXT NOT NULL,
	calendar_name TEXT DEFAULT '',
	username TEXT DEFAULT '',
	password_encrypted TEXT DEFAULT '',
	color TEXT NOT NULL,
	sync_interval_min INTEGER DEFAULT 5,
	last_synced_at DATETIME,
	active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS calendar_events (
	id TEXT PRIMARY KEY,
	source_id TEXT NOT NULL REFERENCES calendar_sources(id) ON DELETE CASCADE,
	external_id TEXT NOT NULL,
	calendar_name TEXT DEFAULT '',
	calendar_color TEXT DEFAULT '',
	title TEXT NOT NULL,
	description TEXT DEFAULT '',
	location TEXT DEFAULT '',
	start_at DATETIME NOT NULL,
	end_at DATETIME NOT NULL,
	all_day BOOLEAN DEFAULT FALSE,
	recurrence_rule TEXT DEFAULT '',
	recurrence_id TEXT DEFAULT '',
	exception_dates TEXT DEFAULT '',
	recurrence_dates TEXT DEFAULT '',
	status TEXT DEFAULT '',
	recurrence_range TEXT DEFAULT '',
	ai_enrichment TEXT DEFAULT '',
	synced_at DATETIME,
	UNIQUE(source_id, external_id)
);

CREATE TABLE IF NOT EXISTS ai_cache (
	id TEXT PRIMARY KEY,
	cache_key TEXT NOT NULL UNIQUE,
	content TEXT NOT NULL,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	expires_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS family_notes (
	id TEXT PRIMARY KEY,
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	title TEXT NOT NULL DEFAULT '',
	content TEXT NOT NULL DEFAULT '',
	drawing TEXT NOT NULL DEFAULT '',
	created_by TEXT NOT NULL REFERENCES family_members(id),
	pinned BOOLEAN NOT NULL DEFAULT FALSE,
	archived BOOLEAN NOT NULL DEFAULT FALSE,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS family_note_assignees (
	note_id TEXT NOT NULL REFERENCES family_notes(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	PRIMARY KEY (note_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_family_notes_family_updated
	ON family_notes(family_id, archived, updated_at DESC);

CREATE TABLE IF NOT EXISTS countdown_people (
	id TEXT PRIMARY KEY,
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	member_id TEXT REFERENCES family_members(id) ON DELETE SET NULL,
	name TEXT NOT NULL,
	nicknames TEXT NOT NULL DEFAULT '[]',
	photo_url TEXT NOT NULL DEFAULT '',
	UNIQUE(family_id, member_id)
);

CREATE TABLE IF NOT EXISTS family_countdowns (
	id TEXT PRIMARY KEY,
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	title TEXT NOT NULL,
	event_date TEXT NOT NULL,
	category TEXT NOT NULL DEFAULT 'event',
	icon TEXT NOT NULL DEFAULT '',
	calendar_event_id TEXT NOT NULL DEFAULT '',
	created_by TEXT NOT NULL REFERENCES family_members(id),
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_family_countdowns_family_date
	ON family_countdowns(family_id, event_date);

CREATE TABLE IF NOT EXISTS countdown_preferences (
	family_id TEXT PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
	enabled_holidays TEXT NOT NULL DEFAULT '[]',
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS countdown_holiday_photos (
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	holiday_id TEXT NOT NULL,
	photo_url TEXT NOT NULL,
	PRIMARY KEY (family_id, holiday_id)
);

CREATE TABLE IF NOT EXISTS family_timers (
	id TEXT PRIMARY KEY,
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	title TEXT NOT NULL,
	icon TEXT NOT NULL DEFAULT '⏱️',
	ends_at TEXT NOT NULL,
	paused_remaining INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'paused')),
	created_by TEXT NOT NULL REFERENCES family_members(id),
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_family_timers_family_updated
	ON family_timers(family_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS immich_sources (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL DEFAULT '',
	url TEXT NOT NULL,
	api_key TEXT NOT NULL DEFAULT '',
	album_id TEXT NOT NULL DEFAULT '',
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS music_servers (
	id TEXT PRIMARY KEY,
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	name TEXT NOT NULL DEFAULT 'Music Assistant',
	url TEXT NOT NULL DEFAULT '',
	token TEXT NOT NULL DEFAULT '',
	enabled INTEGER NOT NULL DEFAULT 1,
	library_revision INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_music_servers_family
	ON music_servers(family_id, enabled);

CREATE TABLE IF NOT EXISTS music_players (
	id TEXT PRIMARY KEY,
	server_id TEXT NOT NULL REFERENCES music_servers(id) ON DELETE CASCADE,
	player_id TEXT NOT NULL,
	name TEXT NOT NULL DEFAULT '',
	is_default INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	UNIQUE(server_id, player_id)
);

CREATE TABLE IF NOT EXISTS music_album_overrides (
	server_id TEXT NOT NULL REFERENCES music_servers(id) ON DELETE CASCADE,
	album_id TEXT NOT NULL,
	hidden INTEGER NOT NULL DEFAULT 0,
	cover BLOB,
	cover_version TEXT NOT NULL DEFAULT '',
	PRIMARY KEY(server_id, album_id)
);

CREATE TABLE IF NOT EXISTS ai_providers (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	url TEXT NOT NULL,
	api_key TEXT NOT NULL DEFAULT '',
	model TEXT NOT NULL DEFAULT '',
	kind TEXT NOT NULL DEFAULT 'ollama',
	active INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS batch_runs (
	id TEXT PRIMARY KEY,
	job_name TEXT NOT NULL,
	status TEXT NOT NULL CHECK(status IN ('running', 'success', 'error')),
	result TEXT DEFAULT '',
	error_message TEXT DEFAULT '',
	started_at DATETIME NOT NULL,
	finished_at DATETIME,
	duration_ms INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS chores (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	icon TEXT DEFAULT '',
	assigned_to TEXT REFERENCES family_members(id) ON DELETE SET NULL,
	recurrence TEXT NOT NULL DEFAULT 'daily' CHECK(recurrence IN ('daily', 'weekly', 'once')),
	reward_amount INTEGER NOT NULL DEFAULT 0,
	active BOOLEAN DEFAULT TRUE,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chore_completions (
	id TEXT PRIMARY KEY,
	chore_id TEXT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
	completed_by TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	date_key TEXT NOT NULL,
	completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	UNIQUE(chore_id, completed_by, date_key)
);

CREATE TABLE IF NOT EXISTS chore_templates (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	icon TEXT DEFAULT '',
	recurrence TEXT NOT NULL DEFAULT 'daily' CHECK(recurrence IN ('daily', 'weekly', 'once')),
	reward_amount INTEGER NOT NULL DEFAULT 0,
	is_shared BOOLEAN DEFAULT FALSE,
	assigned_members TEXT NOT NULL DEFAULT '[]',
	vikunja_label TEXT NOT NULL DEFAULT '',
	active BOOLEAN DEFAULT TRUE,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chore_template_tasks (
	template_id TEXT NOT NULL REFERENCES chore_templates(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	vikunja_task_id INTEGER NOT NULL,
	PRIMARY KEY (template_id, member_id)
);

CREATE TABLE IF NOT EXISTS chore_completion_log (
	id TEXT PRIMARY KEY,
	vikunja_task_id INTEGER NOT NULL UNIQUE,
	template_id TEXT NOT NULL REFERENCES chore_templates(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS recurring_task_completions (
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	project_id INTEGER NOT NULL,
	task_id INTEGER NOT NULL,
	date_key TEXT NOT NULL,
	original_schedule TEXT NOT NULL,
	next_schedule TEXT NOT NULL,
	next_date_key TEXT NOT NULL,
	PRIMARY KEY (member_id, task_id)
);

CREATE TABLE IF NOT EXISTS chore_occurrence_completions (
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	task_id INTEGER NOT NULL,
	date_key TEXT NOT NULL,
	completed_at TEXT NOT NULL DEFAULT '',
	PRIMARY KEY (member_id, task_id, date_key)
);

CREATE INDEX IF NOT EXISTS idx_chore_occurrence_date ON chore_occurrence_completions(date_key);

INSERT OR IGNORE INTO chore_occurrence_completions (member_id, task_id, date_key)
SELECT r.member_id, r.task_id, r.date_key
FROM recurring_task_completions r JOIN family_members m ON m.id = r.member_id
WHERE m.role = 'kid';

CREATE TABLE IF NOT EXISTS work_activity_daily (
	family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	kind TEXT NOT NULL CHECK(kind IN ('chore', 'task')),
	date_key TEXT NOT NULL,
	total INTEGER NOT NULL DEFAULT 0,
	completed INTEGER NOT NULL DEFAULT 0,
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (family_id, member_id, kind, date_key)
);
`
