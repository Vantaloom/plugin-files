//go:build !windows && !linux && !android && !darwin

package watcher

import (
	"context"

	"vantaloom.dev/plugins/files/workspace/tree"
)

func StartRecursiveWatch(_ context.Context, _ string, _ *tree.IgnoreMatcher, _ *Coalescer) error {
	return nil
}
