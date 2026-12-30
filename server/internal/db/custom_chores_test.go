package db

import "testing"

func TestOlderDatabasesLearnCustomSchedulesWithoutLosingChores(t *testing.T) {
	d, err := New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`PRAGMA user_version = 0`,
		`DROP TABLE chore_template_tasks`, `DROP TABLE chore_completion_log`, `DROP TABLE chore_templates`,
		`CREATE TABLE chore_templates (id TEXT PRIMARY KEY, title TEXT NOT NULL, icon TEXT DEFAULT '',
			recurrence TEXT NOT NULL DEFAULT 'daily' CHECK(recurrence IN ('daily', 'weekly', 'once')),
			reward_amount INTEGER NOT NULL DEFAULT 0, is_shared BOOLEAN DEFAULT FALSE, assigned_members TEXT NOT NULL DEFAULT '[]',
			vikunja_label TEXT NOT NULL DEFAULT '', active BOOLEAN DEFAULT TRUE, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
		`CREATE TABLE chore_template_tasks (template_id TEXT NOT NULL REFERENCES chore_templates(id) ON DELETE CASCADE,
			member_id TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE, vikunja_task_id INTEGER NOT NULL, PRIMARY KEY (template_id, member_id))`,
		`INSERT INTO families (id, name) VALUES ('f', 'F')`,
		`INSERT INTO family_members (id, name, role, color, family_id) VALUES ('kid', 'Kid', 'kid', '#fff', 'f')`,
		`INSERT INTO chore_templates (id, title, reward_amount) VALUES ('bed', 'Make bed', 50)`,
		`INSERT INTO chore_template_tasks VALUES ('bed', 'kid', 9)`,
	} {
		if _, err := d.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := d.Migrate(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := d.Exec(`UPDATE chore_templates SET recurrence = 'custom' WHERE id = 'bed'`); err != nil {
		t.Fatal(err)
	}
	var reward, links, foreignKeys int
	d.QueryRow(`SELECT reward_amount FROM chore_templates WHERE id = 'bed'`).Scan(&reward)
	d.QueryRow(`SELECT COUNT(*) FROM chore_template_tasks WHERE template_id = 'bed'`).Scan(&links)
	d.QueryRow(`PRAGMA foreign_keys`).Scan(&foreignKeys)
	if reward != 50 || links != 1 || foreignKeys != 1 {
		t.Fatalf("reward %d, links %d, foreign keys %d after migrating", reward, links, foreignKeys)
	}
}
