package identity

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

func Current(ctx context.Context) (Account, []string, error) {
	uid := int64(os.Geteuid())
	accounts, warnings, err := linuxResolver().resolve(ctx, &uid)
	if err != nil {
		return Account{}, warnings, err
	}
	return accounts[0], warnings, nil
}

func Accounts(ctx context.Context) ([]Account, []string, error) {
	return linuxResolver().resolve(ctx, nil)
}

func linuxResolver() passwdResolver {
	return passwdResolver{getent: runGetent, readPasswd: func() ([]byte, error) { return os.ReadFile("/etc/passwd") }}
}

func runGetent(ctx context.Context, uid *int64) ([]byte, error) {
	path, err := trustedGetent()
	if err != nil {
		return nil, err
	}
	args := []string{"passwd"}
	if uid != nil {
		args = append(args, strconv.FormatInt(*uid, 10))
	}
	commandCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	command := exec.CommandContext(commandCtx, path, args...)
	var output limitedOutput
	command.Stdout = &output
	if err := command.Run(); err != nil {
		return nil, fmt.Errorf("%s passwd: %w", path, err)
	}
	return output.buffer.Bytes(), nil
}

type limitedOutput struct {
	buffer bytes.Buffer
}

func (output *limitedOutput) Write(data []byte) (int, error) {
	if output.buffer.Len()+len(data) > 16*1024*1024 {
		return 0, fmt.Errorf("getent output exceeds 16 MiB")
	}
	return output.buffer.Write(data)
}

func trustedGetent() (string, error) {
	for _, candidate := range []string{"/usr/bin/getent", "/bin/getent"} {
		resolved, err := filepath.EvalSymlinks(candidate)
		if err != nil {
			continue
		}
		info, err := os.Stat(resolved)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 {
			continue
		}
		trusted := true
		for path := resolved; ; path = filepath.Dir(path) {
			info, err = os.Stat(path)
			owner, ownerErr := OwnerUID(path)
			if err != nil || ownerErr != nil || owner == nil || *owner != 0 || info.Mode().Perm()&0o022 != 0 {
				trusted = false
				break
			}
			if path == "/" {
				break
			}
		}
		if trusted {
			return resolved, nil
		}
	}
	return "", fmt.Errorf("no trusted root-owned getent at /usr/bin/getent or /bin/getent")
}
