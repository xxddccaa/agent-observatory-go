//go:build !windows

package config

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

func createPrivateDirectory(path string) error {
	if err := os.MkdirAll(path, 0o700); err != nil {
		return err
	}
	return PrivateDirectory(path, true)
}

func PrivateDirectory(path string, tighten bool) error {
	directory, err := unix.Open(path, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("open private directory %s: %w", path, err)
	}
	defer unix.Close(directory)
	var info unix.Stat_t
	if err := unix.Fstat(directory, &info); err != nil {
		return err
	}
	if int64(info.Uid) != int64(os.Geteuid()) {
		return fmt.Errorf("private directory %s must belong to effective UID %d", path, os.Geteuid())
	}
	if info.Mode&0o7777 == 0o700 {
		return nil
	}
	if !tighten {
		return fmt.Errorf("private directory %s must have mode 0700", path)
	}
	return unix.Fchmod(directory, 0o700)
}
