package db

// pendingLinks has who signed in and still has to type the password of the account that it
// belongs to. Like a connection, it has no provider_id for the one from the environment.
const pendingLinks = `CREATE TABLE IF NOT EXISTS oauth_pending_links (
	token_hash TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	username TEXT NOT NULL,
	access_changes INTEGER NOT NULL,
	provider_id TEXT REFERENCES oauth_providers(id) ON DELETE CASCADE,
	issuer TEXT NOT NULL,
	subject TEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);`

// schema is the current shape of a new database. Migrations bring older ones to it.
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

-- Who can sign in with which provider. The one from the environment has no row, so it
-- has no provider_id here. What is not known from before this was recorded is NULL.
CREATE TABLE IF NOT EXISTS oauth_connections (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	provider_id TEXT REFERENCES oauth_providers(id) ON DELETE CASCADE,
	issuer TEXT NOT NULL CHECK(issuer != ''),
	subject TEXT NOT NULL CHECK(subject != ''),
	connected_at TEXT,
	last_used_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_connections_member ON oauth_connections (member_id, COALESCE(provider_id, ''));
CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_connections_identity ON oauth_connections (COALESCE(provider_id, ''), issuer, subject);

` + pendingLinks + `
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

-- A photo someone at the screen reported as not belonging in the album.
CREATE TABLE IF NOT EXISTS immich_photo_reports (
	id TEXT PRIMARY KEY,
	source_id TEXT NOT NULL REFERENCES immich_sources(id) ON DELETE CASCADE,
	asset_id TEXT NOT NULL,
	source_name TEXT NOT NULL DEFAULT '',
	photo_created_at TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'ignored', 'removed')),
	reported_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	resolved_at DATETIME
);

-- One pending report per source and photo.
CREATE UNIQUE INDEX IF NOT EXISTS idx_immich_photo_reports_pending
	ON immich_photo_reports(source_id, asset_id) WHERE status = 'pending';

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

CREATE TABLE IF NOT EXISTS music_hidden_playlists (
	server_id TEXT NOT NULL REFERENCES music_servers(id) ON DELETE CASCADE,
	playlist_id TEXT NOT NULL,
	PRIMARY KEY(server_id, playlist_id)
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

CREATE TABLE IF NOT EXISTS chore_templates (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	icon TEXT DEFAULT '',
	recurrence TEXT NOT NULL DEFAULT 'daily' CHECK(recurrence IN ('daily', 'weekly', 'once', 'custom')),
	weekdays TEXT NOT NULL DEFAULT '', -- Days a daily chore is meant for, 0 is Sunday. Empty is every day.
	reward_amount INTEGER NOT NULL DEFAULT 0,
	is_shared BOOLEAN DEFAULT FALSE,
	assigned_members TEXT NOT NULL DEFAULT '[]',
	vikunja_label TEXT NOT NULL DEFAULT '',
	active BOOLEAN DEFAULT TRUE,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Chores and tasks of a household that has no Vikunja server.
CREATE TABLE IF NOT EXISTS task_lists (
	id INTEGER PRIMARY KEY,
	title TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_items (
	id INTEGER PRIMARY KEY,
	list_id INTEGER NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
	title TEXT NOT NULL,
	done BOOLEAN NOT NULL DEFAULT FALSE,
	done_at TEXT NOT NULL DEFAULT '',
	start_date TEXT NOT NULL DEFAULT '',
	due_date TEXT NOT NULL DEFAULT '',
	end_date TEXT NOT NULL DEFAULT '',
	repeat_after INTEGER NOT NULL DEFAULT 0,
	repeat_mode INTEGER NOT NULL DEFAULT 0,
	reminders TEXT NOT NULL DEFAULT 'null',
	labels TEXT NOT NULL DEFAULT '[]',
	created_at TEXT NOT NULL DEFAULT '',
	repeat_day INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_task_items_list ON task_items(list_id);

CREATE TABLE IF NOT EXISTS chore_template_tasks (
	template_id TEXT NOT NULL REFERENCES chore_templates(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	vikunja_task_id INTEGER NOT NULL,
	PRIMARY KEY (template_id, member_id)
);

-- One-time chores that were paid, including before chore_payouts existed.
CREATE TABLE IF NOT EXISTS chore_completion_log (
	id TEXT PRIMARY KEY,
	vikunja_task_id INTEGER NOT NULL UNIQUE,
	template_id TEXT NOT NULL REFERENCES chore_templates(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- One row per paid check-off. The key is what makes a payment happen once.
CREATE TABLE IF NOT EXISTS chore_payouts (
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	task_id INTEGER NOT NULL,
	date_key TEXT NOT NULL,
	template_id TEXT NOT NULL,
	transaction_id TEXT NOT NULL,
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (member_id, task_id, date_key)
);

CREATE TABLE IF NOT EXISTS cash_goals (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	emoji TEXT NOT NULL DEFAULT '',
	target INTEGER NOT NULL CHECK(target > 0),
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_cash_transactions_account ON sanders_cash_transactions(account_id, created_at DESC);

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
