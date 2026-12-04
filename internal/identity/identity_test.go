package identity

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestCurrentIgnoresShellIdentityVariables(t *testing.T) {
	t.Setenv("USER", "forged-shell-user")
	t.Setenv("SUDO_USER", "forged-shell-user")
	account, _, err := Current(context.Background())
	if err != nil || account.Username == "" || account.Username == "forged-shell-user" {
		t.Fatalf("current=%+v err=%v", account, err)
	}
	if runtime.GOOS != "windows" && (account.UID == nil || *account.UID != int64(os.Geteuid())) {
		t.Fatalf("effective UID mismatch: %+v", account)
	}
	if runtime.GOOS == "linux" {
		t.Setenv("HOME", "/forged-shell-home")
		account, _, err = Current(context.Background())
		if err != nil || account.Home == "/forged-shell-home" {
			t.Fatalf("Linux HOME used: %+v err=%v", account, err)
		}
	}
}

func TestPasswdAcceptsEveryValidHomeAndDeduplicatesHomes(t *testing.T) {
	records := []byte("root:x:0:0:root:/root:/bin/sh\nservice:x:8:8:svc:/srv/service:/usr/sbin/nologin\nalice:x:1001:1001::/opt/alice:/bin/sh\nalias:x:2000:2000::/opt/alice:/bin/sh\ninvalid:x:no:1::/bad:/bin/sh\nrelative:x:3:3::relative:/bin/sh\n")
	accounts, err := parsePasswd(records)
	if err != nil {
		t.Fatal(err)
	}
	accounts = UniqueHomes(accounts)
	var usernames []string
	for _, account := range accounts {
		usernames = append(usernames, account.Username)
	}
	if !reflect.DeepEqual(usernames, []string{"root", "service", "alice"}) {
		t.Fatalf("accounts = %v", usernames)
	}
}

func TestPasswdFallbackWarnsAndCurrentUsesOnlyEffectiveUID(t *testing.T) {
	lookup := passwdResolver{
		getent: func(context.Context, *int64) ([]byte, error) { return nil, errors.New("getent unavailable") },
		readPasswd: func() ([]byte, error) {
			return []byte("root:x:0:0::/root:/bin/sh\nalice:x:1001:1001::/srv/alice:/bin/sh\n"), nil
		},
	}
	uid := int64(0)
	accounts, warnings, err := lookup.resolve(context.Background(), &uid)
	if err != nil || len(accounts) != 1 || accounts[0].Username != "root" || accounts[0].Home != "/root" {
		t.Fatalf("current = %+v, warnings=%v, err=%v", accounts, warnings, err)
	}
	if len(warnings) != 1 {
		t.Fatalf("missing NSS scope warning: %v", warnings)
	}
	all, _, err := lookup.resolve(context.Background(), nil)
	if err != nil || len(all) != 2 {
		t.Fatalf("enumeration = %+v, err=%v", all, err)
	}
}

func TestGetentReceivesUIDForCurrentAndNoUIDForEnumeration(t *testing.T) {
	var requests []*int64
	lookup := passwdResolver{
		getent: func(_ context.Context, uid *int64) ([]byte, error) {
			requests = append(requests, uid)
			return []byte("alice:x:1001:1001::/nonstandard/alice:/bin/false\n"), nil
		},
		readPasswd: func() ([]byte, error) { t.Fatal("unexpected fallback"); return nil, nil },
	}
	uid := int64(1001)
	for _, request := range []*int64{&uid, nil} {
		accounts, warnings, err := lookup.resolve(context.Background(), request)
		if err != nil || len(accounts) != 1 || len(warnings) != 0 {
			t.Fatalf("resolve = %+v, %v, %v", accounts, warnings, err)
		}
	}
	if len(requests) != 2 || requests[0] == nil || *requests[0] != 1001 || requests[1] != nil {
		t.Fatalf("getent requests = %v", requests)
	}
}

func TestEmptyOrInvalidGetentEnumerationFallsBack(t *testing.T) {
	for _, output := range []string{"", "invalid passwd record\n", "relative:x:5:5::relative:/bin/false\n"} {
		lookup := passwdResolver{
			getent: func(context.Context, *int64) ([]byte, error) { return []byte(output), nil },
			readPasswd: func() ([]byte, error) {
				return []byte("root:x:0:0::/root:/bin/sh\nservice:x:5:5::/srv/service:/bin/false\n"), nil
			},
		}
		accounts, warnings, err := lookup.resolve(context.Background(), nil)
		if err != nil || len(accounts) != 2 || len(warnings) != 1 || !strings.Contains(warnings[0], "LDAP/SSSD") {
			t.Fatalf("getent=%q accounts=%+v warnings=%v err=%v", output, accounts, warnings, err)
		}
	}
}

func TestHomeOwnerResolvesExistingParentsOfMissingHistoricalFile(t *testing.T) {
	home := t.TempDir()
	uid := int64(1001)
	account := Account{UID: &uid, Username: "alice", Home: home}
	canonical, err := filepath.EvalSymlinks(home)
	if err != nil {
		t.Fatal(err)
	}
	for _, root := range []string{home, canonical} {
		owner, found := HomeOwner(filepath.Join(root, "removed", "rollout.jsonl"), UniqueHomes([]Account{account}))
		if !found || owner.UID == nil || *owner.UID != uid {
			t.Fatalf("home=%s owner=%+v found=%v", root, owner, found)
		}
	}
	other := Account{UID: &uid, Username: "nested", Home: filepath.Join(home, "removed")}
	if _, found := HomeOwner(filepath.Join(home, "removed", "rollout.jsonl"), []Account{account, other}); found {
		t.Fatal("ambiguous home prefixes were attributed")
	}
}
