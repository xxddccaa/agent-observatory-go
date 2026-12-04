package config

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/agent-observatory/agent-observatory-go/internal/identity"
)

// Version is overridden at release build time via -ldflags.
var Version = "0.1.0-dev"

const (
	AppName           = "agent-observatory"
	DefaultListenAddr = "127.0.0.1:8125"
	DefaultPollMillis = 2000
)

type Config struct {
	DataDir          string
	ListenAddr       string
	AllowedHosts     []string
	ExtraRoots       map[string][]string
	Environment      string
	Foreground       bool
	NoOpen           bool
	DataDirExplicit  bool
	CollectionMode   string
	RunUID           *int64
	RunUser          string
	HomeDir          string
	NoPortFallback   bool
	IdentityWarnings []string
}

func DefaultDataDir() (string, error) {
	if runtime.GOOS == "windows" {
		if base := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); base != "" {
			return filepath.Join(base, "agent-observatory-go"), nil
		}
		dir, err := os.UserConfigDir()
		if err != nil {
			return "", fmt.Errorf("resolve user config dir: %w", err)
		}
		return filepath.Join(dir, "agent-observatory-go"), nil
	}
	account, _, err := identity.Current(context.Background())
	if err != nil {
		return "", fmt.Errorf("resolve user home dir: %w", err)
	}
	return filepath.Join(account.Home, ".agent-observatory-go"), nil
}

func LoadFromEnv() (Config, error) {
	account, warnings, err := identity.Current(context.Background())
	if err != nil {
		return Config{}, err
	}
	dataDir := strings.TrimSpace(os.Getenv("AGENT_OBS_HOME"))
	explicitDir := dataDir != ""
	if dataDir == "" {
		if runtime.GOOS == "windows" {
			dataDir, err = DefaultDataDir()
			if err != nil {
				return Config{}, err
			}
		} else {
			dataDir = filepath.Join(account.Home, ".agent-observatory-go")
		}
	}
	absDir, err := filepath.Abs(dataDir)
	if err == nil {
		dataDir = absDir
	}

	listenAddr := strings.TrimSpace(os.Getenv("AGENT_OBS_LISTEN"))
	if listenAddr == "" {
		host := strings.TrimSpace(os.Getenv("AGENT_OBS_HOST"))
		port := strings.TrimSpace(os.Getenv("AGENT_OBS_PORT"))
		if host != "" || port != "" {
			if host == "" {
				host = "127.0.0.1"
			}
			if port == "" {
				port = "8125"
			}
			listenAddr = net.JoinHostPort(host, port)
		} else {
			listenAddr = DefaultListenAddr
		}
	}

	env := strings.TrimSpace(os.Getenv("AGENT_OBS_ENVIRONMENT"))
	if env == "" {
		env = "production"
	}

	return Config{
		DataDir:          dataDir,
		ListenAddr:       listenAddr,
		AllowedHosts:     SplitCSV(os.Getenv("AGENT_OBS_ALLOWED_HOSTS")),
		ExtraRoots:       ParseExtraRoots(os.Getenv("AGENT_OBS_EXTRA_ROOTS")),
		Environment:      env,
		DataDirExplicit:  explicitDir,
		CollectionMode:   identity.Personal,
		RunUID:           account.UID,
		RunUser:          account.Username,
		HomeDir:          account.Home,
		IdentityWarnings: warnings,
	}, nil
}

func (cfg *Config) ResolveMode(allUsers, startup bool) error {
	cfg.CollectionMode = identity.Personal
	if allUsers {
		cfg.CollectionMode = identity.AllUsers
	}
	if err := cfg.validateMode(runtime.GOOS, startup); err != nil {
		return err
	}
	if allUsers && !cfg.DataDirExplicit {
		cfg.DataDir = filepath.Join(cfg.HomeDir, ".agent-observatory-go", "all-users")
	}
	absolute, err := filepath.Abs(cfg.DataDir)
	if err != nil {
		return fmt.Errorf("resolve data directory: %w", err)
	}
	cfg.DataDir = absolute
	if resolved, err := filepath.EvalSymlinks(absolute); err == nil {
		cfg.DataDir = resolved
	}
	return nil
}

func (cfg Config) validateMode(platform string, startup bool) error {
	if cfg.CollectionMode == identity.AllUsers {
		if platform != "linux" {
			return fmt.Errorf("--all-users is only supported on Linux")
		}
		if cfg.RunUID == nil || *cfg.RunUID != 0 {
			return fmt.Errorf("--all-users requires effective UID 0 (root)")
		}
	}
	if !startup {
		return nil
	}
	host, port, err := net.SplitHostPort(cfg.ListenAddr)
	if err != nil {
		return fmt.Errorf("invalid listen address %q: %w", cfg.ListenAddr, err)
	}
	number, err := strconv.Atoi(port)
	if err != nil || number < 0 || number > 65535 {
		return fmt.Errorf("invalid listen port in %q", cfg.ListenAddr)
	}
	if cfg.CollectionMode == identity.AllUsers {
		ip := net.ParseIP(host)
		if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return fmt.Errorf("--all-users requires a loopback listen address, got %q", cfg.ListenAddr)
		}
	}
	return nil
}

func (cfg *Config) SetPort(port int) error {
	if port < 0 || port > 65535 {
		return fmt.Errorf("--port must be between 0 and 65535")
	}
	host, _, err := net.SplitHostPort(cfg.ListenAddr)
	if err != nil {
		return fmt.Errorf("invalid listen address %q: %w", cfg.ListenAddr, err)
	}
	cfg.ListenAddr = net.JoinHostPort(host, strconv.Itoa(port))
	cfg.NoPortFallback = true
	return nil
}

func (cfg Config) ValidateBoundAddress(address net.Addr) error {
	if cfg.CollectionMode != identity.AllUsers {
		return nil
	}
	tcpAddress, valid := address.(*net.TCPAddr)
	if !valid || tcpAddress == nil || !tcpAddress.IP.IsLoopback() {
		return fmt.Errorf("--all-users requires the actual bound address to be loopback, got %v", address)
	}
	return nil
}

func (cfg Config) Account() identity.Account {
	return identity.Account{UID: cfg.RunUID, Username: cfg.RunUser, Home: cfg.HomeDir}
}

func SameUID(first, second *int64) bool {
	if first == nil || second == nil {
		return first == nil && second == nil
	}
	return *first == *second
}

func DataDirHash(dataDir string) string {
	sum := sha256.Sum256([]byte(filepath.Clean(dataDir)))
	return hex.EncodeToString(sum[:])[:16]
}

func EnsureDirs(dataDir string) error {
	for _, dir := range []string{
		dataDir,
		filepath.Join(dataDir, "run"),
		filepath.Join(dataDir, "logs"),
	} {
		if err := createPrivateDirectory(dir); err != nil {
			return fmt.Errorf("create private dir %s: %w", dir, err)
		}
	}
	return nil
}

func SplitCSV(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func ParseExtraRoots(raw string) map[string][]string {
	items := SplitCSV(raw)
	if len(items) == 0 {
		return nil
	}
	roots := make(map[string][]string)
	for _, item := range items {
		agent, path, ok := strings.Cut(item, ":")
		if !ok {
			continue
		}
		agent = strings.TrimSpace(strings.ToLower(agent))
		path = strings.TrimSpace(path)
		if agent == "" || path == "" {
			continue
		}
		roots[agent] = append(roots[agent], path)
	}
	return roots
}
