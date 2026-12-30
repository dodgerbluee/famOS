package db

import "testing"

func TestOlderDatabasesKeepEveryoneWhenRolesGrow(t *testing.T) {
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
		`PRAGMA foreign_keys = OFF`,
		`DROP TABLE family_members`,
		`CREATE TABLE family_members (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('parent', 'kid')),
			avatar_url TEXT DEFAULT '', pin_hash TEXT DEFAULT '', color TEXT NOT NULL, sort_order INTEGER DEFAULT 0,
			family_id TEXT DEFAULT '', username TEXT DEFAULT '', birthday TEXT DEFAULT '', vikunja_project_id INTEGER DEFAULT 0,
			created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
		`PRAGMA foreign_keys = ON`,
		`INSERT INTO families (id, name) VALUES ('f', 'F')`,
		`INSERT INTO family_members (id, name, role, color, family_id, username, birthday, vikunja_project_id)
			VALUES ('mom', 'Mom', 'parent', '#fff', 'f', 'mom', '1985-01-02', 7), ('kid', 'Kid', 'kid', '#fff', 'f', '', '2015-05-06', 8)`,
		`INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES ('acc', 'kid', 250)`,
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
	var birthday string
	var project, balance int
	if err := d.QueryRow(`SELECT m.birthday, m.vikunja_project_id, a.balance FROM family_members m
		JOIN sanders_cash_accounts a ON a.member_id = m.id WHERE m.id = 'kid'`).Scan(&birthday, &project, &balance); err != nil {
		t.Fatal(err)
	}
	if birthday != "2015-05-06" || project != 8 || balance != 250 {
		t.Fatalf("kid after migrating: %q, project %d, balance %d", birthday, project, balance)
	}
	if _, err := d.Exec(`INSERT INTO family_members (id, name, role, color, family_id) VALUES ('wall', 'Wall', 'kiosk', '#fff', 'f')`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`UPDATE family_members SET username = 'MOM' WHERE id = 'kid'`); err == nil {
		t.Fatal("two people may share a username")
	}
}
