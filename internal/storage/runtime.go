package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/agent-observatory/agent-observatory-go/internal/config"
	"github.com/agent-observatory/agent-observatory-go/internal/identity"
	"github.com/agent-observatory/agent-observatory-go/internal/model"
)

type runtimeIdentity struct {
	Mode     string
	UID      *int64
	Username string
}

func OpenForConfig(ctx context.Context, cfg config.Config) (*Store, error) {
	path := filepath.Join(cfg.DataDir, "observatory.db")
	info, err := os.Lstat(path)
	exists := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if exists && !info.Mode().IsRegular() {
		return nil, fmt.Errorf("database must be a regular private file: %s", path)
	}
	if !exists && isDefaultAllUsersDirectory(cfg) {
		if err := snapshotDefaultPersonal(ctx, cfg, path); err != nil {
			return nil, err
		}
		_, err = os.Lstat(path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		exists = err == nil
	}
	if exists {
		run, found, err := readRuntime(ctx, path)
		if err != nil {
			return nil, fmt.Errorf("read database identity: %w", err)
		}
		if !found && (cfg.DataDirExplicit || cfg.CollectionMode == identity.AllUsers) {
			return nil, fmt.Errorf("refusing to adopt a legacy database without runtime identity at %s; use a new data directory", path)
		}
		if found && !runtimeMatches(cfg, run) {
			return nil, fmt.Errorf("database collection mode or effective UID does not match this process (database=%s, user=%s); use the matching mode/UID or a new data directory", run.Mode, run.Username)
		}
	}
	store, err := Open(ctx, cfg.DataDir)
	if err != nil {
		return nil, err
	}
	if err := store.writeRuntime(ctx, cfg); err != nil {
		_ = store.Close()
		return nil, err
	}
	return store, nil
}

func isDefaultAllUsersDirectory(cfg config.Config) bool {
	if cfg.CollectionMode != identity.AllUsers || cfg.DataDirExplicit || cfg.HomeDir == "" || cfg.RunUID == nil || *cfg.RunUID != 0 {
		return false
	}
	canonical := func(path string) string {
		if resolved, err := filepath.EvalSymlinks(path); err == nil {
			path = resolved
		}
		absolute, err := filepath.Abs(path)
		if err != nil {
			return ""
		}
		return absolute
	}
	defaultDir := filepath.Join(cfg.HomeDir, ".agent-observatory-go", "all-users")
	canonicalDefault := canonical(defaultDir)
	return canonicalDefault != "" && canonical(cfg.DataDir) == canonicalDefault
}

func runtimeMatches(cfg config.Config, run runtimeIdentity) bool {
	return run.Mode == cfg.CollectionMode && config.SameUID(run.UID, cfg.RunUID) && (cfg.RunUID != nil || cfg.RunUser == run.Username)
}

func readOnlyOptions(path string) (url.Values, error) {
	params := url.Values{"mode": {"ro"}, "readonly_shm": {"1"}, "_pragma": {"busy_timeout(5000)"}}
	if info, err := os.Stat(path + "-wal"); errors.Is(err, os.ErrNotExist) || (err == nil && info.Size() == 0) {
		params.Set("immutable", "1")
	} else if err != nil {
		return nil, err
	}
	return params, nil
}

func openReadOnlyDB(ctx context.Context, path string, params url.Values) (*sql.DB, error) {
	db, err := sql.Open("sqlite", sqliteURI(path, params))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func readRuntime(ctx context.Context, path string) (runtimeIdentity, bool, error) {
	params, err := readOnlyOptions(path)
	if err != nil {
		return runtimeIdentity{}, false, err
	}
	db, err := openReadOnlyDB(ctx, path, params)
	if err != nil {
		return runtimeIdentity{}, false, err
	}
	defer func() { _ = db.Close() }()
	return readRuntimeDB(ctx, db)
}

func readRuntimeDB(ctx context.Context, db *sql.DB) (runtimeIdentity, bool, error) {
	var exists int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_master WHERE type='table' AND name='app_runtime'`).Scan(&exists); err != nil {
		return runtimeIdentity{}, false, err
	}
	if exists == 0 {
		return runtimeIdentity{}, false, nil
	}
	var run runtimeIdentity
	var uid sql.NullInt64
	err := db.QueryRowContext(ctx, `SELECT collection_mode, run_uid, run_user FROM app_runtime WHERE id=1`).Scan(&run.Mode, &uid, &run.Username)
	if errors.Is(err, sql.ErrNoRows) {
		return run, false, nil
	}
	if err != nil {
		return run, false, err
	}
	run.UID = nullInt64Ptr(uid)
	return run, run.Mode != "" && run.Username != "", nil
}

func (store *Store) writeRuntime(ctx context.Context, cfg config.Config) error {
	now := model.FormatUTC(time.Now())
	_, err := store.writer.ExecContext(ctx, `
		INSERT INTO app_runtime (id, collection_mode, run_uid, run_user, created_at, updated_at)
		VALUES (1, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET collection_mode=excluded.collection_mode,
			run_uid=excluded.run_uid, run_user=excluded.run_user, updated_at=excluded.updated_at
	`, cfg.CollectionMode, cfg.RunUID, cfg.RunUser, now, now)
	if err != nil {
		return fmt.Errorf("write database runtime identity: %w", err)
	}
	return nil
}

func snapshotDefaultPersonal(ctx context.Context, cfg config.Config, target string) error {
	sourcePath := filepath.Join(cfg.HomeDir, ".agent-observatory-go", "observatory.db")
	before, err := os.Lstat(sourcePath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return fmt.Errorf("stat personal database for snapshot: %w", err)
	}
	if !before.Mode().IsRegular() {
		return fmt.Errorf("personal snapshot source must be a regular database: %s", sourcePath)
	}
	temporary, err := os.CreateTemp(cfg.DataDir, ".observatory-migration-*.db")
	if err != nil {
		return err
	}
	temporaryPath := temporary.Name()
	if err := temporary.Close(); err != nil {
		_ = os.Remove(temporaryPath)
		return err
	}
	defer func() {
		for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
			_ = os.Remove(temporaryPath + suffix)
		}
	}()
	params, err := readOnlyOptions(sourcePath)
	if err != nil {
		return err
	}
	source, err := openReadOnlyDB(ctx, sourcePath, params)
	if err != nil {
		return fmt.Errorf("open read-only personal snapshot: %w", err)
	}
	_, vacuumErr := source.ExecContext(ctx, `VACUUM INTO ?`, temporaryPath)
	closeErr := source.Close()
	if vacuumErr != nil {
		return fmt.Errorf("snapshot personal SQLite database: %w", vacuumErr)
	}
	if closeErr != nil {
		return closeErr
	}
	if params.Has("immutable") {
		after, err := os.Stat(sourcePath)
		if err != nil || !os.SameFile(before, after) || before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
			return fmt.Errorf("personal database changed during the cold snapshot; retry migration")
		}
	}
	snapshot, err := openPath(ctx, temporaryPath)
	if err != nil {
		return fmt.Errorf("migrate personal snapshot: %w", err)
	}
	oldRun, found, identityErr := readRuntimeDB(ctx, snapshot.Reader())
	personalCfg := cfg
	personalCfg.CollectionMode = identity.Personal
	if identityErr == nil && found && !runtimeMatches(personalCfg, oldRun) {
		identityErr = fmt.Errorf("root personal database identity does not match this process; refusing automatic snapshot")
	}
	if identityErr == nil {
		identityErr = snapshot.writeRuntime(ctx, cfg)
	}
	closeErr = snapshot.Close()
	if identityErr != nil {
		return identityErr
	}
	if closeErr != nil {
		return closeErr
	}
	verification, err := openReadOnlyDB(ctx, temporaryPath, url.Values{"mode": {"ro"}, "immutable": {"1"}})
	if err != nil {
		return fmt.Errorf("verify migrated snapshot main file: %w", err)
	}
	installedRun, found, verifyErr := readRuntimeDB(ctx, verification)
	closeErr = verification.Close()
	if verifyErr != nil {
		return fmt.Errorf("verify migrated snapshot identity: %w", verifyErr)
	}
	if closeErr != nil {
		return closeErr
	}
	if !found || !runtimeMatches(cfg, installedRun) {
		return fmt.Errorf("migrated snapshot identity was not checkpointed to the main database")
	}
	file, err := os.OpenFile(temporaryPath, os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	syncErr := file.Sync()
	closeErr = file.Close()
	if syncErr != nil {
		return syncErr
	}
	if closeErr != nil {
		return closeErr
	}
	if err := publishSnapshot(temporaryPath, target); err != nil {
		return fmt.Errorf("install migrated snapshot: %w", err)
	}
	return nil
}
