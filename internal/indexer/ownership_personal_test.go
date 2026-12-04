package indexer

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/agent-observatory/agent-observatory-go/internal/identity"
	"github.com/agent-observatory/agent-observatory-go/internal/model"
	"github.com/agent-observatory/agent-observatory-go/internal/storage"
)

func writeAccountRollout(t *testing.T, account identity.Account) string {
	t.Helper()
	root := filepath.Join(account.Home, ".codex", "sessions")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "rollout-shared.jsonl")
	if err := os.WriteFile(path, []byte(`{"timestamp":"2026-12-04T00:00:00Z","type":"session_meta","payload":{"id":"shared-thread"}}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestPersonalAccountWithUsernameOnly(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	account := identity.Account{Username: `WORKSTATION\alice`, Home: t.TempDir()}
	writeAccountRollout(t, account)
	idx := New(store, Options{CurrentAccount: account, AccountDiscovery: func(context.Context) ([]identity.Account, []string, error) {
		t.Fatal("personal mode enumerated accounts")
		return nil, nil, nil
	}})
	if stats, err := idx.RunOnce(ctx, true); err != nil || stats.Indexed != 1 || stats.Failures != 0 {
		t.Fatalf("stats=%+v err=%v", stats, err)
	}
	page, err := store.ListSessions(ctx, model.SessionListFilter{})
	if err != nil || len(page.Sessions) != 1 || page.Sessions[0].SourceUID != nil || page.Sessions[0].SourceUser == nil || *page.Sessions[0].SourceUser != account.Username {
		t.Fatalf("owner missing from personal history: %+v err=%v", page, err)
	}
}
