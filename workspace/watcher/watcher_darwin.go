//go:build darwin

package watcher

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"vantaloom.dev/plugins/files/workspace/tree"
)

const darwinVnodeFlags = syscall.NOTE_WRITE |
	syscall.NOTE_EXTEND |
	syscall.NOTE_DELETE |
	syscall.NOTE_RENAME |
	syscall.NOTE_ATTRIB |
	syscall.NOTE_LINK

const maxKqueueDirsPerRoot = 2048

// StartRecursiveWatch watches a workspace directory tree on macOS using pure-Go `kqueue` (`EVFILT_VNODE`)
// with `.gitignore` directory pruning, dynamic subdirectory enrollment, and `StormCoalescer` batching.
func StartRecursiveWatch(ctx context.Context, rootPath string, ignore *tree.IgnoreMatcher, coalescer *Coalescer) error {
	kq, err := syscall.Kqueue()
	if err != nil {
		return err
	}

	var mu sync.Mutex
	fdToRel := make(map[int]string, 256)
	relToFD := make(map[string]int, 256)
	closed := false

	addDirWatch := func(absDir, relDir string) bool {
		mu.Lock()
		if closed || len(fdToRel) >= maxKqueueDirsPerRoot {
			mu.Unlock()
			return false
		}
		if _, exists := relToFD[relDir]; exists {
			mu.Unlock()
			return true
		}
		mu.Unlock()

		// O_EVTONLY on Darwin = 0x8000 (does not block volume unmount!)
		const darwinO_EVTONLY = 0x8000
		fd, oErr := syscall.Open(absDir, darwinO_EVTONLY|syscall.O_CLOEXEC, 0)
		if oErr != nil {
			return false
		}

		ev := syscall.Kevent_t{
			Ident:  uint64(fd),
			Filter: syscall.EVFILT_VNODE,
			Flags:  syscall.EV_ADD | syscall.EV_CLEAR | syscall.EV_ENABLE,
			Fflags: darwinVnodeFlags,
		}
		if _, kErr := syscall.Kevent(kq, []syscall.Kevent_t{ev}, nil, nil); kErr != nil {
			_ = syscall.Close(fd)
			return false
		}

		mu.Lock()
		if closed {
			mu.Unlock()
			_ = syscall.Close(fd)
			return false
		}
		fdToRel[fd] = relDir
		relToFD[relDir] = fd
		mu.Unlock()
		return true
	}

	var enrollTree func(absDir, relDir string)
	enrollTree = func(absDir, relDir string) {
		if !addDirWatch(absDir, relDir) {
			return
		}
		entries, rErr := os.ReadDir(absDir)
		if rErr != nil {
			return
		}
		for _, e := range entries {
			if !e.IsDir() || (e.Type()&os.ModeSymlink != 0) {
				continue
			}
			name := e.Name()
			childRel := name
			if relDir != "" {
				childRel = relDir + "/" + name
			}
			if name == ".git" {
				gitAbs := filepath.Join(absDir, ".git")
				addDirWatch(gitAbs, childRel)
				addDirWatch(filepath.Join(gitAbs, "refs", "heads"), childRel+"/refs/heads")
				continue
			}
			if ignore != nil && ignore.ShouldIgnore(childRel, name, true) {
				continue
			}
			enrollTree(filepath.Join(absDir, name), childRel)
		}
	}

	addDirWatch(rootPath, "")
	go enrollTree(rootPath, "")

	cleanup := func() {
		mu.Lock()
		if closed {
			mu.Unlock()
			return
		}
		closed = true
		fds := make([]int, 0, len(fdToRel))
		for fd := range fdToRel {
			fds = append(fds, fd)
		}
		fdToRel = nil
		relToFD = nil
		mu.Unlock()

		_ = syscall.Close(kq)
		for _, fd := range fds {
			_ = syscall.Close(fd)
		}
	}

	go func() {
		<-ctx.Done()
		cleanup()
	}()

	go func() {
		defer cleanup()
		events := make([]syscall.Kevent_t, 64)
		timeout := syscall.Timespec{Sec: 0, Nsec: 250_000_000} // 250ms poll wakeup guard
		for {
			if ctx.Err() != nil {
				return
			}
			n, kErr := syscall.Kevent(kq, nil, events, &timeout)
			if kErr != nil {
				if kErr == syscall.EINTR {
					continue
				}
				return
			}
			for i := 0; i < n; i++ {
				ev := events[i]
				fd := int(ev.Ident)
				mu.Lock()
				relDir, ok := fdToRel[fd]
				if ok && (ev.Fflags&(syscall.NOTE_DELETE|syscall.NOTE_RENAME) != 0) {
					delete(fdToRel, fd)
					delete(relToFD, relDir)
					_ = syscall.Close(fd)
				}
				mu.Unlock()
				if !ok {
					continue
				}

				if ev.Fflags&syscall.NOTE_WRITE != 0 && relDir != ".git" && !strings.HasPrefix(relDir, ".git/") {
					absDir := filepath.Join(rootPath, filepath.FromSlash(relDir))
					enrollTree(absDir, relDir)
				}
				if relDir == "" {
					coalescer.RecordOverflow()
				} else {
					coalescer.RecordPath(relDir)
				}
			}
		}
	}()

	return nil
}
