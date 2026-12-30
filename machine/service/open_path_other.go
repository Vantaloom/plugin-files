//go:build !windows && !darwin

package service

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"vantaloom.dev/sdk/go/proc"
)

var fileManagerName = sync.OnceValue(func() string {
	if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return ""
	}
	bin, ok := proc.ResolveExecutable("xdg-mime")
	if !ok {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var out strings.Builder
	cmd, err := proc.Start(ctx, proc.Spec{Path: bin, Args: []string{"query", "default", "inode/directory"}, Stdout: &out})
	if err != nil || cmd.Wait() != nil {
		return ""
	}
	id := strings.TrimSuffix(strings.TrimSpace(out.String()), ".desktop")
	return id[strings.LastIndexByte(id, '.')+1:]
})

func revealPath(ctx context.Context, path string) error {
	// FileManager1 可直接选中文件。没有会话总线工具时只能打开所在目录。
	if dbus, ok := proc.ResolveExecutable("gdbus"); ok {
		uri := (&url.URL{Scheme: "file", Path: path}).String()
		args := []string{"call", "--session", "--dest", "org.freedesktop.FileManager1",
			"--object-path", "/org/freedesktop/FileManager1", "--method", "org.freedesktop.FileManager1.ShowItems",
			"[\"" + uri + "\"]", ""}
		return runFileManager(ctx, dbus, args)
	}
	bin, args, err := systemOpener(filepath.Dir(path))
	if err != nil {
		return err
	}
	return runFileManager(ctx, bin, args)
}

func runFileManager(ctx context.Context, bin string, args []string) error {
	cmd, err := proc.Start(ctx, proc.Spec{Path: bin, Args: args})
	if err != nil {
		return err
	}
	return cmd.Wait()
}

func systemOpener(path string) (string, []string, error) {
	bin, ok := proc.ResolveExecutable("xdg-open")
	if !ok {
		return "", nil, errors.New("machine-files: xdg-open is not installed, so there is no default program to open files with")
	}
	return bin, []string{path}, nil
}
