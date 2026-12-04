package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/agent-observatory/agent-observatory-go/internal/model"
)

func TestSessionUsersUIDValidationAndFilteredPagination(t *testing.T) {
	server := newTestServer(t)
	for _, record := range []struct {
		id       string
		uid      any
		username any
	}{
		{"a", 0, "root"}, {"b", 1001, "alice"}, {"c", 1001, "alice"}, {"d", nil, nil},
	} {
		if _, err := server.store.Writer().Exec(`INSERT INTO agent_sessions (id, source_identity, thread_id, source_uid, source_user, created_at, updated_at) VALUES (?, ?, 'shared', ?, ?, '2026-12-04T00:00:00.000000Z', '2026-12-04T00:00:00.000000Z')`, record.id, record.id, record.uid, record.username); err != nil {
			t.Fatal(err)
		}
	}
	request := func(path string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8125"+path, nil))
		return recorder
	}
	usersResponse := request("/api/sessions/users")
	var users struct {
		Users []model.SessionUser `json:"users"`
	}
	if usersResponse.Code != 200 || json.Unmarshal(usersResponse.Body.Bytes(), &users) != nil || len(users.Users) != 2 {
		t.Fatalf("users: code=%d body=%s", usersResponse.Code, usersResponse.Body.String())
	}
	if users.Users[0].UID != 0 || users.Users[1].UID != 1001 || users.Users[1].SessionCount != 2 {
		t.Fatalf("users = %+v", users.Users)
	}
	for _, value := range []string{"", "-1", "1.5", "alice", "%zz", "4294967296", "1&source_uid=2"} {
		if response := request("/api/sessions?source_uid=" + value); response.Code != 400 {
			t.Fatalf("UID %q accepted: code=%d body=%s", value, response.Code, response.Body.String())
		}
	}
	first := request("/api/sessions?source_uid=1001&limit=1")
	var page model.SessionListResult
	if err := json.Unmarshal(first.Body.Bytes(), &page); err != nil || len(page.Sessions) != 1 || page.NextCursor == nil {
		t.Fatalf("first page: %s err=%v", first.Body.String(), err)
	}
	if page.Sessions[0].SourceUID == nil || *page.Sessions[0].SourceUID != 1001 || page.Sessions[0].SourceUser == nil || *page.Sessions[0].SourceUser != "alice" {
		t.Fatalf("owner missing from list: %+v", page.Sessions[0])
	}
	firstID := page.Sessions[0].ID
	second := request("/api/sessions?source_uid=1001&limit=1&cursor=" + *page.NextCursor)
	if err := json.Unmarshal(second.Body.Bytes(), &page); err != nil || len(page.Sessions) != 1 || page.NextCursor != nil || page.Sessions[0].ID == firstID || page.Sessions[0].SourceUID == nil || *page.Sessions[0].SourceUID != 1001 {
		t.Fatalf("second page: %s err=%v", second.Body.String(), err)
	}
	detail := request("/api/sessions/" + firstID)
	var session model.SessionDetail
	if err := json.Unmarshal(detail.Body.Bytes(), &session); err != nil || session.SourceUID == nil || *session.SourceUID != 1001 {
		t.Fatalf("owner missing from detail: %s err=%v", detail.Body.String(), err)
	}
	unknown := request("/api/sessions/d")
	if err := json.Unmarshal(unknown.Body.Bytes(), &session); err != nil || session.SourceUID != nil || session.SourceUser != nil {
		t.Fatalf("unknown owner not NULL: %s err=%v", unknown.Body.String(), err)
	}
}
