package storage

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/agent-observatory/agent-observatory-go/internal/config"
)

func TestSQLiteURIKeepsWindowsDriveInEscapedPath(t *testing.T) {
	uri := sqliteURI("C:/User #1/observatory.db", url.Values{"mode": {"ro"}})
	if uri != "file:///C:/User%20%231/observatory.db?mode=ro" {
		t.Fatalf("unexpected drive URI %s", uri)
	}
}

func TestSnapshotPublicationCannotReplaceExistingDatabase(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "observatory.db")
	staged := filepath.Join(dir, "staged.db")
	for _, path := range []string{target, staged} {
		if err := os.WriteFile(path, []byte(path), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := publishSnapshot(staged, target); !os.IsExist(err) {
		t.Fatalf("target was not preserved: %v", err)
	}
	if contents, err := os.ReadFile(target); err != nil || string(contents) != target {
		t.Fatalf("target changed: contents=%s err=%v", contents, err)
	}
}

func TestDefaultAllUsersSnapshotsLiveWALWithoutChangingSource(t *testing.T) {
	ctx := context.Background()
	home := t.TempDir()
	personal := filepath.Join(home, ".agent-observatory-go")
	if err := config.EnsureDirs(personal); err != nil {
		t.Fatal(err)
	}
	command := exec.Command(os.Args[0], "-test.run=^TestSnapshotWriterHelper$")
	command.Env = append(os.Environ(), "AGENT_OBS_TEST_SNAPSHOT_SOURCE="+personal)
	input, err := command.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	command.Stderr = os.Stderr
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = input.Close()
		if err := command.Wait(); err != nil {
			t.Error(err)
		}
	})
	scanner := bufio.NewScanner(output)
	if !scanner.Scan() || scanner.Text() != "ready" {
		t.Fatal("snapshot source process did not become ready")
	}
	sourcePath := filepath.Join(personal, "observatory.db")
	before := make(map[string][32]byte)
	for _, suffix := range []string{"", "-wal", "-shm"} {
		contents, err := os.ReadFile(sourcePath + suffix)
		if err != nil {
			t.Fatal(err)
		}
		before[suffix] = sha256.Sum256(contents)
	}
	uid := int64(0)
	cfg := config.Config{DataDir: filepath.Join(personal, "all-users"), HomeDir: home, CollectionMode: "all-users", RunUID: &uid, RunUser: "root"}
	if err := config.EnsureDirs(cfg.DataDir); err != nil {
		t.Fatal(err)
	}
	migrated, err := OpenForConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = migrated.Close() }()
	var sessionID, mode string
	if err := migrated.Reader().QueryRowContext(ctx, `SELECT id FROM agent_sessions WHERE source_identity='old-path-identity'`).Scan(&sessionID); err != nil || sessionID != "unchanged-id" {
		t.Fatalf("snapshot history id=%q err=%v", sessionID, err)
	}
	if err := migrated.Reader().QueryRowContext(ctx, `SELECT collection_mode FROM app_runtime WHERE id=1`).Scan(&mode); err != nil || mode != "all-users" {
		t.Fatalf("snapshot mode=%s err=%v", mode, err)
	}
	var restoredEdges int
	if err := migrated.Reader().QueryRowContext(ctx, `SELECT count(DISTINCT e.source_id) FROM thread_edges e JOIN local_data_sources ds ON ds.id=e.source_id WHERE e.parent_thread_id='legacy-parent' AND e.child_thread_id='legacy-child' AND ds.source_identity IN ('child-a', 'child-b')`).Scan(&restoredEdges); err != nil || restoredEdges != 2 {
		t.Fatalf("historical relations require the missing source files to be reread: count=%d err=%v", restoredEdges, err)
	}
	var offset, versions int
	var cursor string
	if err := migrated.Reader().QueryRowContext(ctx, `SELECT last_indexed_offset, cursor_json FROM index_checkpoints WHERE id='old-checkpoint'`).Scan(&offset, &cursor); err != nil || offset != 321 || cursor != `{"line":7}` {
		t.Fatalf("checkpoint changed: offset=%d cursor=%s err=%v", offset, cursor, err)
	}
	if err := migrated.Reader().QueryRowContext(ctx, `SELECT count(*) FROM schema_migrations`).Scan(&versions); err != nil || versions != 4 {
		t.Fatalf("legacy schema migration count=%d err=%v", versions, err)
	}
	var compressed []byte
	if err := migrated.Reader().QueryRowContext(ctx, `SELECT raw_json_zstd FROM agent_events WHERE agent_session_id='unchanged-id'`).Scan(&compressed); err != nil {
		t.Fatal(err)
	}
	raw, err := DecompressJSON(compressed)
	if err != nil || string(raw) != `{"old":"event"}` {
		t.Fatalf("raw event changed: %s err=%v", raw, err)
	}
	for suffix, expected := range before {
		contents, err := os.ReadFile(sourcePath + suffix)
		if err != nil || sha256.Sum256(contents) != expected {
			t.Fatalf("source%s changed: err=%v", suffix, err)
		}
	}
}

func TestSnapshotWriterHelper(t *testing.T) {
	path := os.Getenv("AGENT_OBS_TEST_SNAPSHOT_SOURCE")
	if path == "" {
		return
	}
	source, err := sql.Open("sqlite", sqliteDSN(filepath.Join(path, "observatory.db"), false))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = source.Close() }()
	source.SetMaxOpenConns(1)
	if _, err := source.Exec(`PRAGMA wal_autocheckpoint=0; PRAGMA foreign_keys=OFF; CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	for _, filename := range []string{"0001_init.sql", "0002_full_schema.sql", "0003_drop_parent_session_fk.sql"} {
		migration, err := migrationsFS.ReadFile("migrations/" + filename)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := source.Exec(string(migration)); err != nil {
			t.Fatal(err)
		}
		if _, err := source.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, '2026-12-04T00:00:00.000000Z')`, strings.TrimSuffix(filename, ".sql")); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := source.Exec(`PRAGMA foreign_keys=ON; INSERT INTO agent_sessions (id, source_identity, thread_id, created_at, updated_at) VALUES ('unchanged-id', 'old-path-identity', 'shared-thread', '2026-12-04T00:00:00.000000Z', '2026-12-04T00:00:00.000000Z'); INSERT INTO index_checkpoints (id, source_kind, source_identity, source_path, real_path, agent_session_id, parser_version, last_indexed_offset, cursor_json, created_at, updated_at) VALUES ('old-checkpoint', 'codex_jsonl', 'old-path-identity', '/root/old.jsonl', '/root/old.jsonl', 'unchanged-id', '1', 321, '{"line":7}', '2026-12-04T00:00:00.000000Z', '2026-12-04T00:00:00.000000Z')`); err != nil {
		t.Fatal(err)
	}
	compressed, rawHash, err := CompressJSON([]byte(`{"old":"event"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Exec(`INSERT INTO agent_events (agent_session_id, event_index, line_number, byte_offset, normalized_type, raw_json_zstd, raw_hash, created_at) VALUES ('unchanged-id', 0, 1, 0, 'unknown', ?, ?, '2026-12-04T00:00:00.000000Z')`, compressed, rawHash); err != nil {
		t.Fatal(err)
	}
	for _, child := range []string{"child-a", "child-b"} {
		if _, err := source.Exec(`INSERT INTO agent_sessions(id, source_identity, rollout_real_path, thread_id, parent_session_id, created_at, updated_at) VALUES (?, ?, ?, 'legacy-child', 'legacy-parent', '2026-12-04T00:00:00.000000Z', '2026-12-04T00:00:00.000000Z')`, child, child, "/removed/"+child); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := fmt.Fprintln(os.Stdout, "ready"); err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
		t.Fatal(err)
	}
}

func TestExplicitDirectoryRejectsLegacyOrDifferentRuntime(t *testing.T) {
	ctx := context.Background()
	uid, otherUID := int64(0), int64(1001)
	legacyDir := t.TempDir()
	legacy, err := Open(ctx, legacyDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{DataDir: legacyDir, CollectionMode: "personal", RunUID: &uid, RunUser: "root", DataDirExplicit: true}
	if store, err := OpenForConfig(ctx, cfg); err == nil {
		_ = store.Close()
		t.Fatal("explicit directory adopted an unidentified legacy database")
	}
	cfg.DataDir = t.TempDir()
	store, err := OpenForConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*config.Config){
		func(other *config.Config) { other.CollectionMode = "all-users" },
		func(other *config.Config) { other.RunUID = &otherUID },
	} {
		other := cfg
		mutate(&other)
		if store, err := OpenForConfig(ctx, other); err == nil {
			_ = store.Close()
			t.Fatalf("mismatched runtime adopted database: %+v", other)
		}
	}
}

func TestSnapshotFailureDoesNotInstallTarget(t *testing.T) {
	home := t.TempDir()
	personal := filepath.Join(home, ".agent-observatory-go")
	if err := config.EnsureDirs(personal); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(personal, "observatory.db"), []byte("not a sqlite database"), 0o600); err != nil {
		t.Fatal(err)
	}
	uid := int64(0)
	cfg := config.Config{DataDir: filepath.Join(personal, "all-users"), HomeDir: home, CollectionMode: "all-users", RunUID: &uid, RunUser: "root"}
	if err := config.EnsureDirs(cfg.DataDir); err != nil {
		t.Fatal(err)
	}
	if store, err := OpenForConfig(context.Background(), cfg); err == nil {
		_ = store.Close()
		t.Fatal("invalid source snapshot succeeded")
	}
	if _, err := os.Stat(filepath.Join(cfg.DataDir, "observatory.db")); !os.IsNotExist(err) {
		t.Fatalf("failed migration installed target: %v", err)
	}
}

func TestCustomAllUsersDirectoryNeverSnapshotsDefaultPersonalHistory(t *testing.T) {
	ctx := context.Background()
	home := t.TempDir()
	personalDir := filepath.Join(home, ".agent-observatory-go")
	if err := config.EnsureDirs(personalDir); err != nil {
		t.Fatal(err)
	}
	personal, err := Open(ctx, personalDir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := personal.Writer().ExecContext(ctx, `INSERT INTO agent_sessions (id, source_identity, thread_id, created_at, updated_at) VALUES ('old', 'old', 'old', '2026-12-04T00:00:00.000000Z', '2026-12-04T00:00:00.000000Z')`); err != nil {
		t.Fatal(err)
	}
	if err := personal.Close(); err != nil {
		t.Fatal(err)
	}
	uid := int64(0)
	for _, explicit := range []bool{true, false} {
		cfg := config.Config{DataDir: t.TempDir(), DataDirExplicit: explicit, HomeDir: home, CollectionMode: "all-users", RunUID: &uid, RunUser: "root"}
		store, err := OpenForConfig(ctx, cfg)
		if err != nil {
			t.Fatal(err)
		}
		var count int
		queryErr := store.Reader().QueryRowContext(ctx, `SELECT count(*) FROM agent_sessions`).Scan(&count)
		closeErr := store.Close()
		if queryErr != nil || closeErr != nil || count != 0 {
			t.Fatalf("explicit=%v count=%d queryErr=%v closeErr=%v", explicit, count, queryErr, closeErr)
		}
	}
}
