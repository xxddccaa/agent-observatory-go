package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/agent-observatory/agent-observatory-go/internal/adapters"
	"github.com/agent-observatory/agent-observatory-go/internal/config"
	"github.com/agent-observatory/agent-observatory-go/internal/indexer"
	"github.com/agent-observatory/agent-observatory-go/internal/model"
	"github.com/agent-observatory/agent-observatory-go/internal/storage"
	"github.com/agent-observatory/agent-observatory-go/internal/webui"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	dir := t.TempDir()
	store, err := storage.Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("storage.Open() error = %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	webFS, err := webui.FS()
	if err != nil {
		t.Fatalf("webui.FS() error = %v", err)
	}
	cfg := config.Config{
		DataDir:     dir,
		ListenAddr:  config.DefaultListenAddr,
		Environment: "test",
	}
	return NewServer(cfg, store, nil, webFS)
}

func TestMetaAndHealthEndpoints(t *testing.T) {
	srv := newTestServer(t)

	for _, path := range []string{"/api/meta", "/api/health/live", "/api/health/ready"} {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+path, nil)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", path, rec.Code)
		}
		if got := rec.Header().Get(ServiceHeaderName); got != ServiceHeaderValue {
			t.Fatalf("%s %s = %q, want %q", path, ServiceHeaderName, got, ServiceHeaderValue)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s Cache-Control = %q, want no-store", path, got)
		}
	}

	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/api/meta", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	var meta model.MetaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &meta); err != nil {
		t.Fatalf("decode meta json: %v", err)
	}
	if meta.App != config.AppName || len(meta.DataDirHash) != 16 {
		t.Fatalf("unexpected meta payload: %+v", meta)
	}
}

func TestHostAllowlistAndCSRFAccessGuard(t *testing.T) {
	srv := newTestServer(t)

	// DNS rebinding attempt via unexpected Host must be rejected.
	req := httptest.NewRequest(http.MethodGet, "http://evil.example:8125/api/meta", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("evil Host status = %d, want 403", rec.Code)
	}

	// Cross-origin POST must be rejected even on 127.0.0.1.
	csrfReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8125/api/meta", strings.NewReader("{}"))
	csrfReq.Header.Set("Origin", "http://evil.example")
	csrfRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(csrfRec, csrfReq)
	if csrfRec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin POST status = %d, want 403", csrfRec.Code)
	}

	// Embedded SPA HTML renders on "/" and unknown non-API routes without 301 loop.
	spaReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/history/123", nil)
	spaRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(spaRec, spaReq)
	if spaRec.Code != http.StatusOK || !strings.Contains(spaRec.Body.String(), "Agent Observatory") {
		t.Fatalf("SPA fallback code=%d body=%q", spaRec.Code, spaRec.Body.String())
	}

	// Unknown /api/* returns JSON ErrorEnvelope 404, not SPA HTML.
	api404Req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/api/nonexistent", nil)
	api404Rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(api404Rec, api404Req)
	if api404Rec.Code != http.StatusNotFound {
		t.Fatalf("unknown /api/ status = %d, want 404", api404Rec.Code)
	}
}

func TestV1EndpointsWithIndexedDataAndSecretRedaction(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	if err := config.EnsureDirs(dataDir); err != nil {
		t.Fatal(err)
	}
	store, err := storage.Open(ctx, dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	projDir := filepath.Join(t.TempDir(), "repo-api")
	if err := os.MkdirAll(filepath.Join(projDir, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	codexDir := filepath.Join(t.TempDir(), "codex")
	if err := os.MkdirAll(codexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	tsNow := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	secretKey := "sk-1234567890abcdefghijklmnop"
	rollout := strings.Join([]string{
		`{"timestamp":"` + tsNow + `","type":"session_meta","payload":{"id":"thr-api","cwd":"` + filepath.ToSlash(projDir) + `"}}`,
		`{"timestamp":"` + tsNow + `","type":"event_msg","payload":{"type":"task_started"}}`,
		`{"timestamp":"` + tsNow + `","type":"event_msg","payload":{"type":"user_message","message":"Use key ` + secretKey + `"}}`,
		`{"timestamp":"` + tsNow + `","type":"response_item","payload":{"type":"function_call","call_id":"call-api","name":"exec_command","arguments":"{\"cmd\":\"echo ` + secretKey + `\"}"}}`,
		`{"timestamp":"` + tsNow + `","type":"response_item","payload":{"type":"function_call_output","call_id":"call-api","output":"Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456"}}`,
		`{"timestamp":"` + tsNow + `","type":"event_msg","payload":{"type":"agent_message","message":"Done"}}`,
		`{"timestamp":"` + tsNow + `","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15},"last_token_usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15}}}}`,
		`{"timestamp":"` + tsNow + `","type":"event_msg","payload":{"type":"task_complete"}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(filepath.Join(codexDir, "rollout-api.jsonl"), []byte(rollout), 0o644); err != nil {
		t.Fatal(err)
	}

	idx := indexer.New(store, indexer.Options{
		CustomAdapters: []adapters.Adapter{adapters.NewCodexAdapter(codexDir)},
	})
	if _, err := idx.RunOnce(ctx, true); err != nil {
		t.Fatal(err)
	}

	// Write a log entry containing a secret to verify /api/system/logs redaction.
	logFile := filepath.Join(dataDir, "logs", "observatory.log")
	if err := os.WriteFile(logFile, []byte("started with key "+secretKey+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	webFS, _ := webui.FS()
	srv := NewServer(config.Config{DataDir: dataDir, ListenAddr: config.DefaultListenAddr, Environment: "test"}, store, idx, webFS)

	getJSON := func(path string, wantCode int) []byte {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+path, nil)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != wantCode {
			t.Fatalf("GET %s = %d, want %d: %s", path, rec.Code, wantCode, rec.Body.String())
		}
		return rec.Body.Bytes()
	}

	var listRes model.SessionListResult
	if err := json.Unmarshal(getJSON("/api/sessions", http.StatusOK), &listRes); err != nil || len(listRes.Sessions) != 1 {
		t.Fatalf("GET /api/sessions unexpected: %+v, err=%v", listRes, err)
	}
	sessID := listRes.Sessions[0].ID

	// Verify messages, events, tools, export, and system logs redact secrets while DB retains raw JSON.
	for _, path := range []string{
		"/api/sessions/" + sessID,
		"/api/sessions/" + sessID + "/messages",
		"/api/sessions/" + sessID + "/events",
		"/api/sessions/" + sessID + "/turns",
		"/api/sessions/" + sessID + "/tools",
		"/api/sessions/" + sessID + "/search?q=Bearer",
		"/api/sessions/" + sessID + "/export?format=markdown",
		"/api/sessions/" + sessID + "/export?format=json",
		"/api/insights/sessions/" + sessID + "/timeline",
		"/api/system/status",
		"/api/system/logs",
	} {
		body := string(getJSON(path, http.StatusOK))
		if strings.Contains(body, secretKey) || strings.Contains(body, "eyJhbGciOiJIUzI1NiJ9.abcdef123456") {
			t.Fatalf("secret leaked in response for %s: %s", path, body)
		}
	}

	var projects model.ProjectsPage
	if err := json.Unmarshal(getJSON("/api/projects?range=all", http.StatusOK), &projects); err != nil || projects.Total != 1 {
		t.Fatalf("GET /api/projects unexpected: %+v, err=%v", projects, err)
	}
	projID := projects.Items[0].ID
	_ = getJSON("/api/projects/"+projID, http.StatusOK)
	_ = getJSON("/api/projects/"+projID+"/timeseries?range=day", http.StatusOK)

	for _, path := range []string{
		"/api/insights/overview",
		"/api/insights/timeseries",
		"/api/insights/latency",
		"/api/insights/tools",
		"/api/insights/skills",
		"/api/insights/agents",
		"/api/insights/sources",
		"/api/insights/evidence",
		"/api/insights/export?format=csv",
		"/api/insights/export?format=json",
	} {
		_ = getJSON(path, http.StatusOK)
	}

	// Verify 404 and 400 error envelopes.
	_ = getJSON("/api/sessions/does-not-exist", http.StatusNotFound)
	_ = getJSON("/api/sessions/"+sessID+"/export?format=xml", http.StatusBadRequest)
	_ = getJSON("/api/projects/does-not-exist", http.StatusNotFound)

	// Verify since filter accepts valid RFC3339 timestamps and rejects malformed ones.
	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	future := time.Now().UTC().Add(time.Hour).Format(time.RFC3339)
	var sincePast model.SessionListResult
	if err := json.Unmarshal(getJSON("/api/sessions?since="+past, http.StatusOK), &sincePast); err != nil || len(sincePast.Sessions) != 1 {
		t.Fatalf("GET /api/sessions?since=past unexpected: %+v err=%v", sincePast, err)
	}
	var sinceFuture model.SessionListResult
	if err := json.Unmarshal(getJSON("/api/sessions?since="+future, http.StatusOK), &sinceFuture); err != nil || len(sinceFuture.Sessions) != 0 {
		t.Fatalf("GET /api/sessions?since=future unexpected: %+v err=%v", sinceFuture, err)
	}
	_ = getJSON("/api/sessions?since=not-a-date", http.StatusBadRequest)
	_ = getJSON("/api/sessions?since="+past+"&since="+future, http.StatusBadRequest)
}

func TestEmbeddedStaticAssetCachingAndETag304(t *testing.T) {
	srv := newTestServer(t)

	// Entry HTML should revalidate with no-cache + ETag and honor If-None-Match.
	indexReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/", nil)
	indexRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(indexRec, indexReq)
	if indexRec.Code != http.StatusOK {
		t.Fatalf("GET / status = %d, want 200", indexRec.Code)
	}
	if got := indexRec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("GET / Cache-Control = %q, want no-cache", got)
	}
	indexETag := indexRec.Header().Get("ETag")
	if indexETag == "" {
		t.Fatal("GET / missing ETag header")
	}

	indexReval := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/", nil)
	indexReval.Header.Set("If-None-Match", indexETag)
	indexRevalRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(indexRevalRec, indexReval)
	if indexRevalRec.Code != http.StatusNotModified || indexRevalRec.Body.Len() != 0 {
		t.Fatalf("GET / conditional status=%d bodyLen=%d, want 304 empty", indexRevalRec.Code, indexRevalRec.Body.Len())
	}

	// Hashed JS bundle under /assets/ should be immutable and return 304 even when gzip weakened the ETag.
	webFS, err := webui.FS()
	if err != nil {
		t.Fatal(err)
	}
	entries, err := fs.ReadDir(webFS, "assets")
	if err != nil {
		t.Fatal(err)
	}
	var assetPath string
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".js") {
			if info, err := entry.Info(); err == nil && info.Size() >= minGzipLength {
				assetPath = "/assets/" + entry.Name()
				break
			}
		}
	}
	if assetPath == "" {
		t.Fatal("no large embedded JS asset found")
	}

	assetReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+assetPath, nil)
	assetReq.Header.Set("Accept-Encoding", "gzip")
	assetRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(assetRec, assetReq)
	if assetRec.Code != http.StatusOK {
		t.Fatalf("GET %s status = %d, want 200", assetPath, assetRec.Code)
	}
	if got := assetRec.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
		t.Fatalf("GET %s Cache-Control = %q, want immutable", assetPath, got)
	}
	if got := assetRec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("GET %s Content-Encoding = %q, want gzip", assetPath, got)
	}
	assetETag := assetRec.Header().Get("ETag")
	if !strings.HasPrefix(assetETag, "W/") {
		t.Fatalf("GET %s gzipped ETag = %q, want weak ETag", assetPath, assetETag)
	}

	assetReval := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+assetPath, nil)
	assetReval.Header.Set("Accept-Encoding", "gzip")
	assetReval.Header.Set("If-None-Match", assetETag)
	assetRevalRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(assetRevalRec, assetReval)
	if assetRevalRec.Code != http.StatusNotModified || assetRevalRec.Body.Len() != 0 {
		t.Fatalf("GET %s conditional status=%d bodyLen=%d, want 304 empty", assetPath, assetRevalRec.Code, assetRevalRec.Body.Len())
	}
}

func TestTranscriptRenderingHandlesEmptyAgentAndRole(t *testing.T) {
	sess := model.SessionDetail{
		ID:       "s-empty",
		ThreadID: "thr-empty",
		Agent:    "",
	}
	msg := model.Message{
		ID:      "m1",
		Role:    "",
		Channel: "final",
		Text:    "hello sk-1234567890abcdefghijklmnop",
	}
	items := []transcriptItem{{msg: &msg}}

	textOut := renderTranscriptText(sess, items)
	if !strings.Contains(textOut, "Agent session thr-empty") || !strings.Contains(textOut, "MESSAGE:") {
		t.Fatalf("unexpected text export: %s", textOut)
	}
	if strings.Contains(textOut, "sk-1234567890abcdefghijklmnop") {
		t.Fatalf("secret leaked in text export: %s", textOut)
	}

	mdOut := renderTranscriptMarkdown(sess, items)
	if !strings.Contains(mdOut, "# Agent session `thr-empty`") || !strings.Contains(mdOut, "## Message") {
		t.Fatalf("unexpected markdown export: %s", mdOut)
	}
	if strings.Contains(mdOut, "sk-1234567890abcdefghijklmnop") {
		t.Fatalf("secret leaked in markdown export: %s", mdOut)
	}

	// Non-ASCII Agent and Role must capitalize by UTF-8 rune without splitting multi-byte sequences.
	unicodeSess := model.SessionDetail{ID: "s-utf8", ThreadID: "thr-utf8", Agent: "élan"}
	unicodeMsg := model.Message{ID: "m2", Role: "中文角色", Channel: "final", Text: "ok"}
	unicodeText := renderTranscriptText(unicodeSess, []transcriptItem{{msg: &unicodeMsg}})
	if !strings.Contains(unicodeText, "Élan session thr-utf8") || !strings.Contains(unicodeText, "中文角色:") {
		t.Fatalf("unexpected unicode text export: %s", unicodeText)
	}
}

func TestSessionMessagesRedactionDeduplication(t *testing.T) {
	ctx := context.Background()
	srv := newTestServer(t)

	ts := model.FormatUTC(time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC))
	sameSecret := "sk-11111111112222222222333333"
	diffSecretMD := "sk-44444444445555555555666666"
	diffSecretCopy := "sk-77777777778888888888999999"
	sameText := "shared " + sameSecret
	diffMD := "markdown " + diffSecretMD

	if err := srv.store.WithWriterTx(ctx, func(tx *sql.Tx) error {
		if err := srv.store.UpsertSessionTx(ctx, tx, model.AgentSession{
			ID:             "sess-redact",
			Agent:          "",
			SourceKind:     "codex_jsonl",
			SourceIdentity: "sha256:redact",
			ThreadID:       "thr-redact",
			ParserVersion:  "1",
			IndexStatus:    "indexed",
			CreatedAt:      ts,
			UpdatedAt:      ts,
		}); err != nil {
			return err
		}
		return srv.store.ReplaceSessionProjectionTx(ctx, tx, "sess-redact", storage.SessionProjection{
			Messages: []model.Message{
				{
					ID:           "m-same",
					Role:         "assistant",
					Channel:      "final",
					Sequence:     0,
					Text:         sameText,
					MarkdownText: &sameText,
					CopyText:     sameText,
					IsVisible:    true,
					CreatedAt:    ts,
				},
				{
					ID:           "m-diff",
					Role:         "assistant",
					Channel:      "final",
					Sequence:     1,
					Text:         "plain " + sameSecret,
					MarkdownText: &diffMD,
					CopyText:     "copy " + diffSecretCopy,
					IsVisible:    true,
					CreatedAt:    ts,
				},
			},
		})
	}); err != nil {
		t.Fatalf("seed redact session: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/api/sessions/sess-redact/messages", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET messages status = %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, secret := range []string{sameSecret, diffSecretMD, diffSecretCopy} {
		if strings.Contains(body, secret) {
			t.Fatalf("secret %s leaked in response: %s", secret, body)
		}
	}

	// Empty agent export filename must fall back cleanly instead of leading hyphen.
	expReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125/api/sessions/sess-redact/export?format=text", nil)
	expRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(expRec, expReq)
	if expRec.Code != http.StatusOK {
		t.Fatalf("GET export status = %d: %s", expRec.Code, expRec.Body.String())
	}
	var exported map[string]string
	if err := json.Unmarshal(expRec.Body.Bytes(), &exported); err != nil {
		t.Fatal(err)
	}
	if exported["filename"] != "agent-thr-redact.txt" {
		t.Fatalf("export filename = %q, want agent-thr-redact.txt", exported["filename"])
	}
}
