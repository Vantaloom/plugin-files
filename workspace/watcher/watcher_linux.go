//go:build linux || android

package watcher

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"vantaloom.dev/plugins/files/workspace/tree"
)

const linuxWatchMask = syscall.IN_MODIFY |
	syscall.IN_CREATE |
	syscall.IN_DELETE |
	syscall.IN_MOVED_FROM |
	syscall.IN_MOVED_TO |
	syscall.IN_DELETE_SELF |
	syscall.IN_MOVE_SELF |
	syscall.IN_ATTRIB

const maxInotifyWatchesPerRoot = 16384

// StartRecursiveWatch watches a workspace directory tree on Linux and Android using native `inotify`
// (`IN_CLOEXEC | IN_NONBLOCK` integrated with Go's epoll runtime poller), pruning `.gitignore` directories
// (like `node_modules/`), dynamically enrolling newly created directories, and feeding `StormCoalescer`.
func StartRecursiveWatch(ctx context.Context, rootPath string, ignore *tree.IgnoreMatcher, coalescer *Coalescer) error {
	fd, err := syscall.InotifyInit1(syscall.IN_CLOEXEC | syscall.IN_NONBLOCK)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), "vantaloom-inotify")

	var mu sync.Mutex
	closed := false
	wdToRel := make(map[int32]string, 256)

	addWatchSafe := func(abs string, rel string) bool {
		mu.Lock()
		defer mu.Unlock()
		if closed || len(wdToRel) >= maxInotifyWatchesPerRoot {
			return false
		}
		wd, wErr := syscall.InotifyAddWatch(fd, abs, linuxWatchMask)
		if wErr != nil {
			return false
		}
		wdToRel[int32(wd)] = rel
		return true
	}

	closeOnce := func() {
		mu.Lock()
		if closed {
			mu.Unlock()
			return
		}
		closed = true
		mu.Unlock()
		_ = f.Close()
	}

	var enrollTree func(absDir, relDir string)
	enrollTree = func(absDir, relDir string) {
		if ctx.Err() != nil || !addWatchSafe(absDir, relDir) {
			return
		}

		entries, rErr := os.ReadDir(absDir)
		if rErr != nil {
			return
		}
		for _, e := range entries {
			if ctx.Err() != nil {
				return
			}
			if !e.IsDir() || (e.Type()&os.ModeSymlink != 0) {
				continue
			}
			name := e.Name()
			childRel := name
			if relDir != "" {
				childRel = relDir + "/" + name
			}
			if name == ".git" {
				// Watch `.git`, `.git/refs`, and `.git/logs` for HEAD/branch updates without crawling `.git/objects`!
				gitAbs := filepath.Join(absDir, ".git")
				_ = addWatchSafe(gitAbs, childRel)
				refsAbs := filepath.Join(gitAbs, "refs", "heads")
				_ = addWatchSafe(refsAbs, childRel+"/refs/heads")
				continue
			}
			if ignore != nil && ignore.ShouldIgnore(childRel, name, true) {
				continue
			}
			enrollTree(filepath.Join(absDir, name), childRel)
		}
	}

	// Seed root + immediate top-level synchronously, then continue deep enrollment in background
	_ = addWatchSafe(rootPath, "")
	go enrollTree(rootPath, "")

	go func() {
		<-ctx.Done()
		closeOnce()
	}()

	go func() {
		defer closeOnce()
		buf := make([]byte, 64*1024)
		for {
			n, rErr := f.Read(buf)
			if n > 0 {
				offset := 0
				for offset+syscall.SizeofInotifyEvent <= n {
					wd := int32(binary.LittleEndian.Uint32(buf[offset : offset+4]))
					mask := binary.LittleEndian.Uint32(buf[offset+4 : offset+8])
					nameLen := int(binary.LittleEndian.Uint32(buf[offset+12 : offset+16]))
					end := offset + syscall.SizeofInotifyEvent + nameLen
					if end > n {
						break
					}

					if mask&syscall.IN_Q_OVERFLOW != 0 {
						coalescer.RecordOverflow()
						offset = end
						continue
					}

					var name string
					if nameLen > 0 {
						rawName := buf[offset+syscall.SizeofInotifyEvent : end]
						if nul := bytes.IndexByte(rawName, 0); nul >= 0 {
							rawName = rawName[:nul]
						}
						name = string(rawName)
					}
					offset = end

					mu.Lock()
					baseRel, known := wdToRel[wd]
					if mask&syscall.IN_IGNORED != 0 {
						delete(wdToRel, wd)
					}
					mu.Unlock()
					if !known {
						continue
					}

					rel := baseRel
					if name != "" {
						if baseRel == "" {
							rel = name
						} else {
							rel = baseRel + "/" + name
						}
					}

					isDir := mask&syscall.IN_ISDIR != 0
					if ignore != nil && rel != "" && rel != ".git" && !strings.HasPrefix(rel, ".git/") {
						if ignore.ShouldIgnore(rel, name, isDir) {
							continue
						}
					}

					// A directory that just became readable had no watches of its own.
					if isDir && mask&(syscall.IN_CREATE|syscall.IN_MOVED_TO|syscall.IN_ATTRIB) != 0 && name != "" && name != ".git" {
						enrollTree(filepath.Join(rootPath, filepath.FromSlash(rel)), rel)
					}
					if rel == "" || (isDir && mask&syscall.IN_ATTRIB != 0) {
						coalescer.RecordOverflow()
					} else {
						coalescer.RecordPath(rel)
					}
				}
			}
			if rErr != nil {
				return
			}
		}
	}()

	return nil
}
