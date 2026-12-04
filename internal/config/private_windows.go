package config

import "os"

func createPrivateDirectory(path string) error {
	return os.MkdirAll(path, 0o700)
}
