//go:build !windows

package identity

import (
	"fmt"
	"os"
	"syscall"
)

func OwnerUID(path string) (*int64, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat == nil {
		return nil, fmt.Errorf("cannot determine filesystem owner of %s", path)
	}
	uid := int64(stat.Uid)
	return &uid, nil
}
