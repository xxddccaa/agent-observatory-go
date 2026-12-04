package config

import (
	"net"
	"testing"

	"github.com/agent-observatory/agent-observatory-go/internal/identity"
)

func TestExplicitPortReplacesOnlyPortAndDisablesFallback(t *testing.T) {
	for _, test := range []struct {
		port int
		want string
	}{{0, "[::1]:0"}, {65535, "[::1]:65535"}} {
		cfg := Config{ListenAddr: "[::1]:8125"}
		if err := cfg.SetPort(test.port); err != nil {
			t.Fatal(err)
		}
		if cfg.ListenAddr != test.want || !cfg.NoPortFallback {
			t.Fatalf("port %d: %+v", test.port, cfg)
		}
	}
	for _, port := range []int{-1, 65536} {
		cfg := Config{ListenAddr: DefaultListenAddr}
		if cfg.SetPort(port) == nil {
			t.Fatalf("accepted port %d", port)
		}
	}
}

func TestAllUsersPlatformUIDAndLoopbackValidation(t *testing.T) {
	rootUID, userUID := int64(0), int64(1001)
	for _, test := range []struct {
		platform string
		uid      *int64
		listen   string
		valid    bool
	}{
		{"linux", &rootUID, "127.0.0.1:8125", true},
		{"linux", &rootUID, "[::1]:0", true},
		{"linux", &userUID, "127.0.0.1:8125", false},
		{"darwin", &rootUID, "127.0.0.1:8125", false},
		{"windows", nil, "127.0.0.1:8125", false},
		{"linux", &rootUID, "0.0.0.0:8125", false},
		{"linux", &rootUID, "[::]:8125", false},
		{"linux", &rootUID, "example.org:8125", false},
	} {
		cfg := Config{CollectionMode: identity.AllUsers, RunUID: test.uid, ListenAddr: test.listen}
		if err := cfg.validateMode(test.platform, true); (err == nil) != test.valid {
			t.Fatalf("%+v: err=%v", test, err)
		}
	}
}

func TestAllUsersValidatesActualBoundIP(t *testing.T) {
	cfg := Config{CollectionMode: identity.AllUsers, ListenAddr: "localhost:0"}
	for _, test := range []struct {
		ip    string
		valid bool
	}{{"127.0.0.1", true}, {"::1", true}, {"0.0.0.0", false}, {"::", false}, {"192.0.2.1", false}} {
		address := &net.TCPAddr{IP: net.ParseIP(test.ip), Port: 12345}
		if err := cfg.ValidateBoundAddress(address); (err == nil) != test.valid {
			t.Fatalf("bound IP=%s err=%v", test.ip, err)
		}
	}
	if cfg.ValidateBoundAddress(nil) == nil {
		t.Fatal("unconfirmed bound address accepted")
	}
}
