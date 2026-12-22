package service

import (
	"path/filepath"
	"strings"

	"vantaloom.dev/sdk/go/harness"
)

// resolveReadablePath is where a read-only tool (read, glob, grep) may look: inside the conversation's workspace, or
// — for an absolute path — inside one of the folders the conversation's turn context points the agent at (its
// skills, its memory; H10 readable_dirs). Writing and editing stay in the workspace.
func resolveReadablePath(rawPath, root string, roots, readable []string) (string, error) {
	abs, err := harness.ResolveSafePath(rawPath, root, roots)
	if err == nil || !filepath.IsAbs(strings.TrimSpace(rawPath)) {
		return abs, err
	}
	for _, dir := range readable {
		if dir = strings.TrimSpace(dir); dir == "" {
			continue
		}
		if inside, rErr := harness.ResolveSafePath(rawPath, dir, []string{dir}); rErr == nil {
			return inside, nil
		}
	}
	return "", err
}
