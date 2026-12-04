//go:build !linux

package storage

import "os"

func publishSnapshot(staged, target string) error {
	return os.Link(staged, target)
}
