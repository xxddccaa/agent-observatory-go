package storage

import (
	"context"
	"database/sql"
	"fmt"
)

type UnownedSource struct {
	ID        string
	Identity  string
	Path      string
	IsSession bool
	UID       *int64
	User      *string
}

func (store *Store) ListUnownedSources(ctx context.Context, hasUID bool) ([]UnownedSource, error) {
	missing := `source_user IS NULL`
	if hasUID {
		missing += ` OR source_uid IS NULL`
	}
	rows, err := store.reader.QueryContext(ctx, `
		SELECT id, source_identity, coalesce(rollout_real_path, source_path, rollout_path, ''), 1, source_uid, source_user
		FROM agent_sessions WHERE `+missing+`
		UNION ALL
		SELECT id, source_identity, source_path, 0, source_uid, source_user
		FROM local_data_sources WHERE `+missing)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	sources := []UnownedSource{}
	for rows.Next() {
		var source UnownedSource
		var uid sql.NullInt64
		var username sql.NullString
		if err := rows.Scan(&source.ID, &source.Identity, &source.Path, &source.IsSession, &uid, &username); err != nil {
			return nil, err
		}
		source.UID = nullInt64Ptr(uid)
		source.User = nullStrPtr(username)
		sources = append(sources, source)
	}
	return sources, rows.Err()
}

func (store *Store) SetSourceOwnerTx(ctx context.Context, tx *sql.Tx, source UnownedSource, uid *int64, username string) error {
	table := "local_data_sources"
	if source.IsSession {
		table = "agent_sessions"
	}
	_, err := tx.ExecContext(ctx, fmt.Sprintf(`UPDATE %s SET source_uid=coalesce(source_uid, ?), source_user=coalesce(source_user, ?) WHERE id=? AND (source_uid IS NULL OR source_uid=?) AND (source_user IS NULL OR source_user=?)`, table), uid, username, source.ID, uid, username)
	return err
}

func (store *Store) DeleteSourceThreadEdgesTx(ctx context.Context, tx *sql.Tx, sourceID string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM thread_edges WHERE source_id=?`, sourceID)
	return err
}

func (store *Store) LocalSourceIDByPathTx(ctx context.Context, tx *sql.Tx, path string) (string, error) {
	var sourceID string
	err := tx.QueryRowContext(ctx, `SELECT id FROM local_data_sources WHERE source_path=?`, path).Scan(&sourceID)
	return sourceID, err
}
