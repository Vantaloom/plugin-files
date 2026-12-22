//go:build !windows && !linux && !android && !darwin

package tree

import (
	"io/fs"
	"os"
)

type rawDirEntry struct {
	name      string
	isDir     bool
	isSymlink bool
}

func readDirRawFast(absDir string) ([]rawDirEntry, error) {
	entries, err := os.ReadDir(absDir)
	if err != nil {
		if os.IsPermission(err) || os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	out := make([]rawDirEntry, 0, len(entries))
	for _, e := range entries {
		typ := e.Type()
		isSym := typ&fs.ModeSymlink != 0
		out = append(out, rawDirEntry{
			name:      e.Name(),
			isDir:     e.IsDir() && !isSym,
			isSymlink: isSym,
		})
	}
	return out, nil
}
