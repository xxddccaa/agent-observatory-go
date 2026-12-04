//go:build !linux

package identity

import (
	"context"
	"fmt"
	"os"
	"os/user"
	"runtime"
	"strconv"
)

func Current(_ context.Context) (Account, []string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Account{}, nil, fmt.Errorf("resolve platform home: %w", err)
	}
	account := Account{Home: home}
	var current *user.User
	if runtime.GOOS == "windows" {
		current, err = user.Current()
	} else {
		uid := int64(os.Geteuid())
		account.UID = &uid
		current, err = user.LookupId(strconv.FormatInt(uid, 10))
	}
	if err != nil {
		return Account{}, nil, fmt.Errorf("resolve effective account: %w", err)
	}
	account.Username = current.Username
	return account, nil, nil
}

func Accounts(_ context.Context) ([]Account, []string, error) {
	return nil, nil, fmt.Errorf("--all-users is only supported on Linux")
}
