ALTER TABLE agent_sessions ADD COLUMN source_uid INTEGER CHECK (source_uid IS NULL OR source_uid >= 0);
ALTER TABLE agent_sessions ADD COLUMN source_user TEXT;
ALTER TABLE local_data_sources ADD COLUMN source_uid INTEGER CHECK (source_uid IS NULL OR source_uid >= 0);
ALTER TABLE local_data_sources ADD COLUMN source_user TEXT;

CREATE TABLE app_runtime (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    collection_mode TEXT NOT NULL CHECK (collection_mode IN ('personal', 'all-users')),
    run_uid INTEGER CHECK (run_uid IS NULL OR run_uid >= 0),
    run_user TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_agent_sessions_source_uid_activity ON agent_sessions (source_uid, last_activity_at, id);
CREATE INDEX idx_agent_sessions_owner_thread ON agent_sessions (source_uid, agent, thread_id);
CREATE INDEX idx_local_data_sources_source_uid ON local_data_sources (source_uid);

CREATE TABLE thread_edges_owned (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES local_data_sources(id) ON DELETE CASCADE,
    parent_thread_id TEXT NOT NULL,
    child_thread_id TEXT NOT NULL,
    status TEXT NOT NULL,
    event_time TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    UNIQUE (source_id, parent_thread_id, child_thread_id)
);

INSERT INTO thread_edges_owned SELECT * FROM thread_edges;
DROP TABLE thread_edges;
ALTER TABLE thread_edges_owned RENAME TO thread_edges;
CREATE INDEX idx_thread_edges_source_id ON thread_edges (source_id);
CREATE INDEX idx_thread_edges_parent_thread_id ON thread_edges (parent_thread_id);
CREATE INDEX idx_thread_edges_child_thread_id ON thread_edges (child_thread_id);

INSERT INTO local_data_sources (
    id, agent, source_kind, source_identity, source_path, source_format, parser_version,
    status, record_count, byte_size, coverage_started_at, coverage_ended_at,
    last_attempt_at, last_success_at, cursor_json, fingerprint_json, created_at, updated_at
)
SELECT 'source-' || s.id, s.agent, s.source_kind, s.source_identity,
       coalesce(nullif(s.rollout_real_path, ''), cp.real_path), s.source_format, s.parser_version,
       s.index_status, (SELECT count(*) FROM agent_events ev WHERE ev.agent_session_id = s.id),
       s.file_size, s.start_time, s.last_activity_at, cp.last_attempt_at, cp.last_success_at,
       coalesce(cp.cursor_json, '{}'), coalesce(cp.fingerprint_json, '{}'), s.created_at, s.updated_at
FROM agent_sessions s LEFT JOIN index_checkpoints cp ON cp.agent_session_id = s.id
WHERE coalesce(nullif(s.rollout_real_path, ''), cp.real_path, '') != ''
ON CONFLICT DO NOTHING;

INSERT INTO thread_edges (id, source_id, parent_thread_id, child_thread_id, status, event_time, created_at)
SELECT 'rollout-edge:' || ds.id, ds.id, s.parent_session_id, s.thread_id, 'observed', s.start_time, s.created_at
FROM agent_sessions s JOIN local_data_sources ds ON ds.source_identity = s.source_identity AND ds.agent = s.agent
WHERE s.parent_session_id != '' AND s.thread_id != ''
ON CONFLICT(source_id, parent_thread_id, child_thread_id) DO NOTHING;
