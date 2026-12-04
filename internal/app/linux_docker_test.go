//go:build docker

package app

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/agent-observatory/agent-observatory-go/internal/launcher"
	"github.com/agent-observatory/agent-observatory-go/internal/model"
)

func TestLinuxAllUsersDocker(t *testing.T) {
	architecture := strings.TrimSpace(integrationCommand(t, "docker", "info", "--format", "{{.Architecture}}"))
	goarch := ""
	switch architecture {
	case "aarch64", "arm64":
		goarch = "arm64"
	case "x86_64", "amd64":
		goarch = "amd64"
	default:
		t.Fatalf("unsupported Docker architecture: %s", architecture)
	}
	repository, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "agent-observatory")
	build := exec.Command("go", "build", "-o", binary, "./cmd/agent-observatory")
	build.Dir = repository
	build.Env = append(os.Environ(), "CGO_ENABLED=0", "GOOS=linux", "GOARCH="+goarch)
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build Linux binary: %v\n%s", err, output)
	}
	image := os.Getenv("AGENT_OBS_LINUX_TEST_IMAGE")
	if image == "" {
		image = "ubuntu:24.04"
	}
	container := fmt.Sprintf("agent-observatory-linux-%d", time.Now().UnixNano())
	integrationCommand(t, "docker", "run", "--detach", "--network", "none", "--name", container, "--cap-drop", "DAC_OVERRIDE", "--cap-drop", "DAC_READ_SEARCH", "--entrypoint", "sleep", image, "600")
	t.Cleanup(func() {
		output, err := exec.Command("docker", "rm", "--force", container).CombinedOutput()
		if err != nil {
			t.Errorf("remove test container: %v\n%s", err, output)
		}
	})
	integrationCommand(t, "docker", "cp", binary, container+":/usr/local/bin/agent-observatory")
	dockerRun := func(args ...string) string {
		return integrationCommand(t, "docker", append([]string{"exec", container}, args...)...)
	}
	dockerRun("sh", "-ec", "command -v bash; command -v getent; command -v useradd; chmod 755 /usr/local/bin/agent-observatory")
	dockerRun("sh", "-ec", `
useradd -M -u 11001 -d /home/aobs-alice -s /usr/sbin/nologin aobs-alice
useradd -M -u 11002 -d /opt/aobs-bob-home -s /bin/false aobs-bob
useradd -M -u 11003 -d /home/aobs-alice -s /bin/false aobs-alias
for fixture_home in /root /home/aobs-alice /opt/aobs-bob-home; do
  mkdir -p "$fixture_home/.codex/sessions"
  printf '%s\n' '{"timestamp":"2026-12-04T00:00:00Z","type":"session_meta","payload":{"id":"shared-parent"}}' > "$fixture_home/.codex/sessions/rollout-parent.jsonl"
  printf '%s\n' '{"timestamp":"2026-12-04T00:00:01Z","type":"session_meta","payload":{"id":"shared-child","session_id":"shared-parent"}}' > "$fixture_home/.codex/sessions/rollout-child.jsonl"
done
mkdir -p /opt/aobs-extra /opt/aobs-unknown /opt/aobs-bob-home/.claude/projects
printf '%s\n' '{"role":"user","text":"extra owner"}' > /opt/aobs-extra/extra.jsonl
printf '%s\n' '{"role":"user","text":"unknown owner"}' > /opt/aobs-unknown/unknown.jsonl
chown -R 11001:11001 /home/aobs-alice /opt/aobs-extra
chown -R 11002:11002 /opt/aobs-bob-home
chown 16000:16000 /opt/aobs-unknown
chmod 700 /opt/aobs-bob-home/.claude/projects
chmod 755 /home/aobs-alice /opt/aobs-bob-home
`)
	originalFiles := func() string {
		return dockerRun("sh", "-ec", `find /root/.codex /home/aobs-alice/.codex /opt/aobs-bob-home/.codex /opt/aobs-extra /opt/aobs-unknown -type f -exec sha256sum {} + -exec stat -c '%a %u %g %n' {} + | sort`)
	}
	originalFingerprint := originalFiles()
	aobs := "/usr/local/bin/agent-observatory"
	integrationCommand(t, "docker", "exec", "-e", "HOME=/home/aobs-alice", "-e", "USER=aobs-alice", "-e", "SUDO_USER=aobs-alice", container, aobs, "--port", "0", "--no-open")
	var personal launcher.StatusInfo
	if err := json.Unmarshal([]byte(dockerRun(aobs, "status", "--json")), &personal); err != nil {
		t.Fatal(err)
	}
	if personal.CollectionMode != "personal" || personal.RunUID == nil || *personal.RunUID != 0 || personal.RunUser != "root" || personal.Port == 0 || personal.DataDir != "/root/.agent-observatory-go" {
		t.Fatalf("effective root identity not preserved: %+v", personal)
	}
	readAsUser := func(user string, port int, path string, target any) {
		t.Helper()
		body := integrationCommand(t, "docker", "exec", "--user", user, container, "bash", "-ec", `
exec 3<>/dev/tcp/127.0.0.1/"$1"
printf 'GET %s HTTP/1.0\r\nHost: 127.0.0.1:%s\r\n\r\n' "$2" "$1" >&3
IFS= read -r status <&3
[[ $status == *' 200 '* ]]
while IFS= read -r header <&3 && [[ $header != $'\r' ]]; do :; done
cat <&3`, "bash", strconv.Itoa(port), path)
		if err := json.Unmarshal([]byte(body), target); err != nil {
			t.Fatalf("decode %s: %v\n%s", path, err, body)
		}
	}
	readJSON := func(port int, path string, target any) { readAsUser("0", port, path, target) }
	var personalSessions model.SessionListResult
	integrationWait(t, 15*time.Second, func() bool {
		readJSON(personal.Port, "/api/sessions?include_subagents=true", &personalSessions)
		return len(personalSessions.Sessions) == 2
	})
	for _, session := range personalSessions.Sessions {
		if session.SourceUID == nil || *session.SourceUID != 0 {
			t.Fatalf("root without --all-users collected another account: %+v", session)
		}
	}
	dockerRun("sh", "-ec", "kill -STOP "+strconv.Itoa(personal.PID))
	personalFingerprint := dockerRun("sh", "-ec", `sha256sum /root/.agent-observatory-go/observatory.db /root/.agent-observatory-go/observatory.db-wal /root/.agent-observatory-go/observatory.db-shm`)
	t.Log("personal root mode and port zero verified; migrating a live, frozen WAL snapshot")
	integrationCommand(t, "docker", "exec", "-e", "AGENT_OBS_EXTRA_ROOTS=custom:/opt/aobs-extra,custom:/opt/aobs-unknown", container, aobs, "--all-users", "--port", "19081", "--no-open")
	if after := dockerRun("sh", "-ec", `sha256sum /root/.agent-observatory-go/observatory.db /root/.agent-observatory-go/observatory.db-wal /root/.agent-observatory-go/observatory.db-shm`); after != personalFingerprint {
		t.Fatal("automatic migration changed the source personal DB/WAL/SHM")
	}
	dockerRun("sh", "-ec", "kill -CONT "+strconv.Itoa(personal.PID))
	var all launcher.StatusInfo
	if err := json.Unmarshal([]byte(dockerRun(aobs, "status", "--all-users", "--json")), &all); err != nil {
		t.Fatal(err)
	}
	if all.Port != 19081 || all.CollectionMode != "all-users" || all.RunUID == nil || *all.RunUID != 0 || all.RunUser != "root" || all.DataDir != "/root/.agent-observatory-go/all-users" {
		t.Fatalf("all-users status=%+v", all)
	}
	var users struct {
		Users []model.SessionUser `json:"users"`
	}
	integrationWait(t, 15*time.Second, func() bool {
		readJSON(all.Port, "/api/sessions/users", &users)
		return len(users.Users) == 3 && users.Users[1].SessionCount == 3 && users.Users[2].SessionCount == 2
	})
	expectedCounts := map[int64]int64{0: 2, 11001: 3, 11002: 2}
	for _, user := range users.Users {
		if expectedCounts[user.UID] != user.SessionCount {
			t.Fatalf("directory owner or duplicate-home attribution failed: %+v", users.Users)
		}
	}
	var rootHistory model.SessionListResult
	readJSON(all.Port, "/api/sessions?source_uid=0&include_subagents=true", &rootHistory)
	oldIDs := make(map[string]bool)
	for _, session := range personalSessions.Sessions {
		oldIDs[session.ID] = true
	}
	if len(rootHistory.Sessions) != 2 {
		t.Fatal("root snapshot history missing")
	}
	for _, session := range rootHistory.Sessions {
		if !oldIDs[session.ID] {
			t.Fatal("snapshot changed session IDs")
		}
	}
	var graph model.InsightsAgents
	readJSON(all.Port, "/api/insights/agents?from="+url.QueryEscape("2026-12-03T00:00:00Z")+"&to="+url.QueryEscape("2026-12-05T00:00:00Z"), &graph)
	if len(graph.Nodes) != 6 || len(graph.Edges) != 3 {
		t.Fatalf("duplicate thread IDs crossed accounts: nodes=%d edges=%d", len(graph.Nodes), len(graph.Edges))
	}
	nodes := make(map[string]model.AgentNode)
	for _, node := range graph.Nodes {
		nodes[node.ID] = node
	}
	for _, edge := range graph.Edges {
		parent, parentFound := nodes[edge.SourceNodeID]
		child, childFound := nodes[edge.TargetNodeID]
		if !parentFound || !childFound || parent.SourceUID == nil || child.SourceUID == nil || *parent.SourceUID != *child.SourceUID {
			t.Fatalf("cross-user graph edge: %+v", edge)
		}
	}
	var system struct {
		Components map[string]struct {
			RootErrors []model.RootError `json:"root_errors"`
		} `json:"components"`
	}
	readJSON(all.Port, "/api/system/status", &system)
	rootErrors := system.Components["indexer"].RootErrors
	permissionError, ownerError := false, false
	for _, failure := range rootErrors {
		if failure.UID != nil && *failure.UID == 11002 && failure.Username == "aobs-bob" && failure.Path == "/opt/aobs-bob-home/.claude/projects" && failure.Stage == "discover" {
			permissionError = true
		}
		if failure.UID != nil && *failure.UID == 16000 && failure.Stage == "owner" {
			ownerError = true
		}
	}
	if !permissionError || !ownerError {
		t.Fatalf("structured isolated directory errors missing: %+v", rootErrors)
	}
	for _, args := range [][]string{
		{"--all-users", "--listen", "0.0.0.0:19082", "--no-open"},
		{"--all-users", "--listen", "[::]:19082", "--no-open"},
		{"--port", "0", "--listen", "127.0.0.1:19082", "--no-open"},
	} {
		integrationExit(t, 2, "docker", append([]string{"exec", container, aobs}, args...)...)
	}
	for _, foreground := range []string{"--foreground=true", "--foreground=false"} {
		changeOutput := integrationExit(t, 1, "docker", "exec", container, aobs, foreground, "--all-users", "--port", "19082", "--no-open")
		if !strings.Contains(changeOutput, "stop") {
			t.Fatal("fixed port change did not explain stopping the existing instance")
		}
	}
	integrationExit(t, 1, "docker", "exec", container, aobs, "--all-users", "--port", "19081", "--data-dir", "/var/tmp/aobs-other", "--no-open")
	integrationExit(t, 2, "docker", "exec", "--user", "11001:11001", container, aobs, "--all-users", "--no-open")
	dockerRun("install", "-d", "-o", "11001", "-m", "755", "/var/tmp/foreign-store")
	foreignOutput := integrationExit(t, 1, "docker", "exec", container, aobs, "--all-users", "--data-dir", "/var/tmp/foreign-store", "--no-open")
	if !strings.Contains(foreignOutput, "effective UID") || strings.TrimSpace(dockerRun("stat", "-c", "%a", "/var/tmp/foreign-store")) != "755" {
		t.Fatal("foreign-owned output directory was not refused before mutation")
	}
	var userMeta model.MetaResponse
	readAsUser("11001:11001", all.Port, "/api/meta", &userMeta)
	if userMeta.CollectionMode != "all-users" {
		t.Fatalf("local unauthenticated access was not verified: %+v", userMeta)
	}
	permissions := strings.Fields(dockerRun("sh", "-ec", `stat -c '%a' /root/.agent-observatory-go/all-users /root/.agent-observatory-go/all-users/run /root/.agent-observatory-go/all-users/logs /root/.agent-observatory-go/all-users/observatory.db /root/.agent-observatory-go/all-users/observatory.db-wal /root/.agent-observatory-go/all-users/observatory.db-shm`))
	if strings.Join(permissions, ",") != "700,700,700,600,600,600" {
		t.Fatalf("private directory/database permissions=%v", permissions)
	}
	t.Log("all-users ownership, exact ports, graph isolation, directory errors, and local access verified; waiting for next full account-discovery cycle")
	dockerRun("sh", "-ec", `
useradd -M -u 11004 -d /var/lib/aobs-charlie-home -s /bin/false aobs-charlie
mkdir -p /var/lib/aobs-charlie-home/.codex/sessions
printf '%s\n' '{"timestamp":"2026-12-04T00:00:00Z","type":"session_meta","payload":{"id":"shared-parent"}}' > /var/lib/aobs-charlie-home/.codex/sessions/rollout-parent.jsonl
chmod 755 /var/lib/aobs-charlie-home
chown -R 11004:11004 /var/lib/aobs-charlie-home
`)
	charlieFingerprint := func() string {
		return dockerRun("sh", "-ec", `find /var/lib/aobs-charlie-home/.codex -type f -exec sha256sum {} + -exec stat -c '%a %u %g %n' {} + | sort`)
	}
	charlieBefore := charlieFingerprint()
	integrationWait(t, 75*time.Second, func() bool {
		readJSON(all.Port, "/api/sessions/users", &users)
		for _, user := range users.Users {
			if user.UID == 11004 && user.Username == "aobs-charlie" && user.SessionCount == 1 {
				return true
			}
		}
		return false
	})
	if after := originalFiles(); after != originalFingerprint || charlieFingerprint() != charlieBefore {
		t.Fatal("source session hashes, ownership, or permissions changed")
	}
	dockerRun("sh", "-ec", `
mv /usr/bin/getent /usr/bin/getent-real
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$*" >> /tmp/aobs-getent-args' 'exec /usr/bin/getent-real "$@"' > /usr/bin/getent
chmod 755 /usr/bin/getent
`)
	dockerRun(aobs, "status", "--all-users", "--json")
	dockerRun(aobs, "stop", "--all-users")
	if calls := strings.TrimSpace(dockerRun("cat", "/tmp/aobs-getent-args")); calls != "passwd 0\npasswd 0" {
		t.Fatalf("unexpected status/stop account lookups: %q", calls)
	}
	dockerRun(aobs, "stop")
	t.Log("new account discovered on the next full cycle; source hashes/permissions preserved; status/stop only resolved UID zero")
}

func integrationCommand(t *testing.T, executable string, args ...string) string {
	t.Helper()
	command := exec.Command(executable, args...)
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("%s %v: %v\n%s", executable, args, err, output)
	}
	return string(output)
}

func integrationExit(t *testing.T, expected int, executable string, args ...string) string {
	t.Helper()
	output, err := exec.Command(executable, args...).CombinedOutput()
	exitError, ok := err.(*exec.ExitError)
	if !ok || exitError.ExitCode() != expected {
		t.Fatalf("%s %v: expected exit %d, err=%v\n%s", executable, args, expected, err, output)
	}
	return string(output)
}

func integrationWait(t *testing.T, timeout time.Duration, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(time.Second)
	}
	t.Fatalf("integration condition did not become true within %s", timeout)
}
