//go:build !windows

package indexer

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/agent-observatory/agent-observatory-go/internal/adapters"
	"github.com/agent-observatory/agent-observatory-go/internal/identity"
	"github.com/agent-observatory/agent-observatory-go/internal/model"
	"github.com/agent-observatory/agent-observatory-go/internal/storage"
)

func accountFixture(uid int64, username, home string) identity.Account {
	return identity.Account{UID: &uid, Username: username, Home: home}
}

func TestAllUsersRefreshesAccountsCachesRootsAndKeepsHistory(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	alice := accountFixture(1001, "alice", t.TempDir())
	bob := accountFixture(1002, "bob", t.TempDir())
	alias := accountFixture(2000, "alias", alice.Home)
	writeAccountRollout(t, alice)
	writeAccountRollout(t, bob)
	accounts := []identity.Account{bob, alias, alice}
	discoveries := 0
	idx := New(store, Options{
		CollectionMode:   identity.AllUsers,
		CurrentAccount:   accountFixture(0, "root", t.TempDir()),
		AccountDiscovery: func(context.Context) ([]identity.Account, []string, error) { discoveries++; return accounts, nil, nil },
		Layouts:          map[string][]string{"codex": {"~/.codex/sessions"}},
	})
	stats, err := idx.RunOnce(ctx, true)
	if err != nil || stats.Indexed != 2 || stats.Failures != 0 {
		t.Fatalf("initial stats=%+v err=%v status=%+v", stats, err, idx.Snapshot())
	}
	firstCache := make(map[string]any)
	for key, adapter := range idx.adapterCache {
		firstCache[key] = adapter
	}
	charlie := accountFixture(1003, "charlie", t.TempDir())
	writeAccountRollout(t, charlie)
	accounts = append(accounts, charlie)
	stats, err = idx.RunOnce(ctx, false)
	if err != nil || stats.Indexed != 0 || discoveries != 1 {
		t.Fatalf("fast cycle stats=%+v discoveries=%d err=%v", stats, discoveries, err)
	}
	stats, err = idx.RunOnce(ctx, true)
	if err != nil || stats.Indexed != 1 || discoveries != 2 {
		t.Fatalf("full cycle stats=%+v discoveries=%d err=%v", stats, discoveries, err)
	}
	for key, adapter := range firstCache {
		if idx.adapterCache[key] != adapter {
			t.Fatalf("adapter cache rebuilt for %s", key)
		}
	}
	accounts = []identity.Account{bob, charlie}
	if _, err := idx.RunOnce(ctx, true); err != nil {
		t.Fatal(err)
	}
	users, err := store.ListSessionUsers(ctx)
	if err != nil || len(users) != 3 {
		t.Fatalf("historical users=%+v err=%v", users, err)
	}
	for _, user := range users {
		if user.UID == 2000 || user.SessionCount != 1 {
			t.Fatalf("wrong owner/history: %+v", users)
		}
	}
	page, err := store.ListSessions(ctx, model.SessionListFilter{Limit: 20})
	if err != nil || len(page.Sessions) != 3 {
		t.Fatalf("history=%+v err=%v", page, err)
	}
	for _, session := range page.Sessions {
		if session.SourceUID == nil || session.SourceUser == nil {
			t.Fatalf("unowned session: %+v", session)
		}
	}
}

func TestAllUsersExtraRootUsesFilesystemOwnerAndRootFailuresAreIsolated(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	extra := t.TempDir()
	ownerUID, err := identity.OwnerUID(extra)
	if err != nil {
		t.Fatal(err)
	}
	owner := accountFixture(*ownerUID, "actual-owner", t.TempDir())
	writeAccountRollout(t, owner)
	if err := os.WriteFile(filepath.Join(extra, "extra.jsonl"), []byte("{\"role\":\"user\",\"text\":\"extra\"}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	badRoot := filepath.Join(owner.Home, "not-a-directory")
	if err := os.WriteFile(badRoot, []byte("file"), 0o644); err != nil {
		t.Fatal(err)
	}
	idx := New(store, Options{
		CollectionMode: identity.AllUsers,
		CurrentAccount: accountFixture(0, "root", t.TempDir()),
		AccountDiscovery: func(context.Context) ([]identity.Account, []string, error) {
			return []identity.Account{owner}, nil, nil
		},
		ExtraRoots: map[string][]string{"custom": {extra}},
		Layouts:    map[string][]string{"codex": {"~/.codex/sessions"}, "broken": {"~/not-a-directory"}},
	})
	stats, err := idx.RunOnce(ctx, true)
	if err != nil || stats.Indexed != 2 || stats.Failures != 1 {
		t.Fatalf("isolated stats=%+v err=%v status=%+v", stats, err, idx.Snapshot())
	}
	rootErrors := idx.Snapshot().RootErrors
	resolvedBadRoot, err := filepath.EvalSymlinks(badRoot)
	if err != nil {
		t.Fatal(err)
	}
	if len(rootErrors) != 1 || rootErrors[0].Path != resolvedBadRoot || rootErrors[0].UID == nil || *rootErrors[0].UID != *ownerUID || rootErrors[0].Username != owner.Username || rootErrors[0].Stage == "" {
		t.Fatalf("root errors=%+v", rootErrors)
	}
	page, err := store.ListSessions(ctx, model.SessionListFilter{Limit: 10, Agent: "custom"})
	if err != nil || len(page.Sessions) != 1 || page.Sessions[0].SourceUID == nil || *page.Sessions[0].SourceUID != *ownerUID {
		t.Fatalf("extra owner=%+v err=%v", page, err)
	}
	if err := os.Remove(badRoot); err != nil {
		t.Fatal(err)
	}
	if _, err := idx.RunOnce(ctx, true); err != nil {
		t.Fatal(err)
	}
	if len(idx.Snapshot().RootErrors) != 0 {
		t.Fatal(fmt.Sprint(idx.Snapshot().RootErrors))
	}
}

func TestAllUsersSkipsNonDirectoryHomeWithoutDroppingExtraRootOwner(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	extra := t.TempDir()
	uid, err := identity.OwnerUID(extra)
	if err != nil || uid == nil {
		t.Fatalf("extra root owner=%v err=%v", uid, err)
	}
	invalidHome := filepath.Join(t.TempDir(), "not-a-home-directory")
	if err := os.WriteFile(invalidHome, []byte("file"), 0o600); err != nil {
		t.Fatal(err)
	}
	owner := accountFixture(*uid, "service", invalidHome)
	bob := accountFixture(1002, "bob", t.TempDir())
	writeAccountRollout(t, bob)
	if err := os.WriteFile(filepath.Join(extra, "extra.jsonl"), []byte("{\"role\":\"user\",\"text\":\"extra\"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	idx := New(store, Options{
		CollectionMode: identity.AllUsers,
		CurrentAccount: accountFixture(0, "root", t.TempDir()),
		AccountDiscovery: func(context.Context) ([]identity.Account, []string, error) {
			return []identity.Account{owner, bob}, nil, nil
		},
		ExtraRoots: map[string][]string{"custom": {extra}},
		Layouts:    map[string][]string{"codex": {"~/.codex/sessions"}},
	})
	stats, err := idx.RunOnce(ctx, true)
	if err != nil || stats.Indexed != 2 || stats.Failures != 0 {
		t.Fatalf("stats=%+v errors=%+v err=%v", stats, idx.Snapshot().RootErrors, err)
	}
	users, err := store.ListSessionUsers(ctx)
	if err != nil || len(users) != 2 || users[0].Username != "service" {
		t.Fatalf("extra owner dropped: users=%+v err=%v", users, err)
	}
}

func TestLegacyOwnerBackfillPreservesPartialIdentityAndUnknownRows(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	alice := accountFixture(1001, "alice", t.TempDir())
	bob := accountFixture(1002, "bob", t.TempDir())
	unknownUID := int64(19000)
	foreignFile := filepath.Join(alice.Home, "undiscovered.jsonl")
	if err := os.WriteFile(foreignFile, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	type expectation struct {
		id       string
		uid      *int64
		username *string
		path     string
		wantUID  *int64
		wantUser *string
	}
	cases := []expectation{
		{id: "known-uid", uid: alice.UID, wantUID: alice.UID, wantUser: &alice.Username},
		{id: "missing-account", uid: &unknownUID, wantUID: &unknownUID},
		{id: "username-only", username: &alice.Username, wantUser: &alice.Username},
		{id: "discovered", wantUID: bob.UID, wantUser: &bob.Username},
		{id: "unique-home", path: filepath.Join(alice.Home, "removed-session.jsonl"), wantUID: alice.UID, wantUser: &alice.Username},
		{id: "unknown", path: filepath.Join(t.TempDir(), "removed-session.jsonl")},
	}
	for _, test := range cases {
		if _, err := store.Writer().ExecContext(ctx, `INSERT INTO agent_sessions (id, source_identity, thread_id, source_path, source_uid, source_user, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, test.id, test.id, test.id, test.path, test.uid, test.username, "2026-12-04T00:00:00.000000Z", "2026-12-04T00:00:00.000000Z"); err != nil {
			t.Fatal(err)
		}
	}
	idx := New(store, Options{CurrentAccount: alice})
	idx.accounts = []identity.Account{alice, bob}
	if fileUID, err := identity.OwnerUID(foreignFile); err == nil && fileUID != nil && *fileUID != *alice.UID && *fileUID != *bob.UID {
		if _, err := store.Writer().Exec(`INSERT INTO local_data_sources(id,agent,source_kind,source_identity,source_path,source_format,parser_version,created_at,updated_at) VALUES ('foreign','codex','codex_jsonl','foreign',?,'jsonl','1','now','now')`, foreignFile); err != nil {
			t.Fatal(err)
		}
	}
	var pairs []discoveredSource
	for _, test := range cases[:4] {
		pairs = append(pairs, discoveredSource{desc: adapters.SourceDescriptor{Identity: test.id, SourceUID: bob.UID, SourceUser: &bob.Username}})
	}
	if err := idx.backfillOwners(ctx, pairs); err != nil {
		t.Fatal(err)
	}
	var wronglyAttributed int
	if err := store.Reader().QueryRow(`SELECT count(*) FROM local_data_sources WHERE id='foreign' AND (source_uid IS NOT NULL OR source_user IS NOT NULL)`).Scan(&wronglyAttributed); err != nil || wronglyAttributed != 0 {
		t.Fatalf("home prefix overrode the actual file owner: count=%d err=%v", wronglyAttributed, err)
	}
	for _, test := range cases {
		var uid *int64
		var username *string
		if err := store.Reader().QueryRowContext(ctx, `SELECT source_uid, source_user FROM agent_sessions WHERE id=?`, test.id).Scan(&uid, &username); err != nil {
			t.Fatal(err)
		}
		if (uid == nil) != (test.wantUID == nil) || (uid != nil && *uid != *test.wantUID) || (username == nil) != (test.wantUser == nil) || (username != nil && *username != *test.wantUser) {
			t.Fatalf("%s: uid=%v user=%v wantUID=%v wantUser=%v", test.id, uidValue(uid), username, uidValue(test.wantUID), test.wantUser)
		}
	}
}

func TestExplicitRootOwnerWinsOverOverlappingLayout(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	directoryUID, err := identity.OwnerUID(t.TempDir())
	if err != nil || directoryUID == nil {
		t.Fatal("test requires Unix filesystem ownership")
	}
	owner := accountFixture(*directoryUID, "owner", t.TempDir())
	resident := accountFixture(*directoryUID+1, "resident", t.TempDir())
	root := filepath.Dir(writeAccountRollout(t, resident))
	if err := os.WriteFile(filepath.Join(root, "rollout-shared.jsonl"), []byte(`{"type":"session_meta","payload":{"id":"thread","cwd":"~/project"}}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	idx := New(store, Options{CollectionMode: identity.AllUsers, CurrentAccount: resident,
		AccountDiscovery: func(context.Context) ([]identity.Account, []string, error) {
			return []identity.Account{resident, owner}, nil, nil
		},
		ExtraRoots: map[string][]string{"codex": {root}},
	})
	if stats, err := idx.RunOnce(ctx, true); err != nil || stats.Failures != 0 || stats.Indexed != 1 {
		t.Fatalf("stats=%+v errors=%+v err=%v", stats, idx.Snapshot().RootErrors, err)
	}
	var username, workspace string
	if err := store.Reader().QueryRow(`SELECT s.source_user, w.normalized_path FROM agent_sessions s JOIN workspaces w ON s.workspace_id=w.id`).Scan(&username, &workspace); err != nil {
		t.Fatal(err)
	}
	if username != owner.Username || workspace != filepath.Join(owner.Home, "project") {
		t.Fatalf("explicit root collected as %q at %q, want %q under %q", username, workspace, owner.Username, owner.Home)
	}
}
