package service

import (
	"context"

	"vantaloom.dev/sdk/go/proc"
)

func fileManagerName() string { return "Finder" }

func revealPath(ctx context.Context, path string) error {
	cmd, err := proc.Start(ctx, proc.Spec{Path: "/usr/bin/open", Args: []string{"-R", path}})
	if err != nil {
		return err
	}
	return cmd.Wait()
}

func systemOpener(path string) (string, []string, error) {
	return "/usr/bin/open", []string{path}, nil
}
