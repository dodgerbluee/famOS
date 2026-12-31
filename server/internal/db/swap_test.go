package db

import (
	"bufio"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// TestACommandDuringTheSwap runs a command, as another process, at the moment that the
// first start puts the new file in place of the old one.
func TestACommandDuringTheSwap(t *testing.T) {
	if path := os.Getenv("HS_COMMAND_ON"); path != "" {
		os.Stdout.WriteString("opening\n")
		d, err := New(path)
		if err != nil {
			t.Fatal(err)
		}
		defer d.Close()
		if _, err := d.Exec(`INSERT INTO app_settings (key, value) VALUES ('from_the_command', '1')`); err != nil {
			t.Fatal(err)
		}
		return
	}

	path := usedForYears(t)
	command := exec.Command(os.Args[0], "-test.run=^TestACommandDuringTheSwap$", "-test.v")
	command.Env = append(os.Environ(), "HS_COMMAND_ON="+path)
	command.Stderr = os.Stderr
	output, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	said := bufio.NewScanner(output)
	put := putInPlace
	t.Cleanup(func() { putInPlace = put })
	started := false
	putInPlace = func(from, to string) error {
		if filepath.Base(to) != filepath.Base(path) {
			return put(from, to)
		}
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		for started = false; !started && said.Scan(); {
			started = said.Text() == "opening"
		}
		time.Sleep(500 * time.Millisecond) // By now it has the old file open, or waits for the new one.
		return put(from, to)
	}

	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if !started {
		t.Fatal("the file was not replaced")
	}
	if _, err := d.Exec(`INSERT INTO app_settings (key, value) VALUES ('from_the_server', '1')`); err != nil {
		t.Fatal(err)
	}
	for said.Scan() {
		t.Log(said.Text())
	}
	if err := command.Wait(); err != nil {
		t.Fatalf("the command: %v", err)
	}
	d.Close()

	d, err = New(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	for _, who := range []string{"from_the_command", "from_the_server"} {
		if d.setting(who) != "1" {
			var stored string
			d.QueryRow(`SELECT value FROM app_settings WHERE key = ?`, who).Scan(&stored)
			t.Errorf("%s was lost (%q)", who, stored)
		}
	}
	if left := readable(t, path); left != 0 {
		t.Errorf("%d keys can be read", left)
	}
	if err := checkIntegrity(d); err != nil {
		t.Error(err)
	}
}

func checkIntegrity(d *DB) error {
	var result string
	if err := d.QueryRow(`PRAGMA integrity_check(1)`).Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return os.ErrInvalid
	}
	return nil
}
