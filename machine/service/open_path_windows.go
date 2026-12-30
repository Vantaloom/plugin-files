package service

import (
	"context"
	"os"
	"path/filepath"

	"vantaloom.dev/sdk/go/proc"
)

func fileManagerName() string { return "Explorer" }

func revealPath(_ context.Context, path string) error {
	bin, _, err := systemOpener(path)
	if err != nil {
		return err
	}
	_, err = proc.StartDetached(proc.Spec{Path: bin, Args: []string{"/select,", filepath.Clean(path)}, ShowWindow: true})
	return err
}

// systemOpener: Explorer opens a file with its associated program (the shell starts that program with a normal window,
// unlike rundll32's FileProtocolHandler, which would pass on our hidden window state).
func systemOpener(path string) (string, []string, error) {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	return filepath.Join(root, "explorer.exe"), []string{path}, nil
}
