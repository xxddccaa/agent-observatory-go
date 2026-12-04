package identity

import "fmt"

func OwnerUID(path string) (*int64, error) {
	return nil, fmt.Errorf("numeric filesystem UID is unavailable for %s on Windows", path)
}
