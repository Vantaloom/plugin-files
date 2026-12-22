//go:build windows

package tree

import (
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	findExInfoBasic       uintptr = 1
	findExSearchNameMatch uintptr = 0
	findFirstExLargeFetch uintptr = 0x00000002
)

var (
	modKernel32          = windows.NewLazySystemDLL("kernel32.dll")
	procFindFirstFileExW = modKernel32.NewProc("FindFirstFileExW")
	procFindNextFileW    = modKernel32.NewProc("FindNextFileW")
)

type rawWin32FindDataW struct {
	FileAttributes    uint32
	CreationTime      windows.Filetime
	LastAccessTime    windows.Filetime
	LastWriteTime     windows.Filetime
	FileSizeHigh      uint32
	FileSizeLow       uint32
	Reserved0         uint32
	Reserved1         uint32
	FileName          [windows.MAX_PATH]uint16
	AlternateFileName [14]uint16
}

type rawDirEntry struct {
	name      string
	isDir     bool
	isSymlink bool
}

// readDirRawFast enumerates a single directory using `FindFirstFileExW` (`FindExInfoBasic | LARGE_FETCH`)
// and marks reparse points / symlinks so circular directory junctions are never traversed!
func readDirRawFast(absDir string) ([]rawDirEntry, error) {
	cleanDir := filepath.Clean(absDir)
	if len(cleanDir) == 2 && cleanDir[1] == ':' {
		cleanDir += `\`
	}
	pattern := cleanDir
	if !strings.HasSuffix(pattern, `\`) {
		pattern += `\`
	}
	pattern += `*`
	if len(pattern) >= 240 && !strings.HasPrefix(pattern, `\\`) {
		pattern = `\\?\` + pattern
	}

	ptr, err := windows.UTF16PtrFromString(pattern)
	if err != nil {
		return nil, err
	}

	var fd rawWin32FindDataW
	r1, _, e1 := procFindFirstFileExW.Call(
		uintptr(unsafe.Pointer(ptr)),
		findExInfoBasic,
		uintptr(unsafe.Pointer(&fd)),
		findExSearchNameMatch,
		0,
		findFirstExLargeFetch,
	)
	handle := windows.Handle(r1)
	if handle == windows.InvalidHandle {
		if e1 == windows.ERROR_FILE_NOT_FOUND || e1 == windows.ERROR_PATH_NOT_FOUND || e1 == windows.ERROR_ACCESS_DENIED {
			return nil, nil
		}
		return nil, e1
	}
	defer windows.FindClose(handle)

	out := make([]rawDirEntry, 0, 32)
	for {
		name := windows.UTF16ToString(fd.FileName[:])
		if name != "" && name != "." && name != ".." {
			isReparse := fd.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
			isDir := fd.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0
			out = append(out, rawDirEntry{
				name:      name,
				isDir:     isDir && !isReparse,
				isSymlink: isReparse,
			})
		}
		nr, _, ne := procFindNextFileW.Call(uintptr(handle), uintptr(unsafe.Pointer(&fd)))
		if nr == 0 {
			if ne == windows.ERROR_NO_MORE_FILES {
				break
			}
			return out, nil
		}
	}
	return out, nil
}
