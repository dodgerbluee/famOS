package auth

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestOnlyAFewPasswordsAtOnce(t *testing.T) {
	hash, err := HashPassword("right one here")
	if err != nil {
		t.Fatal(err)
	}
	if cap(checks) != 3 {
		t.Fatalf("%d at once", cap(checks))
	}
	for range cap(checks) {
		checks <- struct{}{}
	}
	var done sync.WaitGroup
	for range maxWaiting {
		done.Go(func() {
			if right, err := CheckPassword(hash, "right one here"); !right || err != nil {
				t.Errorf("after waiting: %v %v", right, err)
			}
		})
	}
	for deadline := time.Now().Add(5 * time.Second); !Busy(); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("nobody waits for a turn")
		}
	}
	if _, err := CheckPassword(hash, "right one here"); !errors.Is(err, ErrBusy) {
		t.Errorf("the queue has no end: %v", err)
	}
	if _, err := HashPassword("another one"); !errors.Is(err, ErrBusy) {
		t.Errorf("a new password skips the queue: %v", err)
	}
	for range cap(checks) {
		<-checks
	}
	done.Wait()
	if right, err := CheckPassword(hash, "right one here"); !right || err != nil || Busy() {
		t.Errorf("after the rush: %v %v", right, err)
	}
}

func TestResetPasswordSaysWhatIsWrong(t *testing.T) {
	database := home(t)
	if err := ResetPassword(database, "nobody", "long enough"); err == nil || !strings.Contains(err.Error(), "nobody has the username") {
		t.Fatalf("unknown name: %v", err)
	}
	database.Exec(`CREATE TRIGGER stop BEFORE UPDATE ON family_members BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`)
	if err := ResetPassword(database, "mom", "long enough"); err == nil || !strings.Contains(err.Error(), "disk trouble") {
		t.Fatalf("database error: %v", err)
	}
}
