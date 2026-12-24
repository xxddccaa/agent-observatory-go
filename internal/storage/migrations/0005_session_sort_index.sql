-- Expression indexes for History session ordering and time-range filtering.
CREATE INDEX IF NOT EXISTS idx_agent_sessions_sort_activity
    ON agent_sessions (coalesce(last_activity_at, end_time, start_time, updated_at) DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_source_uid_sort_activity
    ON agent_sessions (source_uid, coalesce(last_activity_at, end_time, start_time, updated_at) DESC, id DESC);
